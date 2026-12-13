// Match a pasted script against the lines read from recordings, passage by passage, in script order.
// Pure: no network, no timeline. Shapes follow TakeFinder's read-lines result (`files[].lines[]`).

/** One spoken word, in source ms (may already include small handles). */
export type WordTiming = { text: string; start: number; end: number };
/** `words`, when present and consistent with `text`, lets a take be cut to exactly the matching words. */
export type Phrase = { text: string; start: number; end: number; words?: WordTiming[] };
export type Line = Phrase & { file: string };
export type RecordingLines = { file: string; status?: string; lines: Phrase[] };

export type Change = { kind: 'number' | 'negation' | 'name'; expected: string[]; heard: string[] };
/** How a take's words differ from the script. Words are normalised (lower case, numbers as digits, contractions split). */
export type Wording = {
  /** 'word': cut to the matching words using word times. 'line': whole transcript lines (no or unreliable word times). */
  precision: 'word' | 'line';
  /** Script words the take leaves out. */
  omitted: string[];
  /** Script words heard as a different word: `near` is a one-letter difference that is not a known spelling variant. */
  substituted: { expected: string; heard: string; near: boolean }[];
  /** Extra words inside the matching stretch (a repeat, a restart, an added word). */
  extra: string[];
  /** Words in the take outside the script stretch that could not be cut away (only with 'line' precision). */
  outside: string[];
  /** True when `extra` is non-empty: the take stumbles mid-way. */
  stumble: boolean;
};
/** One take of a passage. A take may join up to a few adjacent lines of one recording; `parts` are those lines,
 *  or, with word times, the exact words of those lines that match the script. */
export type Candidate = Line & { score: number; parts: Line[]; changes: Change[]; wording?: Wording };
export type PassageStatus = 'matched' | 'uncertain' | 'missing';
export type Passage = {
  index: number;
  paragraph: number;
  text: string;
  status: PassageStatus;
  /** 0–1: the top candidate's score (0 when missing). */
  confidence: number;
  /** Why it isn't 'matched': 'changed' (number/negation/name differs, or a script word was heard as another word),
   *  'wording' (omitted, extra or uncut outside words), or 'missing'. */
  reason: 'ok' | 'changed' | 'wording' | 'missing';
  /** Only set when status is 'matched'; uncertain passages need the user to audition `candidates`. */
  pick: Candidate | null;
  /** Best first, overlapping takes removed. May be non-empty for 'missing' (weak, for auditioning). */
  candidates: Candidate[];
};
export type ScriptMatch = { passages: Passage[]; truncated: boolean };
export type MatchOptions = { candidates?: number; maxPassages?: number; maxGapMs?: number };

const MATCHED = 0.85;
const UNCERTAIN = 0.5;
const SHOWN_FLOOR = 0.3;
const RETRIEVE_TOKENS = 24;
const RETRIEVE_LINES = 40;
const MAX_TOKENS = 120;
const MAX_SPAN_LINES = 6;
const MAX_SPAN_MS = 90_000;
/** Word times may sit this far outside their line (handles) and still count as reliable. */
const WORD_SLACK_MS = 1500;

const words = new Intl.Segmenter('und', { granularity: 'word' });
const sentences = new Intl.Segmenter('und', { granularity: 'sentence' });

const NUMBER_WORDS: Record<string, string> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  eleven: '11', twelve: '12', thirteen: '13', fourteen: '14', fifteen: '15', sixteen: '16', seventeen: '17', eighteen: '18',
  nineteen: '19', twenty: '20', thirty: '30', forty: '40', fifty: '50', sixty: '60', seventy: '70', eighty: '80', ninety: '90',
  hundred: '100', thousand: '1000', million: '1000000', billion: '1000000000',
  first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th', sixth: '6th', seventh: '7th', eighth: '8th', ninth: '9th', tenth: '10th',
  half: '½', percent: '%',
};
const NEGATIONS = new Set(['not', 'no', 'never', 'nothing', 'none', 'nobody', 'neither', 'nor', 'without', 'nowhere']);
const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'erm', 'er', 'ah', 'hmm', 'mm', 'mhm']);
const CONTRACTIONS: Record<string, string[]> = { "can't": ['can', 'not'], cannot: ['can', 'not'], "won't": ['will', 'not'], "shan't": ['shall', 'not'], "ain't": ['is', 'not'] };

// 's and 'd are ambiguous (is/has/us, would/had); they stay a token of their own that matches any of their readings.
const CLITICS: Record<string, string> = { re: 'are', m: 'am', ve: 'have', ll: 'will', s: "'s", d: "'d" };
const CLITIC_READINGS: Record<string, string[]> = { "'s": ['is', 'has', 'us'], "'d": ['would', 'had'] };
// Locale spelling variants that mean the same word.
const SPELLINGS: Record<string, string> = {
  grey: 'gray', programme: 'program', aluminium: 'aluminum', tyre: 'tire', tyres: 'tires', cheque: 'check', mum: 'mom',
  ok: 'okay', judgement: 'judgment', ageing: 'aging', plough: 'plow', draught: 'draft', jewellery: 'jewelry', kerb: 'curb',
};
type WordInfo = { canonical: string; plain: boolean };
const infoCache = new Map<string, WordInfo>();
/** Cached per word: its spelling-normalised form, and whether it is a plain word (not a number or negation). */
function info(w: string): WordInfo {
  let i = infoCache.get(w);
  if (!i) {
    if (infoCache.size > 50_000) infoCache.clear();
    infoCache.set(w, i = { canonical: spelling(w), plain: !isNumber(w) && !NEGATIONS.has(w) });
  }
  return i;
}
function spelling(w: string) {
  if (Object.hasOwn(SPELLINGS, w)) return SPELLINGS[w]!;
  return w.replace(/our/g, 'or').replace(/is(?=e|ing|ation)/g, 'iz').replace(/yse/g, 'yze').replace(/(?<=[^aeiou])re(?=s?$)/, 'er')
    .replace(/(el|al)l(?=ed|ing|er)/g, '$1').replace(/ogue$/, 'og').replace(/ence$/, 'ense');
}
/** Same word: identical, a contraction reading, or a locale spelling variant (colour/color, analyse/analyze). */
function same(a: string, b: string) {
  if (a === b) return true;
  if (a[0] === "'" || b[0] === "'") return !!(CLITIC_READINGS[a]?.includes(b) || CLITIC_READINGS[b]?.includes(a));
  if (Math.abs(a.length - b.length) > 3) return false;
  const x = info(a), y = info(b);
  return x.plain && y.plain && x.canonical === y.canonical;
}

type Token = { t: string; name: boolean };

function tokens(text: string): Token[] {
  const out: Token[] = [];
  for (const sentence of sentences.segment(text.normalize('NFKC'))) {
    let first = true;
    for (const w of words.segment(sentence.segment)) {
      if (!w.isWordLike) continue;
      const raw = w.segment.replace(/[’ʼ]/g, "'");
      const name = !first && /^\p{Lu}/u.test(raw) && raw !== 'I' && !/^I'/.test(raw);
      first = false;
      let t = raw.toLowerCase();
      if (/^\p{N}[\p{N},.]*$/u.test(t)) t = t.replace(/(?<=\p{N}),(?=\p{N}{3})/gu, '').replace(/\.$/, '');
      const clitic = /^(.+)'(re|m|ve|ll|s|d)$/u.exec(t);
      const split = (Object.hasOwn(CONTRACTIONS, t) ? CONTRACTIONS[t] : undefined)
        ?? (t.endsWith("n't") && t.length > 3 ? [t.slice(0, -3), 'not'] : clitic ? [clitic[1]!, CLITICS[clitic[2]!]!] : [t]);
      split.forEach((s, i) => out.push({ t: Object.hasOwn(NUMBER_WORDS, s) ? NUMBER_WORDS[s]! : s, name: name && i === 0 }));
    }
  }
  return out;
}

const isNumber = (t: string) => /\p{N}/u.test(t) || t === '%' || t === '½';
const kindOf = (tok: Token): Change['kind'] | null => isNumber(tok.t) ? 'number' : NEGATIONS.has(tok.t) ? 'negation' : tok.name ? 'name' : null;

function near(a: string, b: string) {
  if (a === b) return 1;
  const short = Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1;
  if (short && a[0] !== "'" && b[0] !== "'" && Math.abs(a.length - b.length) > 3) return 0;
  if (same(a, b)) return 1;
  if (short || !info(a).plain || !info(b).plain) return 0;
  // One edit apart (substitution, insertion or deletion).
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return 0;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1 ? 0.7 : 0;
}

/** Weighted longest common subsequence of two token lists. */
function common(a: string[], b: string[]) {
  let prev = new Float64Array(b.length + 1), cur = new Float64Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const m = near(a[i - 1]!, b[j - 1]!);
      cur[j] = Math.max(prev[j]!, cur[j - 1]!, m ? prev[j - 1]! + m : 0);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length]!;
}

type Op = { kind: 'same' | 'near' | 'sub' | 'del' | 'ins'; s: number; h: number };
/** Fit the whole script into the best stretch of `heard` (heard words before and after it are free).
 *  Returns the stretch [from, to) and the word-by-word alignment inside it. Ties go to the later stretch. */
function align(script: string[], heard: string[]) {
  const n = script.length, m = heard.length, w = m + 1;
  const d = new Float64Array((n + 1) * w);
  const pair = (i: number, j: number) => { const x = near(script[i]!, heard[j]!); return x === 1 ? 2 : x > 0 ? 1 : -1; };
  for (let i = 1; i <= n; i++) {
    d[i * w] = -i;
    for (let j = 1; j <= m; j++) {
      d[i * w + j] = Math.max(d[(i - 1) * w + j - 1]! + pair(i - 1, j - 1), d[(i - 1) * w + j]! - 1, d[i * w + j - 1]! - 1);
    }
  }
  let to = 0;
  for (let j = 1; j <= m; j++) if (d[n * w + j]! >= d[n * w + to]!) to = j;
  const ops: Op[] = [];
  let i = n, j = to;
  while (i > 0) {
    const here = d[i * w + j]!;
    if (j > 0 && here === d[(i - 1) * w + j - 1]! + pair(i - 1, j - 1)) {
      const p = pair(i - 1, j - 1);
      ops.push({ kind: p === 2 ? 'same' : p === 1 ? 'near' : 'sub', s: i - 1, h: j - 1 }); i--; j--;
    } else if (here === d[(i - 1) * w + j]! - 1) { ops.push({ kind: 'del', s: i - 1, h: -1 }); i--; }
    else { ops.push({ kind: 'ins', s: -1, h: j - 1 }); j--; }
  }
  return { from: j, to, ops: ops.reverse() };
}

function changes(expected: Token[], heard: Token[]): Change[] {
  const out: Change[] = [];
  const heardSet = new Set(heard.map(h => h.t)), expectedSet = new Set(expected.map(e => e.t));
  for (const kind of ['number', 'negation', 'name'] as const) {
    const count = (list: Token[]) => {
      const m = new Map<string, number>();
      for (const tok of list) if (kindOf(tok) === kind) m.set(tok.t, (m.get(tok.t) ?? 0) + 1);
      return m;
    };
    const e = count(expected), h = count(heard);
    // A transcript may capitalise a common word; a name only counts as heard if the script lacks the word entirely.
    const missing = [...e].flatMap(([t, n]) => n > (h.get(t) ?? (kind === 'name' && heardSet.has(t) ? n : 0)) ? [t] : []);
    const extra = [...h].flatMap(([t, n]) => n > (e.get(t) ?? (kind === 'name' && expectedSet.has(t) ? n : 0)) ? [t] : []);
    if (missing.length || extra.length) out.push({ kind, expected: missing, heard: extra });
  }
  return out;
}

/** `wordOf[k]` is the index in `line.words` of token k, or null when the line has no reliable word times. */
type Indexed = { file: string; fileIndex: number; at: number; line: Phrase; tokens: Token[]; words: string[]; wordOf: Int32Array | null };

/** Word times are trusted only if they are ordered, sit within the line, and spell out exactly the line's words. */
function wordMap(line: Phrase, toks: Token[]): Int32Array | null {
  const list = line.words;
  if (!Array.isArray(list) || !list.length || !toks.length) return null;
  const map: number[] = [], spelled: string[] = [];
  let prev = -Infinity;
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    if (!w || typeof w.text !== 'string' || !Number.isFinite(w.start) || !Number.isFinite(w.end) || w.end < w.start || w.start < prev) return null;
    if (w.start < line.start - WORD_SLACK_MS || w.end > line.end + WORD_SLACK_MS) return null;
    prev = w.start;
    for (const t of tokens(w.text)) if (!FILLERS.has(t.t)) { map.push(i); spelled.push(t.t); }
  }
  if (spelled.length !== toks.length || spelled.some((t, k) => t !== toks[k]!.t)) return null;
  return Int32Array.from(map);
}

function score(script: string[], heard: string[]) {
  if (!script.length || !heard.length) return 0;
  const w = common(script, heard);
  const recall = w / script.length, precision = w / heard.length;
  // Recall-weighted F (β=2): a missing script word costs more than an extra spoken one.
  return recall && precision ? 5 * precision * recall / (4 * precision + recall) : 0;
}

function splitScript(script: string) {
  const out: { text: string; paragraph: number }[] = [];
  script.normalize('NFC').replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/).forEach((para, p) => {
    for (const row of para.split('\n')) {
      for (const s of sentences.segment(row)) {
        const text = s.segment.trim();
        if ([...words.segment(text)].some(w => w.isWordLike)) out.push({ text, paragraph: p });
      }
    }
  });
  // Abbreviations like "Dr." end a sentence too early; rejoin them onto the next one.
  for (let i = out.length - 2; i >= 0; i--) {
    const a = out[i]!, b = out[i + 1]!;
    if (a.paragraph === b.paragraph && /^(?:Dr|Mr|Ms|Mrs|Prof|Capt|St|Sr|Jr|Rev)\.$/iu.test(a.text.split(/\s+/).at(-1)!)) {
      out.splice(i, 2, { text: a.text + ' ' + b.text, paragraph: a.paragraph });
    }
  }
  return out;
}

const clean = (c: Candidate) => !c.wording || (!c.wording.omitted.length && !c.wording.substituted.length && !c.wording.extra.length && !c.wording.outside.length);

export function matchScript(script: string, files: RecordingLines[], options: MatchOptions = {}): ScriptMatch {
  const limit = Math.max(1, options.candidates ?? 5);
  const maxPassages = options.maxPassages ?? 400;
  const maxGap = options.maxGapMs ?? 2000;

  const byFile: Indexed[][] = files.map((f, fileIndex) => (f.lines ?? []).map((line, at) => {
    const toks = tokens(line.text).filter(t => !FILLERS.has(t.t));
    return { file: f.file, fileIndex, at, line, tokens: toks, words: toks.map(t => t.t), wordOf: wordMap(line, toks) };
  }));
  const postings = new Map<string, Indexed[]>();
  for (const lines of byFile) for (const l of lines) for (const w of new Set(l.words)) {
    let list = postings.get(w);
    if (!list) postings.set(w, list = []);
    list.push(l);
  }
  const fileOrder = new Map(files.map((f, i) => [f.file, i]));
  const total = byFile.reduce((n, l) => n + l.length, 0) || 1;
  const idf = (w: string) => Math.log(1 + total / (postings.get(w)?.length ?? 0.5));

  const take = (span: Indexed[], wanted: Token[], wantedWords: string[]): Candidate | null => {
    const heard = span.flatMap(s => s.tokens);
    const heardWords = heard.map(h => h.t);
    const timed = span.every(s => s.wordOf);
    const w = common(wantedWords, heardWords);
    // Cutting to words can only raise precision, so a timed take is judged by its recall here.
    const recall = w / wantedWords.length;
    const bound = timed ? 5 * recall / (4 + recall) : score(wantedWords, heardWords);
    if (bound < SHOWN_FLOOR) return null;

    const { from, to, ops } = align(wantedWords, heardWords);
    const of = (kind: Op['kind']) => ops.filter(o => o.kind === kind);
    const wording: Wording = {
      precision: timed ? 'word' : 'line',
      omitted: of('del').map(o => wantedWords[o.s]!),
      substituted: ops.filter(o => o.kind === 'sub' || o.kind === 'near').map(o => ({ expected: wantedWords[o.s]!, heard: heardWords[o.h]!, near: o.kind === 'near' })),
      extra: of('ins').map(o => heardWords[o.h]!),
      outside: timed ? [] : [...heardWords.slice(0, from), ...heardWords.slice(to)],
      stumble: false,
    };
    wording.stumble = wording.extra.length > 0;

    let parts: Line[];
    let core = heard;
    if (timed && to > from) {
      // Cut to the matching words: first and last matching word of each line the stretch touches.
      core = heard.slice(from, to);
      const ranges = new Map<number, [number, number]>();
      let k = 0;
      span.forEach((s, li) => s.wordOf!.forEach(wi => {
        if (k >= from && k < to) { const r = ranges.get(li); ranges.set(li, r ? [r[0], wi] : [wi, wi]); }
        k++;
      }));
      parts = [...ranges].map(([li, [a, b]]) => {
        const line = span[li]!.line, list = line.words!.slice(a, b + 1);
        return { text: list.map(x => x.text.trim()).filter(Boolean).join(' '), start: list[0]!.start, end: list.at(-1)!.end, words: list, file: span[li]!.file };
      });
    } else {
      parts = span.map(s => ({ ...s.line, file: s.file }));
    }
    const found = changes(wanted, core);
    const issues = [wording.omitted, wording.substituted, wording.extra, wording.outside].filter(x => x.length).length;
    const s = score(wantedWords, core.map(h => h.t)) * 0.8 ** found.length * 0.95 ** issues;
    const candidate: Candidate = { text: parts.map(p => p.text.trim()).join(' '), start: parts[0]!.start, end: parts.at(-1)!.end, file: span[0]!.file, score: Math.round(s * 1000) / 1000, parts, changes: found, wording };
    if (timed) candidate.words = parts.flatMap(p => p.words ?? []);
    return candidate;
  };

  const candidatesFor = (text: string): Candidate[] => {
    const wanted = tokens(text);
    if (wanted.length > MAX_TOKENS) return [];
    const wantedWords = wanted.map(t => t.t);
    if (!wanted.length) return [];
    const rare = [...new Set(wantedWords)].sort((a, b) => idf(b) - idf(a)).slice(0, RETRIEVE_TOKENS);
    const hits = new Map<Indexed, number>();
    // Rarest words first; words in over half the lines only add to lines already found.
    for (const w of rare) {
      const list = postings.get(w) ?? [];
      const frequent = total > 200 && list.length > total / 2 && hits.size > 0;
      for (const l of list) if (!frequent || hits.has(l)) hits.set(l, (hits.get(l) ?? 0) + idf(w));
    }
    const top = [...hits].sort((a, b) => b[1] - a[1]).slice(0, RETRIEVE_LINES).map(([l]) => l);
    const avg = Math.max(1, top.reduce((n, l) => n + l.words.length, 0) / Math.max(1, top.length));
    const span = Math.min(MAX_SPAN_LINES, Math.max(1, Math.ceil(wanted.length / avg) + 1));
    const seen = new Set<string>(), out: Candidate[] = [];
    for (const hit of top) {
      const lines = byFile[hit.fileIndex]!;
      // Only a line that is mostly script words can be the middle of a longer take.
      const own = hit.words.length ? common(wantedWords, hit.words) / hit.words.length : 0;
      // With word times a take may also start or end mid-line, so long lines can still be joined.
      if ((own < 0.6 && !hit.wordOf) || span === 1) {
        const key = hit.fileIndex + ':' + hit.at + ':' + hit.at;
        if (!seen.has(key)) { seen.add(key); const c = take([hit], wanted, wantedWords); if (c) out.push(c); }
        continue;
      }
      for (let from = Math.max(0, hit.at - span + 1); from <= hit.at; from++) {
        for (let to = hit.at; to < Math.min(lines.length, from + span); to++) {
          const key = hit.fileIndex + ':' + from + ':' + to;
          if (seen.has(key)) continue;
          seen.add(key);
          const window = lines.slice(from, to + 1);
          if (window.some((l, i) => i && l.line.start - window[i - 1]!.line.end > maxGap)) continue;
          if (window.at(-1)!.line.end - window[0]!.line.start > MAX_SPAN_MS) continue;
          const c = take(window, wanted, wantedWords);
          if (c) out.push(c);
        }
      }
    }
    // Ties: fewer lines, then the latest take (later recording, later in it).
    out.sort((a, b) => b.score - a.score || a.parts.length - b.parts.length || fileOrder.get(b.file)! - fileOrder.get(a.file)! || b.start - a.start);
    // Keep the best window per stretch of a recording; overlapping windows are the same take.
    const kept: Candidate[] = [];
    for (const c of out) {
      if (c.score < SHOWN_FLOOR || kept.length >= limit * 3) break;
      if (!kept.some(k => k.file === c.file && Math.min(k.end, c.end) > Math.max(k.start, c.start))) kept.push(c);
    }
    return kept;
  };

  let parts = splitScript(script);
  const truncated = parts.length > maxPassages;
  parts = parts.slice(0, maxPassages);
  let found = parts.map(p => candidatesFor(p.text));

  // A recording line can hold several script sentences; join neighbours when one take covers them clearly better.
  for (let i = 0; i < parts.length - 1; i++) {
    const a = found[i]![0], b = found[i + 1]![0];
    if (parts[i]!.paragraph !== parts[i + 1]!.paragraph) continue;
    if (a && b && a.score >= MATCHED && b.score >= MATCHED) continue;
    const shared = found[i]!.some(x => found[i + 1]!.some(y => x.file === y.file && Math.min(x.end, y.end) > Math.max(x.start, y.start)));
    if (!shared) continue;
    const text = parts[i]!.text + ' ' + parts[i + 1]!.text;
    const joined = candidatesFor(text);
    if (joined[0] && joined[0].score >= MATCHED && joined[0].score > Math.max(a?.score ?? 0, b?.score ?? 0) + 0.05) {
      parts.splice(i, 2, { text, paragraph: parts[i]!.paragraph });
      found.splice(i, 2, joined);
      i--;
    }
  }

  // Rank near-equal takes: continue from the previous pick in the same recording, else the latest take.
  let previous: Candidate | null = null;
  const passages = parts.map((p, index): Passage => {
    const list = found[index]!;
    const issues = (c: Candidate) => c.changes.length + (clean(c) ? 0 : 1);
    const continues = (c: Candidate) => previous && c.file === previous.file && c.start >= previous.end - 50 && c.start - previous.end < 120_000;
    const order = (c: Candidate) => fileOrder.get(c.file)! * 1e12 + c.start;
    const candidates = list.slice().sort((a, b) => {
      const close = Math.abs(a.score - b.score) <= 0.02 && issues(a) === issues(b);
      if (!close) return b.score - a.score;
      return Number(!!continues(b)) - Number(!!continues(a)) || order(b) - order(a);
    }).slice(0, limit);
    const top = candidates[0] ?? null;
    // Only a take that says exactly the script (spelling variants and contractions aside) is picked automatically.
    const status: PassageStatus = !top || top.score < UNCERTAIN ? 'missing' : top.score >= MATCHED && !top.changes.length && clean(top) ? 'matched' : 'uncertain';
    const reason = status === 'missing' ? 'missing' : status === 'matched' ? 'ok' : top!.changes.length || top!.wording?.substituted.length ? 'changed' : 'wording';
    const pick = status === 'matched' ? top : null;
    if (pick) previous = pick;
    return { index, paragraph: p.paragraph, text: p.text, status, confidence: top ? top.score : 0, reason, pick, candidates };
  });
  return { passages, truncated };
}
