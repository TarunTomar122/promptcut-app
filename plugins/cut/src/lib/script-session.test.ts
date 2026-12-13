import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchScript, type Candidate, type Line, type RecordingLines } from './script-match.ts';
import { LIMITS, clearScriptSessions, findScriptSession, keyOf, occurrences, remember, restoreChoices, saveScriptSession,
  sessionCount, updateCut, type FileId } from './script-session.ts';

const rec = (file: string, ...texts: string[]): RecordingLines =>
  ({ file, status: 'ok', lines: texts.map((text, i) => ({ text, start: i * 5000, end: i * 5000 + 4000 })) });
const line = (file: string, start: number): Line => ({ file, start, end: start + 1000, text: file + start });
const take = (l: Line) => ({ ...l, score: 1, parts: [l], changes: [] }) as Candidate;

test('repeated script lines keep their own explicit choices after a re-match', () => {
  const files = [rec('a.mp4', 'Say it again.', 'Middle bit here.', 'Say it again.')];
  const script = 'Say it again.\nMiddle bit here.\nSay it again.';
  const first = matchScript(script, files).passages;
  assert.deepEqual(occurrences(first), [0, 0, 1]);
  const second = first[2]!.candidates.find(c => c.start === 0)!;
  let explicit = remember([], first[0]!.text, 0, first[0]!.candidates.find(c => c.start === 10000)!);
  explicit = remember(explicit, first[2]!.text, 1, second);
  const again = restoreChoices(matchScript(script, files).passages, explicit);
  assert.equal(again[0]?.start, 10000);
  assert.equal(again[2]?.start, 0);
  // A skipped repeat stays skipped; the first occurrence keeps its take.
  explicit = remember(explicit, first[2]!.text, 1, null);
  const skipped = restoreChoices(matchScript(script, files).passages, explicit);
  assert.equal(skipped[0]?.start, 10000);
  assert.equal(skipped[2], null);
});

test('a remembered take that no longer exists needs a fresh decision', () => {
  const passages = matchScript('Hello there friend.', [rec('a.mp4', 'Hello there friend.')]).passages;
  const gone = restoreChoices(passages, [{ text: passages[0]!.text, occurrence: 0, take: { file: 'b.mp4', start: 0, end: 1, text: 'x' } }]);
  assert.equal(gone[0]?.file, 'a.mp4'); // falls back to the confident pick
});

test('updateCut rebuilds an untouched cut, swaps in place in an edited one, asks when it cannot place a take', () => {
  const [a, b, c, d] = [line('a', 0), line('a', 2000), line('a', 4000), line('a', 6000)];
  const before = [take(a), take(b), take(c)];
  const built = [a, b, c];
  assert.deepEqual(updateCut(built, built, before, [take(a), take(d), take(c)], [a, d, c]), { lines: [a, d, c], kept: false });
  // Reordered by hand: the swap lands where b was.
  const edited = [c, a, b];
  const swapped = updateCut(edited, built, before, [take(a), take(d), take(c)], [a, d, c]);
  assert.ok(!('conflict' in swapped));
  assert.deepEqual(swapped.lines.map(l => l.start), [4000, 0, 6000]);
  assert.equal(swapped.kept, true);
  // Skipping drops just that take.
  const dropped = updateCut(edited, built, before, [take(a), null, take(c)], [a, c]);
  assert.ok(!('conflict' in dropped));
  assert.deepEqual(dropped.lines.map(l => l.start), [4000, 0]);
  // A newly chosen line has no place in an edited cut.
  assert.deepEqual(updateCut(edited, built, [take(a), null, take(c)], [take(a), take(b), take(c)], [a, b, c]), { conflict: true });
  // Lines picked by hand, then a script: always ask.
  assert.deepEqual(updateCut([d], null, null, [take(a)], [a]), { conflict: true });
  // Nothing in the cut: just build.
  assert.deepEqual(updateCut([], null, null, [take(a)], [a]), { lines: [a], kept: false });
});

const ids = (...f: [string, number, number][]): FileId[] => f.map(([path, size, mtimeMs]) => ({ path, size, mtimeMs }));
const session = (projectId: string, files: FileId[], script = 'A line.') => ({
  projectId, files, results: { files: [] }, match: null, script, choices: [], explicit: [], active: 0,
  cut: [], built: null, builtChoices: null, notes: [],
});

test('sessions are per project and exact recordings, dropped on change, bounded and expiring', () => {
  clearScriptSessions('p1'); clearScriptSessions('p2');
  const files = ids(['a.mp4', 10, 1], ['b.mp4', 20, 2]);
  assert.ok(saveScriptSession(session('p1', files), 1000));
  assert.equal(findScriptSession('p2', files, 1000), null);
  assert.equal(findScriptSession('p1', [...files].reverse(), 1000)?.script, 'A line.');
  // Not offered right now: left alone, not restored.
  assert.equal(findScriptSession('p1', files.slice(0, 1), 1000), null);
  assert.ok(findScriptSession('p1', files, 1000));
  // A recording changed: dropped for good.
  assert.equal(findScriptSession('p1', ids(['a.mp4', 10, 1], ['b.mp4', 21, 2]), 1000), null);
  assert.equal(findScriptSession('p1', files, 1000), null);
  // Expiry.
  saveScriptSession(session('p1', files), 1000);
  assert.equal(findScriptSession('p1', files, 1000 + LIMITS.idleMs + 1), null);
  // Bounded count, oldest out.
  for (let i = 0; i < LIMITS.sessions + 2; i++) saveScriptSession(session('p2', ids(['f' + i, 1, 1])), 5000 + i);
  assert.equal(sessionCount(), LIMITS.sessions);
  assert.equal(findScriptSession('p2', ids(['f0', 1, 1]), 6000), null);
  // Nothing worth keeping clears; start fresh clears.
  saveScriptSession(session('p2', ids(['f9', 1, 1]), '   '), 6000);
  assert.equal(findScriptSession('p2', ids(['f9', 1, 1]), 6000), null);
  clearScriptSessions('p2');
  assert.equal(sessionCount(), 0);
  assert.notEqual(keyOf('p1', files), keyOf('p2', files));
});

test('large read results are not kept, the script and choices are', () => {
  const files = ids(['a.mp4', 1, 1]);
  const big = { files: [{ file: 'a.mp4', status: 'ok', lines: [{ text: 'x'.repeat(LIMITS.weight + 10), start: 0, end: 1 }] }] };
  saveScriptSession({ ...session('p3', files), results: big, explicit: [{ text: 'A line.', occurrence: 0, take: null }] }, 1);
  const kept = findScriptSession('p3', files, 2)!;
  assert.equal(kept.results, null);
  assert.equal(kept.script, 'A line.');
  assert.equal(kept.explicit.length, 1);
  assert.ok(!saveScriptSession({ ...session('p3', files), script: 'y'.repeat(LIMITS.scriptChars + 1) }, 3));
  assert.equal(findScriptSession('p3', files, 4), null);
});
