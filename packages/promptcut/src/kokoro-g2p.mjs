// @ts-check
/**
 * English text to the phonemes Kokoro speaks (src/local-tts.mjs): words looked up in Kokoro's own dictionaries (misaki's,
 * American or British, Apache-2.0), with misaki's rules for what they don't list: plurals, -ed, -ing, -ly, -er,
 * possessives, compounds (Promptcut, livestream), CamelCase (SpaceX), letters (NASA is listed; FBI is spelled), and
 * numbers, money, percents, ordinals and years written out first. What none of that reaches is guessed from its spelling.
 * No espeak: nothing GPL.
 *
 * Each word is kept apart (`words`), so the time Kokoro gives each of its sounds times the word as it was written.
 */

/** @typedef {Record<string, string | Record<string, string>>} Dictionary */
/** @typedef {{ gold: Dictionary, silver: Dictionary }} Dictionaries */
/** A word as said and its phonemes; a mark (`,` `.` `!`…) is a word of its own, `mark` set. `piece`: the word of the
    text as written it is part of (text split at spaces): 2015 is said as two words, and shown as one. */
/** @typedef {{ text: string, ph: string, mark?: boolean, piece: number }} Spoken */

/** The text as written, split where it has spaces: what a caption shows, word by word. @param {string} text */
export const pieces = (text) => text.replace(/[‘’]/g, "'").trim().split(/\s+/).filter(Boolean);

const LETTERS = /** @type {Record<string, string>} */ ({
  a: 'ˈA', b: 'bˈi', c: 'sˈi', d: 'dˈi', e: 'ˈi', f: 'ˈɛf', g: 'ʤˈi', h: 'ˈAʧ', i: 'ˈI', j: 'ʤˈA', k: 'kˈA', l: 'ˈɛl', m: 'ˈɛm',
  n: 'ˈɛn', o: 'ˈO', p: 'pˈi', q: 'kjˈu', r: 'ˈɑɹ', s: 'ˈɛs', t: 'tˈi', u: 'jˈu', v: 'vˈi', w: 'dˈʌbəlju', x: 'ˈɛks', y: 'wˈI', z: 'zˈi',
});
const spell = (/** @type {string} */ w) => [...w.toLowerCase()].map((c) => LETTERS[c] ?? '').filter(Boolean).join(' ');

const VOICELESS = /[ptkfθ]$/;
const SIBILANT = /(s|z|ʃ|ʒ|ʧ|ʤ)$/;
const plain = (/** @type {string} */ p) => p.replace(/[ˈˌ]/g, '');
const withS = (/** @type {string} */ p) => (SIBILANT.test(plain(p)) ? `${p}ɪz` : VOICELESS.test(plain(p)) ? `${p}s` : `${p}z`);
const withEd = (/** @type {string} */ p) => (/[td]$/.test(plain(p)) ? `${p}ɪd` : /[pkfθʃʧs]$/.test(plain(p)) ? `${p}t` : `${p}d`);

/* a rough guess from spelling, last: the longest spelling that fits first */
const RULES = /** @type {[string, string][]} */ ([
  ['tion', 'ʃən'], ['sion', 'ʒən'], ['eigh', 'A'], ['ough', 'ʌf'], ['igh', 'I'], ['tch', 'ʧ'], ['dge', 'ʤ'],
  ['sh', 'ʃ'], ['ch', 'ʧ'], ['th', 'θ'], ['ph', 'f'], ['ng', 'ŋ'], ['ck', 'k'], ['qu', 'kw'], ['wh', 'w'], ['wr', 'ɹ'], ['kn', 'n'],
  ['ee', 'i'], ['ea', 'i'], ['oo', 'u'], ['ou', 'W'], ['ow', 'O'], ['ai', 'A'], ['ay', 'A'], ['oi', 'Y'], ['oy', 'Y'], ['au', 'ɔ'], ['aw', 'ɔ'],
  ['ie', 'i'], ['ey', 'i'], ['ar', 'ɑɹ'], ['or', 'ɔɹ'], ['er', 'ɚ'], ['ir', 'ɜɹ'], ['ur', 'ɜɹ'],
  ['a', 'æ'], ['e', 'ɛ'], ['i', 'ɪ'], ['o', 'ɑ'], ['u', 'ʌ'], ['y', 'i'],
  ['b', 'b'], ['c', 'k'], ['d', 'd'], ['f', 'f'], ['g', 'ɡ'], ['h', 'h'], ['j', 'ʤ'], ['k', 'k'], ['l', 'l'], ['m', 'm'], ['n', 'n'],
  ['p', 'p'], ['q', 'k'], ['r', 'ɹ'], ['s', 's'], ['t', 't'], ['v', 'v'], ['w', 'w'], ['x', 'ks'], ['z', 'z'],
]);
function guess(/** @type {string} */ w) {
  let s = w.toLowerCase().replace(/[^a-z]/g, '');
  /* a silent e at the end (make, rope) */
  if (s.length > 3 && s.endsWith('e') && !/[aeiou]e$/.test(s)) s = s.slice(0, -1);
  let out = '';
  for (let i = 0; i < s.length;) {
    const [g, p] = RULES.find(([g]) => s.startsWith(g, i)) ?? [s[i], ''];
    if (g === 'c' && /[eiy]/.test(s[i + 1] ?? '')) out += 's';
    else if (g === 'g' && /[eiy]/.test(s[i + 1] ?? '') && i > 0) out += 'ʤ';
    else out += p;
    i += g.length;
  }
  return out.replace(/([æɛɪɑʌiuAIOWYɔɚɜ])/, 'ˈ$1');
}

/* ── numbers ─────────────────────────────────────────────────────────────── */
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
  'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
/** @param {number} n @returns {string} */
function words(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${words(n % 100)}` : ''}`;
  for (const [size, name] of /** @type {[number, string][]} */ ([[1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']])) {
    if (n >= size) return `${words(Math.floor(n / size))} ${name}${n % size ? ` ${words(n % size)}` : ''}`;
  }
  return String(n);
}
const year = (/** @type {number} */ n) => (n % 100 === 0 ? `${words(n / 100)} hundred`
  : n >= 2000 && n < 2010 ? words(n)
    : `${words(Math.floor(n / 100))} ${n % 100 < 10 ? `oh ${ONES[n % 100]}` : words(n % 100)}`);
const ORD = /** @type {Record<string, string>} */ ({ one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' });
const ordinal = (/** @type {number} */ n) => words(n).replace(/(\w+)$/, (w) => ORD[w] ?? (w.endsWith('y') ? `${w.slice(0, -1)}ieth` : `${w}th`));
const digits = (/** @type {string} */ d) => [...d].map((c) => ONES[Number(c)]).join(' ');

/** Numbers, money, percents, ordinals, years and signs written out as they are said. @param {string} text */
export function normalize(text) {
  return text
    .replace(/[‘’]/g, "'").replace(/\s+/g, ' ')
    .replace(/\$(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d\d))?\b/g, (_, d, c) => {
      const n = Number(d.replace(/,/g, ''));
      return `${words(n)} dollar${n === 1 ? '' : 's'}${c && Number(c) ? ` ${words(Number(c))} cent${Number(c) === 1 ? '' : 's'}` : ''}`;
    })
    /* a number written in thousands (1,250) is a count, never a year */
    .replace(/\b\d{1,3}(?:,\d{3})+\b/g, (d) => words(Number(d.replace(/,/g, ''))))
    .replace(/(\d+(?:\.\d+)?)%/g, '$1 percent')
    .replace(/(\d)x\b/gi, '$1 times')
    .replace(/\b(\d+)(st|nd|rd|th)\b/gi, (_, d) => ordinal(Number(d)))
    .replace(/\b(\d+)\.(\d+)/g, (_, a, b) => `${words(Number(a))} point ${digits(b)}`)
    .replace(/\b(1[1-9]\d\d|20\d\d)s\b/g, (_, d) => year(Number(d)).replace(/(\w+)$/, (w) => (w.endsWith('y') ? `${w.slice(0, -1)}ies` : `${w}s`)))
    .replace(/\b(1[1-9]\d\d|20\d\d)\b/g, (_, d) => year(Number(d)))
    .replace(/\b\d+\b/g, (d) => (d.length > 15 ? digits(d) : words(Number(d))))
    .replace(/&/g, ' and ').replace(/\+/g, ' plus ').replace(/@/g, ' at ').replace(/\s+/g, ' ')
    .trim();
}

const MARK = /^[;:,.!?—…"()]+$/;

/**
 * The phonemes of `text`, word by word, by `dict` (American or British).
 * @param {string} text @param {Dictionaries} dict @returns {Spoken[]}
 */
export function spoken(text, dict) {
  /** @param {string} w */
  const entry = (w) => {
    const v = dict.gold[w] ?? dict.silver[w];
    return v == null ? null : typeof v === 'string' ? v : v.DEFAULT ?? Object.values(v)[0] ?? null;
  };
  /** @param {string} w */
  const listed = (w) => entry(w) ?? entry(w.toLowerCase()) ?? entry(w[0].toUpperCase() + w.slice(1).toLowerCase());
  /** @param {string} w @param {number} depth @returns {string | null} */
  const known = (w, depth = 0) => {
    const hit = listed(w);
    if (hit) return hit;
    if (/'s$/i.test(w)) { const p = known(w.slice(0, -2), depth); if (p) return withS(p); }
    if (/s'$/i.test(w)) { const p = known(w.slice(0, -1), depth); if (p) return p; }
    if (/[^s]s$/i.test(w) && w.length > 3) {
      const p = known(w.slice(0, -1), depth);
      if (p) return withS(p);
      if (/ies$/i.test(w)) { const q = known(`${w.slice(0, -3)}y`, depth); if (q) return withS(q); }
      if (/es$/i.test(w)) { const q = known(w.slice(0, -2), depth); if (q) return `${q}ɪz`; }
    }
    if (/ed$/i.test(w) && w.length > 4) {
      for (const stem of [w.slice(0, -2), w.slice(0, -1), w.at(-3) === w.at(-4) ? w.slice(0, -3) : null]) {
        if (!stem || stem.length < 2) continue;
        const p = known(stem, depth);
        if (p) return withEd(p);
      }
      if (/ied$/i.test(w)) { const p = known(`${w.slice(0, -3)}y`, depth); if (p) return withEd(p); }
    }
    if (/ing$/i.test(w) && w.length > 5) {
      const base = w.slice(0, -3);
      for (const stem of [base, `${base}e`, base.at(-1) === base.at(-2) ? base.slice(0, -1) : null]) {
        if (!stem) continue;
        const p = known(stem, depth);
        if (p) return `${p}ɪŋ`;
      }
    }
    if (/ly$/i.test(w) && w.length > 4) { const p = known(w.slice(0, -2), depth); if (p) return `${p}li`; }
    if (/er$/i.test(w) && w.length > 4) { const p = known(w.slice(0, -2), depth) ?? known(w.slice(0, -1), depth); if (p) return `${p}ɚ`; }
    /* two or three listed words run together (Promptcut, livestream), the first as long as it can be */
    if (depth < 2 && w.length >= 5) {
      for (let i = w.length - 2; i >= 2; i--) {
        const a = listed(w.slice(0, i));
        if (!a) continue;
        const b = known(w.slice(i), depth + 1);
        if (b) return `${a}${b.replace(/ˈ/g, 'ˌ')}`;
      }
    }
    return null;
  };
  /* each word as written said apart (its numbers written out), so what is said of it is known */
  const said = pieces(text).flatMap((piece, at) => (normalize(piece).match(/[A-Za-z][A-Za-z']*(?:-[A-Za-z']+)*|[;:,.!?—…"()“”]+/g) ?? []).map((t) => ({ t, at })));
  const tokens = said.map((s) => s.t);
  return said.map(({ t, at: piece }, i) => {
    if (MARK.test(t.replace(/[“”]/g, '"'))) return { text: t, ph: t.replace(/[“”]/g, '"'), mark: true, piece };
    const next = tokens[i + 1] ?? '';
    const lower = t.toLowerCase();
    let ph;
    if (lower === 'the') ph = /^[aeiou]/i.test(next) ? 'ði' : 'ðə';
    else if (t === 'a') ph = 'ɐ';
    /* letters said one by one (FBI), and their plural (APIs) */
    else if (/^[A-Z]{2,5}s?$/.test(t) && !entry(t)) ph = t.endsWith('s') ? `${spell(t.slice(0, -1))}z` : spell(t);
    else if (t.includes('-')) ph = t.split('-').filter(Boolean).map((part) => known(part) ?? guess(part)).join(' ');
    else {
      ph = listed(t);
      /* CamelCase (SpaceX, YouTube): its parts, before any other guess */
      const parts = ph ? null : t.match(/[A-Z]?[a-z']+|[A-Z]+(?![a-z])/g);
      if (parts && parts.length > 1) ph = parts.map((x) => known(x) ?? (x.length <= 2 ? spell(x) : guess(x))).join('');
      ph ??= known(t) ?? (t.length <= 2 ? spell(t) : guess(t));
    }
    return { text: t, ph, piece };
  });
}
