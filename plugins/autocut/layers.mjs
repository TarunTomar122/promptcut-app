import { createHash } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { dirname, posix } from 'node:path';
import { chainOf, compile, cubeText, isImportedLut, parseCube, withChain, withLayer, withScreen } from 'promptcut/color';
import { HttpError, inside, readable, writeAtomic } from 'promptcut/plugin-server';
import { segmentLine, SUBTITLE_SEGMENT_RULES } from 'promptcut/kernel/server/subtitle-segments';
import { cueEscape, cuePlain, readVtt, writeVtt } from 'promptcut/kernel/webvtt';
import { isFiller, keptWords } from './planner.mjs';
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

function captionText(text, preset) {
  const corrected = text.replace(/\bcloud\b(?=\s+(?:work|code|cowork)\b)/gi, 'Claude');
  if (preset !== 'bold') return cueEscape(corrected);
  const words = corrected.toUpperCase().split(/\s+/);
  const index = words.reduce((best, word, i) => word.replace(/\W/g, '').length > words[best].replace(/\W/g, '').length ? i : best, 0);
  return words.map((word, i) => i === index ? `<c.key>${cueEscape(word)}</c>` : cueEscape(word)).join(' ');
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
    const plain = cuePlain(cue.text);
    const shouting = plain === plain.toUpperCase() && /[A-Z]/.test(plain);
    return { ...cue, text: captionText(preset !== 'bold' && shouting ? sentence(plain) : plain, preset) };
  });
  return writeVtt({ ...parsed, cues, styles: [captionStyle(preset)] });
}

export function captionVtt(words, plan, preset, offset) {
  return placedCaptionVtt(keptWords(words, plan), plan.duration_after, preset, offset);
}

export function timelineCaptionVtt(film, clips, words, sourceFrom, sourceLength, preset) {
  let duration = 0;
  const placed = [];
  for (const clip of clips) {
    if (clip.disabled) continue;
    const { from, to, speed, length } = film.clipSpan(clip, clip.time?.length === 2 ? undefined : sourceFrom + sourceLength, clip.id);
    const at = clip.at ?? 0;
    duration = Math.max(duration, at + length);
    /* Binary search sorted `words` by midpoint >= from - sourceFrom (with small margin for long words). */
    const relFrom = from - sourceFrom;
    const relTo = to - sourceFrom;
    let lo = 0, hi = words.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (words[mid].end < relFrom) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < words.length; i++) {
      const word = words[i];
      if (word.start >= relTo) break;
      const start = sourceFrom + word.start, end = sourceFrom + word.end;
      const mid = (start + end) / 2;
      if (mid < from || mid >= to) continue;
      const a = Math.max(from, start), b = Math.min(to, end);
      placed.push({ ...word, start: at + (clip.reverse ? to - b : a - from) / speed, end: at + (clip.reverse ? to - a : b - from) / speed });
    }
  }
  placed.sort((a, b) => a.start - b.start);
  return placedCaptionVtt(placed, duration, preset, 0);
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
  const wasByStart = wasToks.slice().sort((a, b) => a.cue.start - b.cue.start);
  const nowByStart = now.cues.map((cue) => ({ cue, list: said(cue.text) })).sort((a, b) => a.cue.start - b.cue.start);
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
  let wi = 0;
  for (const f of nowByStart) {
    while (wi < wasByStart.length && wasByStart[wi].cue.end <= f.cue.start) wi++;
    let best = null;
    let bestOv = -Infinity;
    for (let k = wi; k < wasByStart.length && wasByStart[k].cue.start < f.cue.end; k++) {
      const entry = wasByStart[k];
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
  const keptSorted = kept.slice().sort((a, b) => a.start - b.start);
  const added = [];
  let ki = 0;
  for (const { cue: f } of nowByStart) {
    while (ki < keptSorted.length && keptSorted[ki].end <= f.start + 0.05) ki++;
    let blocked = false;
    for (let k = ki; k < keptSorted.length && keptSorted[k].start < f.end - 0.05; k++) {
      if (overlap(keptSorted[k], f) > 0.05) { blocked = true; break; }
    }
    if (!blocked) added.push(f);
  }
  if (!added.length && kept.length === was.cues.length) return there;
  const used = new Set(kept.map((cue) => cue.id));
  let n = 0;
  const free = () => { do n += 1; while (used.has(`c${n}`)); used.add(`c${n}`); return `c${n}`; };
  const settings = was.cues[0]?.settings;
  const cues = [...kept, ...added.map((f) => ({ ...f, id: free(), ...(settings ? { settings } : {}) }))].sort((a, b) => a.start - b.start);
  return writeVtt({ ...was, cues });
}

function placedCaptionVtt(words, duration, preset, offset) {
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
      if (end > start) cues.push({ id: `c${cues.length + 1}`, start: start + offset, end: end + offset,
        settings: 'line:90% position:50% align:center size:86%', text: captionText(part.text, preset) });
    }
    phrase = [];
  };
  for (const word of kept) {
    if (phrase.length && (word.start - phrase.at(-1).end > 0.4 || word.start - phrase[0].start > 7)) flush();
    phrase.push(word);
    if (/[.!?]["')\]]*$/.test(word.text)) flush();
  }
  flush();
  for (let i = 0; i + 1 < cues.length; i++) cues[i].end = Math.min(cues[i].end, cues[i + 1].start);
  return writeVtt({ header: 'WEBVTT', notes: [], regions: [], cues: cues.filter((cue) => cue.end > cue.start + 0.001),
    styles: [`::cue { ${css} }${preset === 'bold' ? '\n::cue(.key) { color: #ffe34d; }' : ''}`] });
}
