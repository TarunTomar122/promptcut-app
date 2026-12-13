import { searchText, type Dialogue, type DialogueLine, type DialogueWord, type Passage } from './dialogue-cut.ts';

export type TightenOptions = { pace: 'natural' | 'tight'; fillers: boolean };
export type Tightening = { range: Passage; anchor: string; reason: string; kind: 'pause' | 'filler'; context: string };

/* How much of a pause to keep and the least worth offering, in seconds. */
const PACE = {
  natural: { quiet: .6, keep: .35, least: .4 },
  tight: { quiet: .35, keep: .2, least: .25 },
} as const;
/* Only propose isolated vocal hesitations when explicitly requested. */
const FILLER = /^(?:u+h*m+|u+h+|e+r+m+|h+m+|m{2,})$/;
const AROUND = 4;

type Word = { word: DialogueWord; line: DialogueLine };

/**
 * Conservative, reviewable cuts: long pauses inside one clip that the recording measured as quiet
 * (cutAfter on the word before, cutBefore on the word after), and with `fillers` an um or uh with
 * measured quiet on both sides. Never across a clip edge, over another voice or word, or over audio
 * that could not be heard. Ranges are timeline ms, sorted and never overlapping.
 */
export function tighten(data: Dialogue, totalMs: number, opts: TightenOptions): Tightening[] {
  const pace = PACE[opts.pace] ?? PACE.natural;
  const ok = (w: DialogueWord) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end >= w.start;
  /* every word on the timeline, any clip or speaker, sorted by start, for overlap checks */
  const all = data.lines.flatMap(line => line.words.filter(ok).map(word => ({ word, line })))
    .sort((a, b) => a.word.start - b.word.start);
  const starts = all.map(p => p.word.start);
  const longest = all.reduce((most, p) => Math.max(most, p.word.end - p.word.start), 0);
  // The neighbours' recognised edges may run into measured quiet; the quiet is trusted over them.
  const heardOver = (from: number, to: number, except: DialogueWord[]) => {
    for (let i = lowerBound(starts, to) - 1; i >= 0 && starts[i]! > from - longest - 1e-9; i--) {
      const w = all[i]!.word;
      if (!except.includes(w) && w.end > from + 1e-3 && w.start < to - 1e-3) return true;
    }
    return false;
  };
  /* stretches without dialogue for a reason other than a pause: unheard audio, no dialogue clip */
  const blocked = data.gaps.filter(g => g.reason !== 'pause' && g.end > g.start).sort((a, b) => a.start - b.start);
  const blockedEnds = prefixMax(blocked.map(g => g.end));
  const blockedStarts = blocked.map(g => g.start);
  const isBlocked = (from: number, to: number) => {
    const i = lowerBound(blockedStarts, to) - 1;
    return i >= 0 && blockedEnds[i]! > from;
  };

  /* each clip's own words in order: neighbours are only ever taken from the same clip */
  const byClip = new Map<string, Word[]>();
  for (const p of all) {
    const list = byClip.get(p.line.clipId);
    if (list) list.push(p); else byClip.set(p.line.clipId, [p]);
  }

  const found: Tightening[] = [];
  const fits = (from: number, to: number, line: DialogueLine) =>
    from >= 0 && to * 1000 <= totalMs && to > from &&
    (line.clipStart == null || from >= line.clipStart - 1e-6) && (line.clipEnd == null || to <= line.clipEnd + 1e-6);
  const ms = (from: number, to: number, text: string, count: number): Passage =>
    ({ startMs: Math.round(from * 1000), endMs: Math.round(to * 1000), text, count, partial: false, overlap: false });

  for (const words of byClip.values()) {
    const said = (lo: number, hi: number) => words.slice(Math.max(0, lo), Math.max(0, hi)).map(p => p.word.text).join(' ');
    const used = new Set<number>(); // word gaps already inside a filler cut (gap i: between word i and i+1)

    if (opts.fillers) {
      for (let i = 1; i < words.length - 1; i++) {
        const prev = words[i - 1]!, um = words[i]!, next = words[i + 1]!;
        if (!FILLER.test(searchText(um.word.text)) || um.word.partial || prev.word.partial || next.word.partial || um.word.end <= um.word.start) continue;
        if (used.has(i - 1)) continue;
        const from = prev.word.cutAfter, to = next.word.cutBefore;
        // Quiet measured on both sides is what makes it standalone; without it the um runs into speech.
        if (from == null || to == null || um.word.cutBefore == null || um.word.cutAfter == null) continue;
        if (!(from >= prev.word.start && to <= next.word.end && from <= um.word.start && to >= um.word.end)) continue;
        if (prev.word.end > um.word.start || um.word.end > next.word.start) continue;
        if (!fits(from, to, um.line) || heardOver(from, to, [prev.word, um.word, next.word]) || isBlocked(from, to)) continue;
        const range = ms(from, to, um.word.text, 1);
        if (range.endMs <= range.startMs) continue;
        used.add(i - 1).add(i);
        found.push({ range, anchor: um.word.id, kind: 'filler',
          reason: `"${um.word.text.replace(/[^\p{L}]+/gu, '')}" on its own, quiet on both sides`,
          context: `${said(i - AROUND, i)} [${um.word.text}] ${said(i + 1, i + 1 + AROUND)}`.trim() });
      }
    }

    for (let i = 0; i < words.length - 1; i++) {
      if (used.has(i)) continue;
      const left = words[i]!, right = words[i + 1]!;
      if (left.line.clipId !== right.line.clipId || left.word.partial || right.word.partial) continue;
      const a = left.word.cutAfter, b = right.word.cutBefore;
      if (a == null || b == null || !(b > a) || left.word.end > right.word.start) continue;
      if (b - a < pace.quiet) continue;
      // Keep a breath: trim only inside the measured quiet, never past it.
      let from = a, to = b;
      const kept = Math.max(0, from - left.word.end) + Math.max(0, right.word.start - to);
      if (kept < pace.keep) { const pad = (pace.keep - kept) / 2; from += pad; to -= pad; }
      if (to - from < pace.least) continue;
      if (!fits(from, to, left.line) || heardOver(from, to, [left.word, right.word]) || isBlocked(from, to)) continue;
      const range = ms(from, to, '', 0);
      const gap = right.word.start - left.word.end;
      found.push({ range, anchor: left.word.id, kind: 'pause',
        reason: `${secs(gap)} pause, ${secs((range.endMs - range.startMs) / 1000)} of quiet to trim`,
        context: `${said(i + 1 - AROUND, i + 1)} ⟨${secs(gap)}⟩ ${said(i + 1, i + 1 + AROUND)}`.trim() });
    }
  }

  /* never two suggestions on the same moment: keep the earlier, then the longer */
  found.sort((x, y) => x.range.startMs - y.range.startMs || y.range.endMs - x.range.endMs);
  const out: Tightening[] = [];
  for (const t of found) {
    const last = out.at(-1);
    if (last && t.range.startMs < last.range.endMs) continue;
    out.push(t);
  }
  return out;
}

const secs = (s: number) => `${(Math.round(s * 10) / 10).toFixed(1)} s`;

function lowerBound(sorted: number[], value: number) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid]! < value) lo = mid + 1; else hi = mid; }
  return lo;
}

function prefixMax(values: number[]) {
  let most = -Infinity;
  return values.map(v => (most = Math.max(most, v)));
}
