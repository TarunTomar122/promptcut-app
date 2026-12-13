import { HttpError } from 'promptcut/plugin-server';
import { clipKind } from 'promptcut/kernel/media-kind';
import { isFiller, wordKey } from './planner.mjs';
import { recording, recordingSpeech } from './recordings.mjs';
import { withRecordingLock } from './recording-lock.mjs';

/**
 * Rushes: a folder of separate recordings read as one story. Each file is heard once (the shared recording cache and
 * lock), then lines said again, in another file or later in the same one, are grouped as alternative takes. Nothing
 * is chosen or cut here: every take lists its alternatives with where they came from, how alike they are, and why a
 * group is only `unsure`. Pure reading: no agent, no network, no change to the project or its film.
 */

export const RUSHES_VERSION = 1;
const MAX_FILES = 200;
const MAX_ALTERNATIVES = 24;
const NEAR = 90; // seconds: a line said again later than this in one recording may be a recap
const round = (n) => Math.round(n * 1000) / 1000;
const ENDS = /[.!?]["')\]]*$/;
const TRAILS = /(?:\.{3}|…|[-–—])["')\]]*$/;
/* Whisper's non-speech tags: [BLANK_AUDIO], [Music], (laughs), *applause*; also glued to a word by token joining */
const TAG = /\[[^\]]*\]|\([^)]*\)|\*[^*]+\*/g;
const CUE = /^(?:oh |okay |ok |no |sorry )*(?:wait|(?:wait )?(?:let me |i'll |i'm gonna |i will )?(?:redo|re do|do|try|say|start) (?:that|it|this|over)(?: again)?|one more time|take (?:two|three|four|2|3|4)|again|cut|scratch that|from the top)$/;
const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const NEGATIONS = new Set(['no', 'not', 'never', 'none', 'nothing', 'nobody', 'cannot', 'without']);

/** A word as compared: lowercase letters and digits, "3" and "three" alike, thousands separators dropped. */
export function compareKey(text) {
  const key = wordKey(String(text)).replace(/^'+|'+$/g, '');
  if (key === '1') return 'one'; // "one" is as often a pronoun as a number: compared, never a fact
  const n = NUMBERS.indexOf(key);
  return n > 1 || n === 0 ? String(n) : key;
}

const isNumber = (k) => /^\p{Nd}+$/u.test(k); // digits of any script
const isNegation = (k) => NEGATIONS.has(k) || /n't$/.test(k);
const SCRIPTS = ['Latin', 'Cyrillic', 'Greek', 'Arabic', 'Hebrew', 'Devanagari', 'Bengali', 'Thai', 'Hangul', 'Hiragana', 'Katakana', 'Han']
  .map((name) => [name, new RegExp(`\\p{Script=${name}}`, 'u')]);
/** The writing systems of a line's letters and digits, e.g. "Latin" or "Latin digits:0". */
function scriptsOf(keys) {
  const found = new Set();
  for (const k of keys) {
    for (const [name, re] of SCRIPTS) if (re.test(k)) found.add(name);
    for (const ch of k.match(/\p{Nd}/gu) ?? []) found.add(`digits:${ch.codePointAt(0) >> 4}`);
    if (/\p{L}/u.test(k) && !SCRIPTS.some(([, re]) => re.test(k))) found.add('other');
  }
  return [...found].sort().join(' ');
}

/** Numbers and negations of a line, which a retake must keep and a new claim changes. */
function facts(keys) {
  const numbers = keys.filter(isNumber).sort();
  const negations = keys.filter(isNegation).length;
  return `${numbers.join(' ')}|${negations}`;
}

/** Longest common subsequence length: shared words in the same order. */
function lcs(a, b) {
  const row = new Uint16Array(b.length + 1);
  for (const word of a) {
    let diagonal = 0;
    for (let i = 0; i < b.length; i++) {
      const above = row[i + 1];
      row[i + 1] = word === b[i] ? diagonal + 1 : Math.max(row[i], above);
      diagonal = above;
    }
  }
  return row[b.length];
}

/** Words missing from or added to `keys` against `basis`, as multisets, a few of each. */
function difference(keys, basis) {
  const count = (list) => list.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map());
  const have = count(keys), want = count(basis);
  const missing = [], extra = [];
  for (const [k, n] of want) for (let i = have.get(k) ?? 0; i < n; i++) missing.push(k);
  for (const [k, n] of have) for (let i = want.get(k) ?? 0; i < n; i++) extra.push(k);
  return { missing: missing.slice(0, 6), extra: extra.slice(0, 6) };
}

/**
 * Transcript words made safe to read: non-speech tags out (reported as unclear), bad timings dropped, times clamped to
 * the recording, in time order. `word` is the spoken text with its punctuation.
 */
export function cleanWords(raw, duration = 0) {
  const words = [], tags = [];
  for (const w of Array.isArray(raw) ? raw : []) {
    const said = typeof w?.text === 'string' ? w.text : typeof w?.word === 'string' ? w.word : null;
    let start = Number(w?.start), end = Number(w?.end);
    if (said === null || !Number.isFinite(start) || !Number.isFinite(end)) continue;
    start = Math.max(0, start);
    end = Math.max(start, end);
    if (duration > 0) { start = Math.min(start, duration); end = Math.min(end, duration); }
    const text = said.replace(TAG, ' ').replace(/\s+/g, ' ').trim();
    if (!wordKey(text)) {
      if (said.match(TAG)) tags.push({ start: round(start), end: round(end), text: said.trim().slice(0, 40) });
      continue;
    }
    words.push({ word: text, start: round(start), end: round(end) });
  }
  words.sort((a, b) => a.start - b.start || a.end - b.end);
  return { words, tags };
}

/** Lines: an end mark, a pause of 0.8 s or thirty words closes one. */
function linesOf(words) {
  const lines = [];
  let first = 0;
  words.forEach((word, last) => {
    const next = words[last + 1];
    // ASR sometimes joins a complete thought to the next attempt with a comma.
    // Preserve the lead-in when comparing the repeated clause across files.
    const clause = next && last - first >= 3 && /[,;:，；：]$/.test(word.word) && next.start - word.end >= 0.15;
    if (next && !clause && next.start - word.end < 0.8 && last - first < 29 && !ENDS.test(word.word)) return;
    const own = words.slice(first, last + 1);
    const spoken = own.filter((w) => !isFiller(w.word)).map((w) => compareKey(w.word)).filter(Boolean);
    const keys = spoken.filter((k, i) => k !== spoken[i - 1]); // "the the" said once
    const text = own.map((w) => w.word).join(' ');
    lines.push({ first, last, start: own[0].start, end: Math.max(...own.map((w) => w.end)), text, keys,
      complete: ENDS.test(word.word) && !TRAILS.test(word.word),
      stumbles: own.length - keys.length, // fillers and words said twice
      cue: CUE.test(text.toLowerCase().replace(/[^\p{L}\p{N}']/gu, ' ').trim().replace(/ +/g, ' ')) });
    first = last + 1;
  });
  return lines;
}

/** Why a line's words cannot be trusted to compare, or null. */
function unclearReason(line, i, lines, voice) {
  const count = line.last - line.first + 1;
  if (count > 3 + 10 * (line.end - line.start)) return 'too many words for the time';
  if (line.start < (lines[i - 1]?.end ?? 0) - 0.15 || line.end > (lines[i + 1]?.start ?? Infinity) + 0.15)
    return 'overlapping word times';
  const all = line.text.split(' ').map(compareKey).filter(Boolean);
  let run = 1;
  for (let k = 1; k < all.length; k++) { run = all[k] === all[k - 1] ? run + 1 : 1; if (run >= 4) return 'one word repeated (a transcription loop)'; }
  if (Array.isArray(voice) && voice.length) {
    const bins = [];
    for (let s = Math.floor(line.start); s <= Math.floor(Math.max(line.start, line.end - 0.001)); s++) bins.push(voice[s]);
    if (bins.length && bins.every((bin) => bin && bin.loudness === null)) return 'no sound under these words';
  }
  return null;
}

/** A file's lines ready to compare, its unclear spans and spoken cues. */
function readLines(file, voice) {
  const lines = linesOf(file.words);
  const unclear = [], cues = [];
  lines.forEach((line, i) => {
    line.file = file.index;
    line.index = i;
    const reason = unclearReason(line, i, lines, voice);
    line.reliable = !reason;
    if (reason) unclear.push({ start: line.start, end: line.end, text: line.text.slice(0, 200), reason });
    else if (line.cue) cues.push({ start: line.start, end: line.end, text: line.text });
  });
  return { lines, unclear, cues };
}

const quality = (line) => (line.complete ? 10 : 0) - Math.min(9, line.stumbles) + Math.min(line.keys.length, 30) / 100;

/**
 * Whether two lines are takes of one line: null, or { level: 'likely' | 'unsure', reasons, similarity }.
 * `likely` needs nearly every word shared in order, at least six words, the same numbers and negations and, in one
 * recording, no sign of a deliberate repeat. Anything weaker but still clearly related is `unsure`, with reasons.
 */
export function compareLines(a, b, between = []) {
  const shared = lcs(a.keys, b.keys);
  const min = Math.min(a.keys.length, b.keys.length), max = Math.max(a.keys.length, b.keys.length);
  if (min < 4 || shared < 4) return null;
  if (shared / min < 0.6 || shared / max < 0.45) {
    // A false start often has a very different ending. Surface near neighbours
    // with a substantial repeated opening for review, never as a sure duplicate.
    const adjacent = a.file === b.file && Math.abs(a.index - b.index) <= 2 && Math.abs(a.start - b.start) < 18;
    const opening = adjacent && shared >= 5 && lcs(a.keys.slice(0, 6), b.keys.slice(0, 6)) >= 5;
    if (!opening) return null;
  }
  const reasons = [];
  const shorter = a.keys.length <= b.keys.length ? a : b, longer = shorter === a ? b : a;
  const strong = shared / min >= 0.9 && shared / max >= 0.8;
  const abandoned = shared / min >= 0.9 && !shorter.complete && shorter.keys.length < longer.keys.length;
  if (!strong && !abandoned) reasons.push('worded differently');
  if (min < 6) reasons.push('short line');
  if (facts(a.keys) !== facts(b.keys)) reasons.push('numbers or negation differ');
  if (shorter.complete && longer.complete && shared === min && max - min >= 3)
    reasons.push('one complete line extends the other (could be a deliberate build-up)');
  if (a.file === b.file) {
    const cued = between.some((line) => line.cue);
    const gap = Math.abs(b.start - a.start);
    if (!cued && gap > NEAR) reasons.push('far apart in one recording (could be a recap or callback)');
    if (!cued && Math.abs(a.index - b.index) <= 2 && a.complete && b.complete && shared < max)
      reasons.push('neighbouring lines that differ (could be a list or contrast)');
  }
  return { level: reasons.length ? 'unsure' : 'likely', reasons, similarity: round(shared / max) };
}

const SHORT_MAX = 6; // words: a line this short is compared word for word, not by overlap
/**
 * Two short neighbouring lines in one recording that differ by one fact, or not at all: "It took six months. It took
 * three months." Too short for overlap to mean anything, so only an exact match or one changed number or negation counts,
 * and it is always `unsure`: it may as well be a list, a count, a contrast or emphasis. Null otherwise.
 */
export function shortCorrection(a, b, between = []) {
  if (a.file !== b.file || Math.abs(a.index - b.index) > 2 || Math.abs(a.start - b.start) >= 18) return null;
  if (between.some((line) => !line.cue)) return null; // only a spoken cue may sit between
  const [x, y] = a.keys.length <= b.keys.length ? [a.keys, b.keys] : [b.keys, a.keys];
  if (x.length < 3 || y.length > SHORT_MAX || y.length - x.length > 1) return null;
  if (![...x, ...y].some((k) => /\p{L}/u.test(k))) return null;
  const scripts = scriptsOf(x);
  if (!scripts || scripts.includes('other') || scripts !== scriptsOf(y)) return null; // other scripts: no word-for-word guess
  let lead = 0;
  while (lead < x.length && x[lead] === y[lead]) lead++;
  let tail = 0;
  while (tail < x.length - lead && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  const lost = x.slice(lead, x.length - tail), got = y.slice(lead, y.length - tail);
  if (lost.length + got.length === 0) {
    return { level: 'unsure', reasons: ['short line', 'said twice in a row (could be emphasis)'], similarity: 1 };
  }
  if (lost.length > 1 || got.length > 1) return null;
  const changed = [...lost, ...got];
  const number = changed.length === 2 && changed.every(isNumber);
  const negation = changed.filter(isNegation).length === 1 && !changed.some(isNumber);
  if (!number && !negation) return null; // another word changed: a list or contrast, not a correction
  return {
    level: 'unsure',
    reasons: ['short line', 'numbers or negation differ', 'neighbouring lines that differ (could be a list or contrast)'],
    similarity: round((y.length - got.length) / y.length),
  };
}

/** Pairs worth comparing: lines that share at least two distinct uncommon words. Bounded for long rushes. */
function candidatePairs(lines) {
  const postings = new Map();
  lines.forEach((line, n) => {
    for (const key of new Set(line.keys)) {
      if (!postings.has(key)) postings.set(key, []);
      postings.get(key).push(n);
    }
  });
  const pairs = [];
  lines.forEach((line, n) => {
    const counts = new Map();
    for (const key of new Set(line.keys)) {
      const list = postings.get(key);
      if (list.length > 400) continue;
      for (const m of list) if (m > n) counts.set(m, (counts.get(m) ?? 0) + 1);
    }
    for (const [m, count] of counts) if (count >= 2) pairs.push([n, m]);
  });
  return pairs;
}

/**
 * Alternative takes across and within the files, as provenance-linked groups. Pure: `files` in story order, each
 * `{ file, words: [{ word, start, end }], voice? }` (cleaned words; lines are read here unless given).
 */
export function rushTakes(given) {
  const files = given.map((f, index) => f.lines ? { ...f, index } : { ...f, index, ...readLines({ ...f, index }, f.voice) });
  const all = files.flatMap((f) => f.lines.filter((l) => l.reliable && !l.cue && l.keys.length >= 3));
  const edges = all.map(() => new Map());
  for (const [n, m] of candidatePairs(all)) {
    const a = all[n], b = all[m];
    const between = a.file === b.file
      ? files[a.file].lines.slice(Math.min(a.index, b.index) + 1, Math.max(a.index, b.index)) : [];
    const edge = compareLines(a, b, between) ?? shortCorrection(a, b, between);
    if (edge) { edges[n].set(m, edge); edges[m].set(n, edge); }
  }
  const order = all.map((_, n) => n).sort((p, q) => quality(all[q]) - quality(all[p])
    || all[q].file - all[p].file || all[q].start - all[p].start);
  const groupOf = new Array(all.length).fill(null);
  const groups = [];
  /* likely takes first, each line resembling the group's anchor; then unsure ones join or form their own */
  for (const level of ['likely', 'unsure']) {
    for (const n of order) {
      const own = groupOf[n];
      if (own && own.anchor !== n) continue;
      const joining = [...edges[n]].filter(([m, edge]) => groupOf[m] === null && (level === 'unsure' || edge.level === 'likely'));
      if (!joining.length) continue;
      const group = own ?? { anchor: n, members: new Map([[n, null]]) };
      if (!own) { groupOf[n] = group; groups.push(group); }
      for (const [m, edge] of joining) { group.members.set(m, edge); groupOf[m] = group; }
    }
  }
  /* consecutive lines grouped alike in every alternative are one passage */
  const at = new Map();
  for (const g of groups) {
    g.alts = [...g.members].map(([n, edge]) => ({ lines: [all[n]], edges: [edge], anchor: n === g.anchor }));
    for (const alt of g.alts) at.set(`${alt.lines[0].file}:${alt.lines[0].index}`, g);
  }
  groups.sort((p, q) => {
    const a = p.alts.map((x) => x.lines[0]).sort((x, y) => x.file - y.file || x.start - y.start)[0];
    const b = q.alts.map((x) => x.lines[0]).sort((x, y) => x.file - y.file || x.start - y.start)[0];
    return a.file - b.file || a.start - b.start;
  });
  const merged = new Set();
  for (const g of groups) {
    if (merged.has(g)) continue;
    for (;;) {
      const tail = (alt) => alt.lines.at(-1);
      const next = at.get(`${tail(g.alts[0]).file}:${tail(g.alts[0]).index + 1}`);
      if (!next || next === g || merged.has(next) || next.alts.length !== g.alts.length) break;
      const pairs = g.alts.map((alt) => next.alts.find((o) => o.lines[0].file === tail(alt).file && o.lines[0].index === tail(alt).index + 1));
      if (pairs.some((p) => !p) || new Set(pairs).size !== pairs.length) break;
      g.alts.forEach((alt, i) => { alt.lines.push(...pairs[i].lines); alt.edges.push(...pairs[i].edges); });
      merged.add(next);
    }
  }
  return groups.filter((g) => !merged.has(g)).map((g, id) => describe(g, files, id));
}

function describe(group, files, id) {
  const alts = group.alts.slice().sort((p, q) => p.lines[0].file - q.lines[0].file || p.lines[0].start - q.lines[0].start);
  const reference = Math.max(0, alts.findIndex((alt) => alt.anchor));
  const keysOf = (alt) => alt.lines.flatMap((l) => l.keys);
  const basis = keysOf(alts[reference]);
  const reasons = new Set();
  const out = alts.map((alt, i) => {
    const first = alt.lines[0], last = alt.lines.at(-1);
    const keys = keysOf(alt);
    const edges = alt.edges.filter(Boolean);
    const unsure = edges.filter((e) => e.level === 'unsure');
    unsure.forEach((e) => e.reasons.forEach((r) => reasons.add(r)));
    const words = files[first.file].words;
    return {
      file: files[first.file].file, start: first.start, end: Math.max(...alt.lines.map((l) => l.end)),
      text: words.slice(first.first, last.last + 1).map((w) => w.word).join(' '),
      words: [first.first, last.last],
      lines: alt.lines.length,
      complete: last.complete,
      stumbles: alt.lines.reduce((sum, l) => sum + l.stumbles, 0),
      similarity: i === reference ? 1 : round(lcs(keys, basis) / Math.max(keys.length, basis.length)),
      confidence: unsure.length ? 'unsure' : 'likely',
      ...(i === reference ? {} : (() => { const d = difference(keys, basis); return d.missing.length || d.extra.length ? { differs: d } : {}; })()),
      ...(unsure.length ? { reasons: [...new Set(unsure.flatMap((e) => e.reasons))] } : {}),
    };
  });
  if (out.length > 8) reasons.add('said many times (could be a refrain)');
  const filesIn = new Set(out.map((a) => a.file));
  const cues = [];
  for (const name of filesIn) {
    const f = files.find((x) => x.file === name);
    const spans = out.filter((a) => a.file === name);
    if (spans.length < 2) continue;
    const from = Math.min(...spans.map((a) => a.start)), to = Math.max(...spans.map((a) => a.end));
    for (const c of f.cues) if (c.start >= from && c.end <= to) cues.push({ file: name, ...c });
  }
  return {
    id: `take-${id + 1}`,
    confidence: reasons.size || out.some((a) => a.confidence === 'unsure') ? 'unsure' : 'likely',
    spread: filesIn.size === 1 ? 'one-file' : filesIn.size === out.length ? 'across-files' : 'mixed',
    reference,
    alternatives: out.slice(0, MAX_ALTERNATIVES),
    ...(out.length > MAX_ALTERNATIVES ? { more: out.length - MAX_ALTERNATIVES } : {}),
    ...(reasons.size ? { reasons: [...reasons] } : {}),
    ...(cues.length ? { cues } : {}),
  };
}

function checkPaths(paths) {
  if (!Array.isArray(paths) || !paths.length) throw new HttpError(400, 'Give one or more project recordings, in story order.');
  if (paths.length > MAX_FILES) throw new HttpError(400, `Give at most ${MAX_FILES} recordings at once.`);
  const seen = new Set();
  for (const path of paths) {
    if (typeof path !== 'string' || !path.trim() || path.includes('\0'))
      throw new HttpError(400, 'Each recording is a path relative to the project.');
    if (seen.has(path)) throw new HttpError(400, `${path} is listed twice.`);
    seen.add(path);
  }
}

/** Optional edit points from the recording, in seconds. Leave the recognised times
 * alone for display and captions. Only trust sustained quiet BETWEEN word centres:
 * that keeps the two words on opposite sides if the excerpt is transcribed again.
 * Two handles on a long pause keep a short breath on each side. */
export function speechEdges(words, quiet) {
  if (!Array.isArray(quiet) || !quiet.length) return;
  let j = 0;
  for (const [i, right] of words.entries()) {
    if (!i) continue;
    const left = words[i - 1];
    if (left.end > right.start || left.end <= left.start || right.end <= right.start) continue;
    const lo = Math.max((left.start + left.end) / 2 + .015, left.end - .32);
    const hi = Math.min((right.start + right.end) / 2 - .015, right.start + .32);
    while (j < quiet.length && (!Array.isArray(quiet[j]) || quiet[j][1] < lo)) j++;
    for (let k = j; k < quiet.length; k++) {
      const span = quiet[k];
      if (!Array.isArray(span)) continue;
      const [a, b] = span;
      if (a > hi) break;
      if (!Number.isFinite(a) || !Number.isFinite(b) || b - a < .14) continue;
      // A pause far from one of the words could be unrecognised dialogue.
      if (a > left.end + .24 || b < right.start - .24) continue;
      const min = Math.max(lo, a + .055), max = Math.min(hi, b - .055);
      if (min > max) continue;
      const clamp = t => round(Math.max(min, Math.min(max, t)));
      const middle = (a + b) / 2;
      left.cutAfter = clamp(Math.min(middle, a + .22));
      right.cutBefore = clamp(Math.max(middle, b - .22));
      break;
    }
  }
}

async function readOne(root, path, index, { signal, listen, progress, wordsOnly }) {
  const base = { file: path, index, duration: 0, words: [], audio: false, cached: false, unclear: [], cues: [] };
  const fail = (status, error) => {
    if (signal?.aborted) throw signal.reason ?? error;
    return { ...base, status, ...(error ? { error: String(error.message ?? error).slice(0, 300) } : {}) };
  };
  if (!['video', 'sound'].includes(clipKind(path))) return fail('unavailable', new Error('Not a video or audio file.'));
  let media, facts;
  try {
    media = await recording(root, path, signal);
    facts = await media.facts();
  } catch (error) { return fail('unavailable', error); }
  const duration = round(Number(facts.duration) || 0);
  let cached = false;
  let speech;
  try {
    speech = await withRecordingLock(media, signal, () => recordingSpeech(media, { signal, listen, progress, wordsOnly, onCached: () => { cached = true; } }),
      () => progress({ step: 'rushes', status: path, message: 'waiting for another reader of this recording' }));
  } catch (error) { return fail('unavailable', error); }
  signal?.throwIfAborted();
  const { words, tags } = cleanWords(speech.words, duration);
  speechEdges(words, speech.quiet);
  const file = { ...base, duration, words, audio: Boolean(facts.audio), cached };
  const { lines, unclear, cues } = readLines(file, speech.voice);
  for (const tag of tags) unclear.push({ ...tag, reason: 'non-speech tag' });
  unclear.sort((a, b) => a.start - b.start);
  const status = !facts.audio ? 'no-audio' : words.length ? 'ok' : 'silent';
  return { ...file, status, lines, unclear, cues, ...(speech.needsPauses ? { needsPauses: true } : {}) };
}

/**
 * The speech of each recording, in the order given, and the takes said more than once.
 * @param {string} root the project folder
 * @param {string[]} paths project-relative recordings in story order
 * @param {{ signal?: AbortSignal, progress?: Function, listen?: Function, wordsOnly?: boolean }} [options] `listen` replaces the local
 *   speech model (tests); a cached transcript is never heard again
 */
export async function rushesSpeech(root, paths, { signal, progress = () => {}, listen, wordsOnly = false } = {}) {
  checkPaths(paths);
  signal?.throwIfAborted();
  const read = [];
  for (const [index, path] of paths.entries()) {
    signal?.throwIfAborted();
    progress({ step: 'rushes', status: path, message: `${index + 1}/${paths.length}` });
    read.push(await readOne(root, path, index, { signal, listen, progress, wordsOnly }));
  }
  const ready = read.map((f) => ({ ...f, lines: f.lines ?? [], cues: f.cues ?? [] }));
  const takes = rushTakes(ready);
  const files = read.map(({ index, lines, ...f }) => f);
  return {
    version: RUSHES_VERSION,
    files,
    takes,
    summary: {
      files: files.length,
      heard: files.filter((f) => f.status === 'ok').length,
      words: files.reduce((sum, f) => sum + f.words.length, 0),
      duration: round(files.reduce((sum, f) => sum + f.duration, 0)),
      takes: takes.length,
      likely: takes.filter((t) => t.confidence === 'likely').length,
      unsure: takes.filter((t) => t.confidence === 'unsure').length,
    },
  };
}
