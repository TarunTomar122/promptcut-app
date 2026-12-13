import { createHash } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { dirname, posix } from 'node:path';
import { chainOf, compile, cubeText, isImportedLut, parseCube, withChain, withLayer, withScreen } from 'promptcut/color';
import { HttpError, inside, readable, writeAtomic } from 'promptcut/plugin-server';
import { segmentLine, SUBTITLE_SEGMENT_RULES } from 'promptcut/kernel/server/subtitle-segments';
import { cueEscape, cueNodes, cuePlain, readVtt, vttTime, writeVtt } from 'promptcut/kernel/webvtt';
import { isFiller, keptWords, spanIndex } from './planner.mjs';
import { backgroundMixer, fitLook, fittedCube } from './grade-fit.mjs';

export const hash = (body) => createHash('sha256').update(body).digest('hex').slice(0, 24);

/**
 * A file Auto Cut makes (named by what it holds), written once. One changed since (captions the timeline kept in step
 * with the cut, a look touched by hand) is left as it is and the new one is written beside it (`name-2.vtt`…), never
 * refused: the answer is where it went. `exact`: at that name, written over (Auto Cut's own state, checked by its hash).
 */
export async function writeProjectAsset(root, src, text, { exact = false } = {}) {
  const dot = src.lastIndexOf('.');
  const [stem, ext] = dot > src.lastIndexOf('/') ? [src.slice(0, dot), src.slice(dot)] : [src, ''];
  for (let n = 1; n < 50; n++) {
    const name = n === 1 ? src : `${stem}-${n}${ext}`;
    const file = inside(root, name);
    await mkdir(dirname(file), { recursive: true });
    const previous = await readFile(file, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (previous === text) return name;
    if (previous === null || exact) { await writeAtomic(file, text); return name; }
  }
  throw new HttpError(409, `Too many changed copies of ${src}.`);
}

export async function importLook(root, file) {
  if (!/\.cube$/i.test(file)) throw new HttpError(400, 'The look must be a .cube LUT.');
  const text = await readFile(file, 'utf8');
  checkCube(text);
  return writeProjectAsset(root, `looks/autocut-${hash(text)}.cube`, text);
}

function checkCube(text) {
  try { return parseCube(text); }
  catch (error) { throw new HttpError(400, error.message); }
}

/** @type {Map<string, { text: string, ops: object[], key: string }>} each look file read, by its path and version */
const looksRead = new Map();
export async function readLook(root, { on, path, strength }) {
  if (!on || (!path && strength === 0)) return null;
  if (!path || !/\.cube$/i.test(path)) throw new HttpError(400, 'Choose a project-relative .cube look.');
  return readLookFile(readable(root, path), path);
}
/** A look's file read (its text, its operations and its contents' `key`), once a version of it. */
export async function readLookFile(file, path = file) {
  const info = await stat(file).catch((error) => {
    if (error.code === 'ENOENT') throw new HttpError(404, `The look ${path} is missing from this project.`);
    throw error;
  });
  const id = `${file}\0${info.size}\0${info.mtimeMs}`;
  if (!looksRead.has(id)) {
    const text = await readFile(file, 'utf8');
    looksRead.set(id, { text, ops: checkCube(text), key: hash(text) });
    if (looksRead.size > 64) looksRead.delete(looksRead.keys().next().value);
  }
  return looksRead.get(id);
}

/** Sample the transform on the same RGB coordinates as the identity, including both sides of custom domain edges. */
export function mixCube(ops, fraction) {
  const mapping = ops[0].type === 'matrix' ? ops[0] : null;
  const size = Math.max(mapping || ops.at(-1).type === 'lut1d' ? 65 : 33, ops.at(-1).type === 'lut3d' ? Math.min(65, ops.at(-1).size) : 0);
  const min = [0, 1, 2].map((c) => mapping ? Math.min(0, -mapping.offset[c] / mapping.matrix[c * 4]) : 0);
  const max = [0, 1, 2].map((c) => mapping ? Math.max(1, (1 - mapping.offset[c]) / mapping.matrix[c * 4]) : 1);
  const axis = min.map((lo, c) => Array.from({ length: size }, (_, i) => lo + (max[c] - lo) * i / (size - 1)));
  const lut = new Float32Array(size ** 3 * 3);
  const out = [0, 0, 0];
  const grade = compile(ops);
  let at = 0;
  for (const b of axis[2]) for (const g of axis[1]) for (const r of axis[0]) {
    grade(r, g, b, out);
    lut[at++] = r + (out[0] - r) * fraction;
    lut[at++] = g + (out[1] - g) * fraction;
    lut[at++] = b + (out[2] - b) * fraction;
  }
  const domain = mapping ? `DOMAIN_MIN ${min.join(' ')}\nDOMAIN_MAX ${max.join(' ')}\n` : '';
  return domain + cubeText({ size, lut, shaper: null }, 'Promptcut Look');
}

/** @type {Map<string, { fit: object | null, lut: string }>} each look fitted to a take at a strength: one fit, however
    often it is put on; the last used last, those used longest ago let go of past 64 MB of LUTs (each about 1 MB) */
const fitted = new Map();
const FITTED_BYTES = 64 << 20;
let fittedBytes = 0;
/** The look (readLook's) fitted to `take` (takeLook's, keyed by its `key`) at `strength`, and its LUT's text. */
export function fittedLook(look, strength, take) {
  const id = `${look.key}\0${strength}\0${take?.key ?? ''}`;
  let got = fitted.get(id);
  if (got) fitted.delete(id);
  else {
    const fit = take ? fitLook(look.ops, strength / 100, take) : null;
    got = { fit, lut: fittedCube(fit) || (strength < 100 ? mixCube(look.ops, strength / 100) : look.text) };
    fittedBytes += got.lut.length;
  }
  fitted.set(id, got);
  for (const [key, old] of fitted) {
    if (fittedBytes <= FITTED_BYTES || key === id) break;
    fitted.delete(key);
    fittedBytes -= old.lut.length;
  }
  return got;
}

/**
 * `style` with the look (`look`, readLook's, at `strength`) in its grade: fitted to its take when `take` says how the
 * take looks (grade-fit.mjs; a screen recording's is not fitted). Only with `faceColor` (the person's own switch, never
 * by itself): a room the person's balance can't put right gets its own (backgroundMixer) where `take.matte()`
 * (takeMatte's) says the person is not; `say` tells why when it can't (no face, nothing to fix, another LUT on the clip).
 */
export async function lookStyle(root, style, { path, strength, faceColor = false }, look, take = null, say = () => {}) {
  if (!look || strength === 0) return style;
  const { fit, lut: plain } = fittedLook(look, strength, take);
  let lut = plain;
  const screen = isImportedLut(path), folder = `looks/${screen ? 'luts/' : ''}`;
  /* the person and the background graded apart where the take's matte says (the preview and the graded copy read this
     line; elsewhere it is a comment, and the look is the person's everywhere) */
  const mixer = faceColor ? backgroundMixer(fit, take) : null;
  if (faceColor && !take?.skin) say('No face was found to fix here.');
  else if (faceColor && !mixer) say('Your skin and the room already match here.');
  else if (mixer && (take.alpha || chainOf(style).length)) say('Face color can\u2019t be fixed here: the clip has another LUT or transparency.');
  else if (mixer) {
    const matte = await take.matte?.();
    if (!matte) say('No person was found to grade apart here.');
    else lut = `# promptcut-mix matte="${posix.relative(folder, matte.path)}" source="${matte.source}" mixer="${mixer.join(' ')}"\n${lut}`;
  }
  const layer = await writeProjectAsset(root, `${folder}autocut-${hash(lut)}.cube`, lut);
  const original = chainOf(style);
  const chain = screen ? withScreen(original, layer, () => false) : withLayer(original, layer);
  for (const transform of chain.filter((name) => ['looks/in-rec709.ctf', 'looks/out-rec709.ctf'].includes(name))) {
    try { await readFile(readable(root, transform)); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const filename = transform.slice('looks/'.length);
      const url = import.meta.resolve(`promptcut/color/transforms/${filename}`);
      await writeProjectAsset(root, transform, await readFile(new URL(url), 'utf8'));
    }
  }
  return withChain(style, chain);
}

const CAPTIONS = {
  quiet: { chars: 38, css: 'font: 600 4.1vh system-ui, sans-serif; color: white; background: transparent; text-shadow: 0 2px 5px #000b;' },
  bold: { chars: 26, css: 'font: 850 6.1vh system-ui, sans-serif; color: white; background: transparent; text-shadow: 0 2px 6px #000c;' },
  boxed: { chars: 36, css: 'font: 650 4.3vh system-ui, sans-serif; color: white; background-color: rgba(18, 18, 18, .91);' },
};

/* a caption's words, each with the time it is said written before it (`times`: where in the text a word starts and
   when, seconds on the film), so word effects (::cue(:past), ::cue(:future)) light them one by one as they are said */
function captionText(text, preset, times = []) {
  const words = [...text.matchAll(/\S+/g)].map((m) => ({
    text: m[0], at: times.find((x) => x.index >= m.index && x.index < m.index + m[0].length)?.at ?? null,
  }));
  words.forEach((w, i) => { if (/^(?:work|code|cowork)\b/i.test(words[i + 1]?.text ?? '')) w.text = w.text.replace(/\bcloud$/i, 'Claude'); });
  const bold = preset === 'bold';
  if (bold) for (const w of words) w.text = w.text.toUpperCase();
  const key = bold ? words.reduce((best, w, i) => w.text.replace(/\W/g, '').length > words[best].text.replace(/\W/g, '').length ? i : best, 0) : -1;
  return words.map((w, i) => (w.at == null ? '' : `<${vttTime(w.at)}>`) + (i === key ? `<c.key>${cueEscape(w.text)}</c>` : cueEscape(w.text))).join(' ');
}

/* what a cue says, and where in that each of its timestamps falls (on the next word after it) */
function cueTimes(text) {
  let plain = '';
  const times = [];
  let last = null;
  const walk = (nodes) => {
    for (const n of nodes) {
      if (n.type === 'tag') { walk(n.children); continue; }
      if (n.t != null && n.t !== last && /\S/.test(n.text)) { times.push({ index: plain.length + n.text.search(/\S/), at: n.t }); last = n.t; }
      plain += n.text;
    }
  };
  walk(cueNodes(text));
  return { plain, times };
}

const captionStyle = (preset) => `::cue { ${CAPTIONS[preset].css} }${preset === 'bold' ? '\n::cue(.key) { color: #ffe34d; }' : ''}`;

/**
 * Captions as they are (their cues, their timing, any word the person fixed) put in another style: its look, and its
 * case (bold is in capitals with its key word marked; out of bold, capitals become sentence case). Null: not captions.
 */
export function restyleVtt(text, preset) {
  let parsed;
  try { parsed = readVtt(text); } catch { return null; }
  if (!parsed?.cues?.length || !CAPTIONS[preset]) return null;
  const sentence = (plain) => plain.toLowerCase().replace(/(^\s*|[.!?]\s+)([a-z])/g, (_, gap, c) => gap + c.toUpperCase()).replace(/\bi\b/g, 'I');
  const cues = parsed.cues.map((cue) => {
    const { plain, times } = cueTimes(cue.text);
    const shouting = plain === plain.toUpperCase() && /[A-Z]/.test(plain);
    return { ...cue, text: captionText(preset !== 'bold' && shouting ? sentence(plain) : plain, preset, times) };
  });
  return writeVtt({ ...parsed, cues, styles: [captionStyle(preset)] });
}

export function captionVtt(words, plan, preset, offset) {
  return placedCaptionVtt(keptWords(words, plan), plan.duration_after, preset, offset);
}

export function timelineCaptionVtt(film, clips, words, sourceFrom, sourceLength, preset, type) {
  let duration = 0;
  const placed = [];
  /* each clip looks only at the words near the part of the take it plays (a word's middle is inside its own span; a
     millisecond to spare for the times taken from the take's start) */
  const index = spanIndex(words);
  for (const clip of clips) {
    if (clip.disabled) continue;
    const { from, to, speed, length } = film.clipSpan(clip, clip.time?.length === 2 ? undefined : sourceFrom + sourceLength, clip.id);
    const at = clip.at ?? 0;
    duration = Math.max(duration, at + length);
    for (const i of index.near(from - sourceFrom - 0.001, to - sourceFrom + 0.001)) {
      const word = words[i];
      const start = sourceFrom + word.start, end = sourceFrom + word.end;
      const mid = (start + end) / 2;
      if (mid < from || mid >= to) continue;
      const a = Math.max(from, start), b = Math.min(to, end);
      placed.push({ ...word, start: at + (clip.reverse ? to - b : a - from) / speed, end: at + (clip.reverse ? to - a : b - from) / speed });
    }
  }
  placed.sort((a, b) => a.start - b.start);
  return placedCaptionVtt(placed, duration, preset, 0, type);
}

/**
 * Captions on the timeline (`there`) brought in step with the same captions made again from the words and the clips
 * as they are now (`fresh`): a cue there stays (its words, any the person fixed, its look and place) while a fresh
 * caption says the same words over it; one over words no longer in the film goes; fresh ones over footage with no caption (a
 * clip pulled longer) come in, placed and looking like the rest. A cue of words the take never said (typed in by the
 * person: most of its words never said) always stays. The text as it was when nothing changes; null when either is not captions.
 */
export function mergeCaptionVtt(there, fresh, words) {
  let was, now;
  try { was = readVtt(there); now = readVtt(fresh); } catch { return null; }
  if (!was || !now) return null;
  const said = (text) => cuePlain(text).toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  const heard = new Set();
  for (const word of words) for (const tok of said(word.text)) heard.add(tok);
  const overlap = (a, b) => Math.min(a.end, b.end) - Math.max(a.start, b.start);
  const covers = (a, b) => overlap(a, b) > 0.5 * Math.min(a.end - a.start, b.end - b.start);
  /* Pre-tokenize cues once and index by start time for O(N log N) matching. */
  const wasToks = was.cues.map((cue) => {
    const list = said(cue.text);
    return { cue, list, set: new Set(list) };
  });
  const nowToks = now.cues.map((cue) => ({ cue, list: said(cue.text) }));
  /* only cues that share some time can cover each other, when every cue ends after it starts (else each is looked at) */
  const timed = [...was.cues, ...now.cues].every((cue) => cue.start <= cue.end);
  const wasIndex = spanIndex(was.cues);
  const alike = (wasEntry, nowEntry) => {
    const x = wasEntry.set, y = nowEntry.list;
    if (x.size === 0 || y.length === 0) return false;
    let hits = 0;
    for (let i = 0; i < y.length; i++) if (x.has(y[i])) hits++;
    return hits * 2 >= Math.max(x.size, y.length);
  };
  /* each fresh caption is the one there saying it, where it is: one each, the most overlapping (a cue left over a
     part cut away says other words, or the same words a second time, and goes) */
  const matched = new Set();
  for (const f of nowToks) {
    /* the most overlapping, the first of those that overlap as much */
    let best = null;
    let bestOv = -Infinity;
    for (const k of timed ? wasIndex.near(f.cue.start, f.cue.end) : wasToks.keys()) {
      const entry = wasToks[k];
      if (matched.has(entry.cue) || !covers(entry.cue, f.cue) || !alike(entry, f)) continue;
      const ov = overlap(entry.cue, f.cue);
      if (ov > bestOv) { bestOv = ov; best = entry.cue; }
    }
    if (best) matched.add(best);
  }
  const kept = [];
  for (const entry of wasToks) {
    if (matched.has(entry.cue)) { kept.push(entry.cue); continue; }
    let known = 0;
    for (let i = 0; i < entry.list.length; i++) if (heard.has(entry.list[i])) known++;
    if (known * 2 < entry.list.length) kept.push(entry.cue);
  }
  /* overlapping by more than 0.05 s: some of each cue's span inside the other's */
  const keptIndex = spanIndex(kept);
  const added = now.cues.filter((f) => !keptIndex.near(f.start, f.end).some((k) => overlap(kept[k], f) > 0.05));
  if (!added.length && kept.length === was.cues.length) return there;
  const used = new Set(kept.map((cue) => cue.id));
  let n = 0;
  const free = () => { do n += 1; while (used.has(`c${n}`)); used.add(`c${n}`); return `c${n}`; };
  const settings = was.cues.find((cue) => !cue.text.includes('<c.opening>'))?.settings;
  const cues = [...kept, ...added.map((f) => ({ ...f, id: free(), ...(settings ? { settings } : {}) }))].sort((a, b) => a.start - b.start);
  return writeVtt({ ...was, cues });
}

// Only bounded measurements cross from reference analysis into a cue stylesheet.
function typography(type) {
  const color = /^#[a-f0-9]{6}$/i.test(type.color) ? ' color: ' + type.color + ';' : '';
  const font = type.font === 'serif' ? ' font-family: Georgia, serif;' : type.font === 'sans' ? ' font-family: system-ui, sans-serif;' : '';
  const size = Number.isFinite(type.height) ? ' font-size: ' + Math.max(2.5, Math.min(6, type.height)) + 'vh;' : '';
  return color + font + size;
}

function placedCaptionVtt(words, duration, preset, offset, type = {}) {
  const kept = words.filter((word) => !isFiller(word.text));
  if (!kept.length) return null;
  const { chars, css } = CAPTIONS[preset];
  const rules = { ...SUBTITLE_SEGMENT_RULES, maxChars: chars, maxMs: 4000, pauseMs: 400 };
  const cues = [];
  // Segment speech by pauses and sentences before running the caption engine's phrase splitter.
  let phrase = [];
  const flush = () => {
    if (!phrase.length) return;
    let text = '';
    const marks = phrase.map((word) => {
      if (text) text += ' ';
      const mark = { index: text.length, startMs: Math.round(word.start * 1000) };
      text += word.text;
      return mark;
    });
    const endMs = Math.round(phrase.at(-1).end * 1000);
    for (const part of segmentLine({ text, marks, startMs: marks[0].startMs, endMs }, rules)) {
      const start = Math.max(0, part.startMs / 1000);
      const end = Math.min(duration, Math.max(start + 0.15, part.endMs / 1000));
      const times = (part.marks ?? []).map((m) => ({ index: m.index, at: Math.min(end, Math.max(start, m.startMs / 1000)) + offset }));
      // Use the creator's own first phrase, only when the reference opens with display type.
      const opening = !cues.length && start < 1.5 && Number.isFinite(type.opening?.line);
      const at = opening ? type.opening.line : type.line;
      const line = Number.isFinite(at) ? Math.round(Math.max(10, Math.min(90, at))) : 90;
      // OCR and the reference editor report the centre of the text.
      // WebVTT defaults a percentage line to the top of the cue box.
      const anchor = Number.isFinite(at) ? ',center' : '';
      const center = !opening && Number.isFinite(type.center) ? Math.max(25, Math.min(75, Math.round(type.center))) : 50;
      const width = Math.min(86, 2 * Math.min(center, 100 - center) - 6);
      const words = captionText(part.text, opening ? 'quiet' : preset, times);
      if (end > start) cues.push({ id: `c${cues.length + 1}`, start: start + offset, end: end + offset,
        settings: `line:${line}%${anchor} position:${center}% align:center size:${width}%`, text: opening ? `<c.opening>${words}</c>` : words });
    }
    phrase = [];
  };
  for (const word of kept) {
    if (phrase.length && (type.perWord || word.start - phrase.at(-1).end > 0.4 || word.start - phrase[0].start > 7)) flush();
    phrase.push(word);
    if (/[.!?]["')\]]*$/.test(word.text)) flush();
  }
  flush();
  for (let i = 0; i + 1 < cues.length; i++) {
    const next = cues[i + 1].start;
    cues[i].end = type.perWord && next - cues[i].end < .35 ? next : Math.min(cues[i].end, next);
  }
  return writeVtt({ header: 'WEBVTT', notes: [], regions: [], cues: cues.filter((cue) => cue.end > cue.start + 0.001),
    styles: [`::cue { ${css}${typography(type)} }` +
      (preset === 'bold' && !type.color ? '\n::cue(.key) { color: #ffe34d; }' : '') +
      (type.opening ? `\n::cue(.opening) { background: transparent; font-weight: 700;${typography({ ...type.opening, height: 5.2 })} }` : '')] });
}
