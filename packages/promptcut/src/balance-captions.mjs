// @ts-check
/**
 * Word-timed captions regrouped after a film's sequence is put together. Each clip's captions are cut on their own, so
 * a clip's edge (or a greedy length cut) can leave one word on screen by itself for a moment: "By", "fitting",
 * "all.", "weekend.". Here the cues of the whole sequence are read as one stream of timed words and cut again into
 * phrases: at sentence ends, clause marks and the speaker's pauses, one line each, long enough to read.
 *
 * Only machine-made cues are touched: no settings, one line, nothing but words and WebVTT timestamps (one word between
 * two timestamps). Any other cue (styled, positioned, imported, several lines) is kept as it is and nothing is joined
 * across it. Words, punctuation and their order are kept exactly; every word keeps its own instant; a new cue starts
 * at its first word's instant and ends where its last word ended (the next word's timestamp, or the old cue's end).
 * No time is made up. A cue that comes out the same is the same object; ids are reused and stay unique.
 *
 * Plain JavaScript with no dependencies: Studio's page and Node import it as it is.
 */

import { cuePlain, vttSeconds, vttTime } from './webvtt.mjs';

/** @typedef {import('./webvtt.mjs').VttCue} VttCue */

export const BALANCE_CAPTION_RULES = Object.freeze({
  /** Longest cue in Latin script, in characters (as subtitle-segments). */
  maxChars: 42,
  /** Longest cue with CJK, in cells: a full-width character is 1, anything else ½. */
  maxCells: 16,
  /** A pause this long between words counts fully as a boundary. */
  pauseMs: 500,
  /** A pause this long is never bridged: the cue would hang over the silence. */
  hardPauseMs: 1000,
  /** Shorter on screen than this cannot be read. */
  minMs: 700,
  /** Longer than this is a wall of text. */
  maxMs: 7000,
  /** The most words one cue may hold. */
  maxWords: 40,
  cost: Object.freeze({
    /* each cue, and how uneven: balance × (width / cap)² */
    piece: 10, balance: 4,
    /* a word on its own; a cue under minMs (× how far under); over maxMs (× how far over) */
    lone: 8, short: 10, long: 20,
    /* a cut after a sentence end, a clause mark, a pause (× its share of pauseMs), where a cue already ended */
    sentence: -12, clause: -6, pause: -10, kept: -2,
    /* a cut before a conjunction, before a preposition; after a word that leans on the next */
    conjunction: -4, preposition: -2, leansForward: 6,
    /* a cut between two CJK characters, before a particle that leans back, inside a word (timed in parts) */
    cjk: 1, leansBack: 8, inWord: 30,
  }),
});

/* written without spaces between words */
const NO_SPACE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}々〆ー　-〿＀-･]/u;
const WIDE = /[ᄀ-ᅟ⺀-꓏ꥠ-꥿가-힣豈-﫿︐-︙︰-﹯＀-｠￠-￦]/;
const CLOSERS = /[\s"'’”»)\]}）」』】]+$/u;
const SENTENCE_END = /(?:[!?…。！？؟।॥۔‼]|[^.]\.|\.{3})$/u;
const CLAUSE_END = /[,;:，；：、،؛—–]$/u;
const NEVER_ENDS = new Set(['mr.', 'mrs.', 'ms.', 'dr.', 'prof.', 'sr.', 'jr.', 'st.', 'vs.', 'e.g.', 'i.e.', 'etc.,', 'no.', 'vol.', 'fig.']);
const CONJUNCTIONS = new Set(['and', 'but', 'or', 'so', 'because', 'that', 'which', 'who', 'when', 'while', 'if', 'then', 'where', 'although', 'though', 'unless', 'until', 'since', 'whereas', 'y', 'pero', 'porque', 'que', 'et', 'mais', 'parce', 'und', 'aber', 'weil', 'dass', 'e', 'ma', 'perché', 'mas']);
const PREPOSITIONS = new Set(['in', 'on', 'at', 'for', 'with', 'from', 'by', 'to', 'into', 'onto', 'about', 'after', 'before', 'during', 'without', 'through', 'over', 'under', 'like',
  'en', 'con', 'para', 'por', 'sin', 'desde', 'avec', 'pour', 'dans', 'sur', 'sans', 'mit', 'für', 'ohne', 'nach', 'bei', 'com', 'em']);
const LEANS_FORWARD = new Set(['a', 'an', 'the', 'by', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'into', 'my', 'your', 'our', 'their', 'his', 'her', 'its', 'this', 'these', 'those', 'and', 'or', 'but', 'i', 'we', 'you', 'they', 'he', 'she', 'very', 'so', 'not', 'el', 'la', 'los', 'las', 'un', 'una', 'de', 'le', 'les', 'des', 'du', 'der', 'die', 'das', 'ein', 'eine', 'il', 'lo', 'gli']);
const LEANS_BACK = /^[了的们吗呢吧啊呀嘛着过地得のはがをにでともへよねか]/;

/**
 * @typedef {{ raw: string, plain: string, t: number, tag: string | null, end: number, sep: string, cue: number, last: boolean }} Word
 *   raw: as written in the cue (entities kept); t: its instant; tag: the timestamp tag it had, if any; end: when it
 *   ends (the next word's instant in its cue, or the cue's end); sep: what follows it in its cue; cue: index of its cue.
 */

/**
 * A cue read as timed words, or null when it is not a plain machine-made word-timed cue.
 * @param {VttCue} cue @param {number} index @returns {Word[] | null}
 */
function cueWords(cue, index) {
  if ((cue.settings ?? '').trim() || typeof cue.text !== 'string' || /[\r\n]/.test(cue.text)) return null;
  if (!(Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.end > cue.start)) return null;
  const parts = cue.text.trim().split(/(<[^<>]*>)/);
  /** @type {Word[]} */
  const words = [];
  for (let i = 0; i < parts.length; i += 2) {
    const seg = parts[i];
    if (/[<>]/.test(seg)) return null;
    const m = /^(\S+)(\s*)$/.exec(seg);
    if (!m) return null; /* empty, or several words to one timestamp */
    let t = cue.start, tag = null;
    if (i > 0) {
      tag = parts[i - 1];
      t = vttSeconds(tag.slice(1, -1));
      if (!Number.isFinite(t) || t < words[words.length - 1].t || t > cue.end) return null;
    }
    if (words.length) words[words.length - 1].end = t;
    const plain = cuePlain(m[1]);
    if (!plain.trim()) return null;
    words.push({ raw: m[1], plain, t, tag, end: cue.end, sep: i + 2 < parts.length ? m[2] : '', cue: index, last: false });
  }
  if (!words.length) return null;
  words[words.length - 1].last = true;
  return words;
}

const lastChar = (/** @type {string} */ s) => [...s].pop() ?? '';
const firstChar = (/** @type {string} */ s) => [...s][0] ?? '';
const bare = (/** @type {string} */ s) => s.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/** @param {string} plain */
function endsSentence(plain) {
  const s = plain.replace(CLOSERS, '');
  if (NEVER_ENDS.has(s.toLowerCase())) return false;
  return SENTENCE_END.test(s);
}
const endsClause = (/** @type {string} */ plain) => CLAUSE_END.test(plain.replace(CLOSERS, ''));

/**
 * Cut one run of words into cues at the least cost. Returns piece boundaries [i, j) or null when nothing valid exists.
 * @param {Word[]} w @param {typeof BALANCE_CAPTION_RULES} R
 */
function cut(w, R) {
  const C = R.cost, n = w.length;
  const pauseS = R.pauseMs / 1000, hardS = R.hardPauseMs / 1000, minS = R.minMs / 1000, maxS = R.maxMs / 1000;
  /* what a cut after word k costs; Infinity where a pause is never bridged is handled in pieces */
  const gap = w.map((x, k) => (k + 1 < n ? Math.max(0, w[k + 1].t - x.end) : 0));
  const cutCost = w.map((x, k) => {
    if (k + 1 >= n) return 0;
    const next = w[k + 1];
    const a = lastChar(x.plain), b = firstChar(next.plain);
    let c = 0;
    const sentence = endsSentence(x.plain), clause = !sentence && endsClause(x.plain);
    if (sentence) c += C.sentence;
    if (clause) c += C.clause;
    c += C.pause * Math.min(1, gap[k] / pauseS);
    if (x.last) c += C.kept;
    if (!sentence && !clause) {
      if (LEANS_FORWARD.has(bare(x.plain))) c += C.leansForward;
      if (CONJUNCTIONS.has(bare(next.plain))) c += C.conjunction;
      else if (PREPOSITIONS.has(bare(next.plain))) c += C.preposition;
      if (NO_SPACE.test(a) && NO_SPACE.test(b)) c += C.cjk + (LEANS_BACK.test(next.plain) ? C.leansBack : 0);
      else if (!x.last && x.sep === '') c += C.inWord;
    }
    return c;
  });
  /* the separator between word k and k+1 when they share a cue */
  const sepAfter = w.map((x, k) => (k + 1 >= n ? '' : !x.last ? x.sep : NO_SPACE.test(lastChar(x.plain)) && NO_SPACE.test(firstChar(w[k + 1].plain)) ? '' : ' '));

  const best = new Array(n + 1).fill(Infinity);
  const from = new Array(n + 1).fill(-1);
  best[0] = 0;
  for (let j = 1; j <= n; j++) {
    let chars = 0, wide = 0, other = 0;
    for (let i = j - 1; i >= 0 && j - i <= R.maxWords; i--) {
      if (i < j - 1 && gap[i] >= hardS) break;
      const add = w[i].plain + sepAfter[i].slice(0, i < j - 1 ? undefined : 0);
      for (const ch of add) (WIDE.test(ch) ? wide++ : other++);
      chars += [...add].length;
      const cells = wide ? wide + other / 2 : chars;
      const cap = wide ? R.maxCells : R.maxChars;
      if (i < j - 1 && cells > cap) break;
      if (!Number.isFinite(best[i])) continue;
      const start = w[i].t, end = w[j - 1].end;
      /* strict WebVTT: end after start, every inner timestamp after the start and before the end */
      if (!(end > start) || (j - 1 > i && !(w[i + 1].t > start)) || (j - 1 > i && !(w[j - 1].t < end))) continue;
      const dur = end - start;
      let c = C.piece + C.balance * (cells / cap) ** 2;
      if (j - i === 1 && n > 1) c += C.lone;
      if (dur < minS) c += C.short * (1 - dur / minS);
      if (dur > maxS) c += C.long * (dur / maxS - 1) + C.long / 4;
      if (i > 0) c += cutCost[i - 1];
      const total = best[i] + c;
      if (total < best[j] - 1e-9) { best[j] = total; from[j] = i; }
    }
  }
  if (!Number.isFinite(best[n])) return null;
  /** @type {[number, number][]} */
  const pieces = [];
  for (let j = n; j > 0; j = from[j]) pieces.unshift([from[j], j]);
  return { pieces, sepAfter };
}

/**
 * The cues regrouped into balanced phrases (see the top of this file). The input is not changed; cues that are not
 * plain word-timed ones come back as they are, in their place.
 * @param {readonly VttCue[]} cues @param {Partial<typeof BALANCE_CAPTION_RULES>} [rules]
 * @param {readonly number[]} [sourceChanges] sorted timeline ms of source changes
 * @returns {VttCue[]}
 */
export function balanceCaptions(cues, rules, sourceChanges = []) {
  const R = { ...BALANCE_CAPTION_RULES, ...rules, cost: { ...BALANCE_CAPTION_RULES.cost, ...rules?.cost } };
  const list = [...cues];
  const used = new Set(list.map((c) => c.id).filter(Boolean));
  /** @type {VttCue[]} */
  const out = [];
  let i = 0, boundary = 0;
  while (i < list.length) {
    const first = cueWords(list[i], i);
    if (!first) { out.push(list[i++]); continue; }
    /* a run: consecutive plain word-timed cues, in order, not overlapping */
    const words = [...first];
    let j = i + 1;
    for (; j < list.length; j++) {
      // A sentence from a different recording may belong to another speaker.
      // Keep source changes as boundaries even if the voices have no pause.
      while (boundary < sourceChanges.length && sourceChanges[boundary] <= Math.round(list[j-1].start * 1000)) boundary++;
      if (boundary < sourceChanges.length && sourceChanges[boundary] <= Math.round(list[j].start * 1000)) break;
      if (list[j].start < list[j - 1].end - 1e-6) break;
      const more = cueWords(list[j], j);
      if (!more) break;
      words.push(...more);
    }
    out.push(...regroup(list, i, j, words, R, used));
    i = j;
  }
  return out;
}

/**
 * @param {VttCue[]} list @param {number} from @param {number} to @param {Word[]} words
 * @param {typeof BALANCE_CAPTION_RULES} R @param {Set<string>} used
 * @returns {VttCue[]}
 */
function regroup(list, from, to, words, R, used) {
  const original = list.slice(from, to);
  /* only where something was timed word by word, and there is something to regroup */
  if (to - from < 2 && words.length < 2) return original;
  if (!original.some((c) => c.text.includes('<'))) return original;
  const result = cut(words, R);
  if (!result) return original;
  const { pieces, sepAfter } = result;
  /* ids: a piece takes its first word's cue id while it is free; the others free up as their cues go */
  const runIds = new Set(original.map((c) => c.id).filter(Boolean));
  const taken = new Set();
  return pieces.map(([a, b]) => {
    const w = words.slice(a, b);
    const same = w[0].t === list[w[0].cue].start && w[0].cue === w[w.length - 1].cue && a === words.findIndex((x) => x.cue === w[0].cue)
      && w[w.length - 1].last;
    const source = list[w[0].cue];
    if (same) { taken.add(source.id); return source; }
    let id = source.id;
    if (id && taken.has(id)) id = [...runIds].find((x) => !taken.has(x) && words.slice(a, b).some((y) => list[y.cue].id === x)) ?? '';
    if (source.id && !id) {
      for (let k = 2; ; k++) if (!used.has(`${source.id}-${k}`)) { id = `${source.id}-${k}`; break; }
      used.add(id);
    }
    taken.add(id);
    const text = w.map((x, k) => (k === 0 ? x.raw : `${sepAfter[a + k - 1]}${x.tag ?? `<${vttTime(x.t)}>`}${x.raw}`)).join('');
    return { id, start: w[0].t, end: w[w.length - 1].end, settings: '', text };
  });
}
