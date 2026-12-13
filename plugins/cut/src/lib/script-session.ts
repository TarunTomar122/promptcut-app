// Find a line's script work, kept in memory for this editor session only (never written to disk or storage).
// Pure helpers plus one bounded module-level store, keyed by project + the exact recordings read (path, size, mtime).
import type { Candidate, Line, Passage } from './script-match';

/** A take, still needs a decision, or deliberately skipped. */
export type Decision = Candidate | null | undefined;
export type FileId = { path: string; size: number; mtimeMs: number };
type TakeRef = { file: string; start: number; end: number; text: string };
/** An explicit decision for one script line. `occurrence` tells repeated lines with the same words apart. */
export type ScriptChoice = { text: string; occurrence: number; take: TakeRef | null };

export const sameLine = (a: Line | null | undefined, b: Line | null | undefined) =>
  !!a && !!b && a.file === b.file && a.start === b.start && a.end === b.end;
export const sameLines = (a: readonly Line[], b: readonly Line[]) => a.length === b.length && a.every((l, i) => sameLine(l, b[i]));

/** Which repeat of its own words each passage is (0 for the first). */
export function occurrences(passages: readonly Pick<Passage, 'text'>[]) {
  const seen = new Map<string, number>();
  return passages.map(p => { const n = seen.get(p.text) ?? 0; seen.set(p.text, n + 1); return n; });
}

/** Record one explicit decision, replacing an earlier one for the same line (and repeat). */
export function remember(list: readonly ScriptChoice[], text: string, occurrence: number, take: Candidate | null): ScriptChoice[] {
  const ref = take && { file: take.file, start: take.start, end: take.end, text: take.text };
  return [...list.filter(c => c.text !== text || c.occurrence !== occurrence), { text, occurrence, take: ref }];
}

const overlap = (a: Line, b: Line) => a.file === b.file && Math.min(a.end, b.end) > Math.max(a.start, b.start);

/**
 * Decisions for a fresh match. Explicit choices come back for unchanged lines, repeated lines included, resolved
 * against the fresh candidates (never stale ranges). Others take the confident pick unless it reuses a chosen range.
 */
export function restoreChoices(passages: readonly Pick<Passage, 'text' | 'pick' | 'candidates'>[], explicit: readonly ScriptChoice[]): Decision[] {
  const nth = occurrences(passages);
  const next: Decision[] = [];
  passages.forEach(({ text, pick, candidates }, i) => {
    const prior = explicit.find(c => c.text === text && c.occurrence === nth[i]);
    if (prior) {
      const was = prior.take;
      const restored = was ? candidates.find(t => t.file === was.file && t.start === was.start && t.end === was.end && t.text === was.text) : null;
      if (restored !== undefined) { next.push(restored); return; }
    }
    next.push(pick && !next.some(prev => prev && overlap(prev, pick)) ? pick : undefined);
  });
  return next;
}

/**
 * Bring the cut in line with new script choices. Untouched cut (or empty): rebuild in script order.
 * A cut edited by hand keeps its order: a changed take swaps in place, a newly skipped line drops out.
 * A take with no place in the edited cut (a line chosen that wasn't in it) needs a full rebuild: `conflict`.
 */
export function updateCut(cut: readonly Line[], built: readonly Line[] | null, before: readonly Decision[] | null,
  after: readonly Decision[], fresh: Line[]): { lines: Line[]; kept: boolean } | { conflict: true } {
  if (!cut.length || (built && sameLines(cut, built))) return { lines: fresh, kept: false };
  if (!built || !before || before.length !== after.length) return { conflict: true };
  const lines = [...cut];
  const used = new Set<number>();
  for (let i = 0; i < after.length; i++) {
    const was = before[i], now = after[i];
    if (sameLine(was, now) || (!was && !now)) continue;
    const at = was ? lines.findIndex((l, j) => !used.has(j) && sameLine(l, was)) : -1;
    if (at < 0) { if (now) return { conflict: true }; continue; }
    if (now) { lines[at] = now; used.add(at); }
    else { lines.splice(at, 1); for (const j of [...used]) if (j > at) { used.delete(j); used.add(j - 1); } }
  }
  return { lines, kept: true };
}

/** Everything needed to pick up where the person left off. `results`/`match` are dropped when too large to keep. */
export type ScriptSession<R = unknown, M = unknown> = {
  projectId: string;
  files: FileId[];
  results: R | null;
  match: M | null;
  script: string;
  choices: Decision[];
  explicit: ScriptChoice[];
  active: number;
  cut: Line[];
  built: Line[] | null;
  builtChoices: Decision[] | null;
  notes: unknown[];
  savedAt: number;
};

export const LIMITS = { sessions: 3, idleMs: 2 * 60 * 60 * 1000, scriptChars: 100_000, weight: 3_000_000 };
const store = new Map<string, ScriptSession>();

export const keyOf = (projectId: string, files: readonly FileId[]) =>
  projectId + '\n' + JSON.stringify([...files].map(f => [f.path, f.size, f.mtimeMs]).sort((a, b) => String(a[0]) < String(b[0]) ? -1 : 1));

/** Rough size of read lines (characters, with word timings counted as ~24 each). */
export function weigh(value: unknown, budget = Infinity): number {
  let total = 0;
  const walk = (v: unknown): void => {
    if (total > budget) return;
    if (typeof v === 'string') total += v.length;
    else if (Array.isArray(v)) { total += v.length; for (const x of v) walk(x); }
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      if (k === 'words' && Array.isArray(x)) total += x.length * 24; else walk(x);
    }
    else total += 8;
  };
  walk(value);
  return total;
}

function prune(now: number) {
  for (const [k, s] of store) if (now - s.savedAt > LIMITS.idleMs) store.delete(k);
}

/** Keep (or replace) this project's session for these recordings. Nothing worth keeping clears it. */
export function saveScriptSession<R, M>(session: Omit<ScriptSession<R, M>, 'savedAt'>, now = Date.now()) {
  const key = keyOf(session.projectId, session.files);
  store.delete(key);
  prune(now);
  const worth = session.script.trim() || session.cut.length || session.explicit.length;
  if (!worth || session.script.length > LIMITS.scriptChars) return false;
  const heavy = weigh([session.results, session.match], LIMITS.weight) > LIMITS.weight;
  store.set(key, { ...session, files: session.files.map(f => ({ path: f.path, size: f.size, mtimeMs: f.mtimeMs })),
    results: heavy ? null : session.results, match: heavy ? null : session.match,
    choices: heavy ? [] : session.choices, builtChoices: heavy ? null : session.builtChoices, savedAt: now });
  while (store.size > LIMITS.sessions) store.delete(store.keys().next().value!);
  return true;
}

/**
 * The latest session of this project whose recordings are all still here, unchanged. A session whose recording
 * changed (size or mtime) is dropped for good; one whose recording isn't offered now is left alone.
 */
export function findScriptSession<R, M>(projectId: string, files: readonly FileId[], now = Date.now()): ScriptSession<R, M> | null {
  prune(now);
  const here = new Map(files.map(f => [f.path, f]));
  let found: ScriptSession | null = null;
  for (const [key, s] of [...store].reverse()) {
    if (s.projectId !== projectId) continue;
    if (s.files.some(f => { const h = here.get(f.path); return h && (h.size !== f.size || h.mtimeMs !== f.mtimeMs); })) { store.delete(key); continue; }
    if (!found && s.files.every(f => here.has(f.path))) found = s;
  }
  return found as ScriptSession<R, M> | null;
}

/** Start fresh: forget this project's script work (every recording set). */
export function clearScriptSessions(projectId: string) {
  for (const [k, s] of store) if (s.projectId === projectId) store.delete(k);
}

/** For tests. */
export const sessionCount = () => store.size;
