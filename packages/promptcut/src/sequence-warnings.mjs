// @ts-check
/**
 * Plain checks over a cut, in editor order, for slips a person would want to hear about before export:
 *  - the same source footage used twice (an accidental repeat),
 *  - the same sentence kept from two different takes (alternate repeated quotes),
 *  - a visible jump cut: two lines back to back from one source that do not follow on, with no full-picture shot
 *    covering at least 100 ms either side of the cut.
 * Pure and deterministic; no Node or DOM APIs, so it runs in the browser and in Node. Times are integer source ms.
 * Line numbers in messages are 1-based. It never says which of two near-matching lines is right.
 */

/**
 * @typedef {{ start: number, end: number, offset: number, inset?: boolean }} Cutaway
 * @typedef {{ file: string, start: number, end: number, text?: string, picture?: boolean, intentionalRepeat?: boolean, cutaway?: Cutaway }} SeqLine
 * @typedef {{ code: 'duplicate-footage' | 'repeated-quote' | 'near-repeated-quote' | 'jump-cut' | 'sentence-edge', message: string, lines: number[] }} SeqWarning
 */

export const MAX_WARNINGS = 20;
/** Gap or overlap between back-to-back pieces of one source still read as continuous. */
const CONTINUOUS_MS = 40;
/** A shot must cover this much either side of a cut to hide it. */
const COVER_MS = 100;
/** Shared footage shorter than this is not called a repeat (handles, trims). */
const MIN_REPEAT_MS = 300;
const MIN_QUOTE_WORDS = 4;

const NEGATIONS = new Set(['not', 'no', 'never', 'none', 'nothing', 'nobody', 'neither', 'nor', 'without', 'cannot', "can't", "don't", "doesn't", "didn't", "won't", "isn't", "aren't", "wasn't", "weren't", "shouldn't", "wouldn't", "couldn't", "haven't", "hasn't", "hadn't"]);
const NUMBER_WORDS = new Set(['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'twenty', 'thirty', 'forty', 'fifty', 'hundred', 'thousand', 'million', 'billion', 'half', 'first', 'second', 'third', 'once', 'twice']);

/** @param {unknown} n */
const num = (n) => typeof n === 'number' && Number.isFinite(n);

/** @param {number} ms */
function clock(ms) {
  const t = Math.max(0, Math.round(ms / 100)) / 10;
  const m = Math.floor(t / 60);
  const s = (t - m * 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}

/** @param {string} file */
function baseName(file) {
  const parts = String(file).split(/[\\/]/);
  return parts[parts.length - 1] || String(file);
}

/** @param {string} text */
function words(text) {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/(\d),(\d)/g, '$1$2')
    .split(/[^\p{L}\p{M}\p{N}'.%$]+/u)
    .map((w) => w.replace(/^[.']+|[.']+$/g, ''))
    .filter(Boolean);
}

/**
 * Text that is really a file name or empty is not speech.
 * @param {string | undefined} text
 * @param {string} file
 */
function speech(text, file) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  if (!t) return null;
  const name = baseName(file).toLowerCase();
  const stem = name.replace(/\.[a-z0-9]{1,5}$/, '');
  const low = t.toLowerCase();
  if (low === name || low === stem || low === String(file).toLowerCase()) return null;
  if (!/\s/.test(t) && /\.[a-z0-9]{2,5}$/i.test(t)) return null; // a lone "clip_03.mov"
  if (/^[\w\-. ]*[\\/][\w\-./\\ ]*$/.test(t) && /\.[a-z0-9]{2,5}$/i.test(t)) return null; // a path
  const w = words(t);
  return w.length ? w : null;
}

/** @param {string} w */
const isNumber = (w) => /^\$?\p{Nd}+(?:\.\p{Nd}+)?%?$/u.test(w) || NUMBER_WORDS.has(w);

// Index adjacent words once. Only lines sharing a pair can meet the
// similarity threshold. A second key catches short changes like six → three.
/** @param {string[]} words */
function indexWords(words) {
  /** @type {Map<string, number>} */
  const pairs = new Map();
  for (let j = 1; j < words.length; j++) {
    const key = words[j-1] + ' ' + words[j];
    pairs.set(key, (pairs.get(key) ?? 0) + 1);
  }
  const facts = words.map(w => isNumber(w) ? '#' : NEGATIONS.has(w) ? '' : w).filter(Boolean).join(' ');
  return { pairs, facts, text: words.join(' ') };
}

/**
 * What differs in numbers or negation between two near-matching lines, as short phrases.
 * @param {string[]} a @param {string[]} b
 */
function meaningDiffs(a, b) {
  /** @type {string[]} */
  const out = [];
  const nums = (/** @type {string[]} */ w) => w.filter(isNumber).join(' ');
  if (nums(a) !== nums(b)) out.push('numbers');
  const neg = (/** @type {string[]} */ w) => w.filter((x) => NEGATIONS.has(x) || /n't$/.test(x)).length;
  if (neg(a) !== neg(b)) out.push('negation (a "not"/"no" in one but not the other)');
  return out;
}

/**
 * @param {unknown} raw
 * @returns {SeqWarning[]}
 */
export function sequenceWarnings(raw) {
  if (!Array.isArray(raw)) return [];
  /** @type {{ i: number, line: SeqLine, len: number, at: number, words: string[] | null }[]} */
  const items = [];
  let at = 0;
  raw.forEach((line, i) => {
    if (!line || typeof line !== 'object' || typeof line.file !== 'string' || !line.file) return;
    if (!num(line.start) || !num(line.end) || line.end <= line.start) return;
    const len = line.end - line.start;
    items.push({ i, line, len, at, words: speech(line.text, line.file) });
    at += len;
  });

  /** @type {(SeqWarning & { order: number })[]} */
  const out = [];
  /** @param {SeqWarning['code']} code @param {number[]} lines @param {string} message */
  const add = (code, lines, message) => out.push({ code, lines, message, order: Math.min(...lines) * 10 + out.length / 1e6 });

  // A recogniser may place a word or two from the next sentence on
  // this side of a cut. Only flag a continuing source that was separated
  // in the edit. The user can hear the join and decide about the caption.
  for (const { i, line, words } of items) {
    if (!words || words.length < 5 || !line.text || i + 1 >= raw.length) continue;
    const tail = /[.!?。！？।]\s+([\p{L}’'-]+(?:\s+[\p{L}’'-]+)?)$/u.exec(line.text.trim())?.[1];
    if (!tail || tail.length > 28) continue;
    const follows = items.find(x => x.i !== i && x.line.file === line.file && Math.abs(x.line.start - line.end) <= CONTINUOUS_MS);
    if (!follows || follows.i === i + 1 || !follows.words) continue;
    add('sentence-edge', [i + 1, follows.i + 1],
      `Line ${i + 1} ends with “${tail}” after a full sentence. Listen at the cut and check whether those words belong on line ${follows.i + 1}.`);
  }

  // --- 1. Duplicate footage: same source range used twice, not back to back continuations.
  /** @type {Set<string>} */
  const dupPairs = new Set();
  for (let a = 0; a < items.length && dupPairs.size < MAX_WARNINGS; a++) {
    for (let b = a + 1; b < items.length; b++) {
      if (dupPairs.size >= MAX_WARNINGS) break;
      const A = items[a], B = items[b];
      if (A.line.file !== B.line.file) continue;
      if (A.line.intentionalRepeat || B.line.intentionalRepeat) continue; // marked as an on-purpose call-back
      const ov = Math.min(A.line.end, B.line.end) - Math.max(A.line.start, B.line.start);
      if (ov < MIN_REPEAT_MS || ov < 0.5 * Math.min(A.len, B.len)) continue;
      dupPairs.add(`${a}:${b}`);
      add('duplicate-footage', [A.i + 1, B.i + 1],
        `Lines ${A.i + 1} and ${B.i + 1} both use ${baseName(A.line.file)} from ${clock(Math.max(A.line.start, B.line.start))} to ${clock(Math.min(A.line.end, B.line.end))}, so the same moment plays twice. Check whether you want both.`);
    }
  }

  // --- 2. Repeated quotes from different footage (two takes of one sentence both kept).
  const index = items.map(({ words }) => words && words.length >= MIN_QUOTE_WORDS ? indexWords(words) : null);
  /** @type {Map<string, number[]>} */
  const byPair = new Map();
  index.forEach((info, i) => {
    if (!info) return;
    for (const k of [...info.pairs.keys(), '\0' + info.facts]) {
      const list = byPair.get(k);
      if (list) list.push(i); else byPair.set(k, [i]);
    }
  });
  let repeats = 0;
  for (let a = 0; a < items.length && repeats < MAX_WARNINGS; a++) {
    const A = items[a], left = index[a];
    if (!A.words || !left || A.line.intentionalRepeat) continue;
    /** @type {Map<number, number>} */
    const counts = new Map();
    for (const [key, count] of left.pairs) {
      for (const b of byPair.get(key) ?? []) {
        if (b > a) counts.set(b, (counts.get(b) ?? 0) + Math.min(count, index[b]?.pairs.get(key) ?? 0));
      }
    }
    for (const b of byPair.get('\0' + left.facts) ?? []) if (b > a && !counts.has(b)) counts.set(b, 0);
    for (const [b, shared] of counts) {
      const B = items[b], right = index[b];
      if (!B.words || !right || B.line.intentionalRepeat || dupPairs.has(`${a}:${b}`)) continue;
      const exact = left.text === right.text;
      const sim = 2 * shared / (A.words.length + B.words.length - 2);
      if (sim < .7 && (left.facts !== right.facts || Math.abs(A.words.length - B.words.length) > 1)) continue;
      const diffs = exact ? [] : meaningDiffs(A.words, B.words);
      if (sim < .7) {
        if (!diffs.length) continue;
        // Only a single correction may bypass the normal similarity rule.
        const [shorter, longer] = A.words.length <= B.words.length ? [A.words, B.words] : [B.words, A.words];
        let first = 0;
        while (first < shorter.length && shorter[first] === longer[first]) first++;
        const skip = shorter.length === longer.length ? 1 : 0;
        if (shorter.slice(first+skip).join(' ') !== longer.slice(first+1).join(' ')) continue;
      }
      if (++repeats > MAX_WARNINGS) break;
      if (exact) {
        add('repeated-quote', [A.i + 1, B.i + 1],
          `Lines ${A.i + 1} and ${B.i + 1} say the same words ("${short(A.line.text)}") from different takes. Check whether you want both.`);
      } else {
        const extra = diffs.length
          ? ` They differ in ${diffs.join(' and ')}, so the meaning may not be the same. Check which one you want.`
          : ' They read like two takes of the same sentence. Check whether both should stay.';
        add('near-repeated-quote', [A.i + 1, B.i + 1],
          `Lines ${A.i + 1} and ${B.i + 1} are nearly the same: "${short(A.line.text)}" and "${short(B.line.text)}".${extra}`);
      }
    }
  }

  // --- 3. Visible jump cuts between back-to-back lines of one source.
  /** @type {[number, number][]} full-picture cover, sequence ms */
  const cover = [];
  for (const it of items) {
    const c = it.line.cutaway;
    if (!c || typeof c !== 'object' || c.inset) continue;
    if (!num(c.start) || !num(c.end) || !num(c.offset) || c.end <= c.start) continue;
    const s = it.at + c.offset;
    cover.push([s, s + (c.end - c.start)]);
  }
  cover.sort((x, y) => x[0] - y[0]);
  /** @type {[number, number][]} */
  const merged = [];
  for (const [s, e] of cover) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  /** @param {number} s @param {number} e */
  const covered = (s, e) => merged.some(([cs, ce]) => cs <= s && ce >= e);

  for (let k = 1; k < items.length; k++) {
    const P = items[k - 1], N = items[k];
    if (P.i + 1 !== N.i) continue; // a skipped (invalid) line sits between them
    if (P.line.file !== N.line.file) continue;
    if (P.line.picture === false || N.line.picture === false) continue; // no picture shown, nothing to jump
    const gap = N.line.start - P.line.end;
    if (Math.abs(gap) <= CONTINUOUS_MS) continue; // normal continuous clip
    const cut = N.at;
    if (covered(cut - COVER_MS, cut + COVER_MS)) continue;
    const what = gap > 0
      ? `skips ${secs(gap)} of ${baseName(P.line.file)} (${clock(P.line.end)} to ${clock(N.line.start)})`
      : `goes back ${secs(-gap)} in ${baseName(P.line.file)} (from ${clock(P.line.end)} to ${clock(N.line.start)})`;
    add('jump-cut', [P.i + 1, N.i + 1],
      `The cut from line ${P.i + 1} to line ${N.i + 1} ${what}, so the picture may jump. A full-frame shot covering at least ${COVER_MS} ms either side of the cut would hide it; an inset does not.`);
  }

  out.sort((x, y) => x.order - y.order);
  return out.slice(0, MAX_WARNINGS).map(({ code, message, lines }) => ({ code, message, lines }));
}

/** @param {number} ms */
function secs(ms) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** @param {string | undefined} text */
function short(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > 60 ? `${t.slice(0, 57).trimEnd()}…` : t;
}
