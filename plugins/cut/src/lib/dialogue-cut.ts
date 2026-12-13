export type DialogueWord = { id: string; start: number; end: number; text: string; partial?: boolean; cutBefore?: number; cutAfter?: number };
export type DialogueLine = {
  clipStart?: number; clipEnd?: number;
  id: string; clipId: string; file: string; start: number; end: number;
  text: string; words: DialogueWord[];
};
export type Dialogue = {
  needsPauses?: boolean;
  outdatedSuggestions?: boolean;
  suggestions?: { first: number; last: number; reason: string }[];
  rev: string; lines: DialogueLine[]; warnings: { code: string; file?: string; message: string }[];
  gaps: { start: number; end: number; reason: string }[];
};
export type Passage = { startMs: number; endMs: number; text: string; count: number; partial: boolean; overlap: boolean };
type Part = { line: DialogueLine; word: DialogueWord };

export function wordIndex(lines: DialogueLine[]) {
  const words: Part[] = [];
  const rows = lines.map(line => {
    const first = words.length;
    for (const word of line.words) words.push({ line, word });
    return { line, first, last: words.length - 1 };
  });
  return { rows, words };
}

/** A contiguous range in the edit. Source times are never used for timeline operations.
 * Allow a short handle for consonants, stopping halfway to unselected speech. */
export function passage(words: Part[], anchor: number, focus: number, durationMs: number): Passage | null {
  const lo = Math.min(anchor, focus), hi = Math.max(anchor, focus);
  const first = words[lo], last = words[hi];
  if (!first || !last) return null;
  const selected = words.slice(lo, hi + 1);
  const start = first.word.start;
  const end = selected.reduce((at, p) => Math.max(at, p.word.end), start);
  const left = words[lo - 1]?.word.end ?? 0;
  const right = words[hi + 1]?.word.start ?? durationMs / 1000;
  // A measured pause may start before the end of an ASR word. Trust it only
  // beside that same clip. Leave short handles on the neighbours we keep so
  // the two pauses around a removed take do not accumulate. Never reach across a splice into a different source.
  const prev = words[lo - 1], next = words[hi + 1];
  const quietStart = prev?.line.clipId === first.line.clipId ? prev.word.cutAfter ?? first.word.cutBefore : undefined;
  const quietEnd = next?.line.clipId === last.line.clipId ? next.word.cutBefore ?? last.word.cutAfter : undefined;
  let startMs = Math.max(0, Math.round(1000 * (quietStart ?? start - Math.min(.08, Math.max(0, (start - left) / 2)))));
  let endMs = Math.min(durationMs, Math.round(1000 * (quietEnd ?? end + Math.min(.1, Math.max(0, (right - end) / 2)))));
  // A very short leftover at a source change flashes the old shot between
  // sentences. Extend to that source edge only when it contains no other word.
  if (first.line.clipStart != null && prev?.line.clipId !== first.line.clipId) {
    const edge = Math.round(1000 * first.line.clipStart);
    if (edge >= 0 && edge <= startMs && startMs - edge <= 220 && left * 1000 <= edge) startMs = edge;
  }
  if (last.line.clipEnd != null && next?.line.clipId !== last.line.clipId) {
    const edge = Math.round(1000 * last.line.clipEnd);
    if (edge <= durationMs && edge >= endMs && edge - endMs <= 220 && right * 1000 >= edge) endMs = edge;
  }
  const overlap = words.some(({ word }, i) =>
    (i < lo || i > hi) && word.end > start + .001 && word.start < end - .001);
  if (endMs <= startMs) return null;
  return { startMs, endMs, text: selected.map(p => p.word.text).join(' '), count: selected.length,
    partial: selected.some(p => !!p.word.partial), overlap };
}

export const searchText = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

/** Search across cue and clip boundaries. Each match remembers which words to highlight. */
export function matches(words: Part[], query: string) {
  const needle = searchText(query);
  if (!needle) return [];
  const tokens: { index: number; value: string }[] = [];
  words.forEach(({ word }, index) => {
    const value = searchText(word.text);
    if (value) tokens.push({ index, value });
  });
  const text = tokens.map(t => t.value).join(' ');
  const result: { first: number; last: number }[] = [];
  let token = 0, offset = 0;
  const locate = (pos: number) => {
    while (token < tokens.length - 1 && offset + tokens[token]!.value.length <= pos) {
      offset += tokens[token++]!.value.length + 1;
    }
    return tokens[token]!.index;
  };
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
    const first = locate(at), last = locate(at + needle.length - 1);
    if (result.at(-1)?.first !== first || result.at(-1)?.last !== last) result.push({ first, last });
  }
  return result;
}


/** Listen to the original with every selected section skipped. The source
 * clock stays intact, including when the preview starts inside a removal. */
export function previewWindow(ranges: readonly Passage[], totalMs: number) {
  const skips = [...ranges].sort((a,b) => a.startMs - b.startMs);
  let from = Math.max(0, skips[0]!.startMs - 2000);
  const to = Math.min(totalMs, skips.at(-1)!.endMs + 2000);
  while (skips.length && skips[0]!.startMs <= from) from = skips.shift()!.endMs;
  return { from, to, skips };
}
