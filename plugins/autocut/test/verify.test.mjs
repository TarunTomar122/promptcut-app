import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cutPlan, keptWords } from '../planner.mjs';
import { clearCut, joinIssues, verifyPlan } from '../verify.mjs';
import { whisperWords } from '../speech.mjs';

const words = [
  { text: 'Keep', start: 0.1, end: 0.3 },
  { text: 'um', start: 0.72, end: 0.85 },
  { text: 'Claude', start: 1.3, end: 1.6 },
];
const cut = { start: 0.5, end: 1.1, text: 'um', reason: 'filler' };
const original = cutPlan(2, [cut]);
const speech = { pcm: new Int16Array(32000), frames: [0, 0.5, 0.6, 1, 1.1, 2], quiet: [[0.42, 0.66], [0.96, 1.18]] };

test('a missing join word widens the kept range and re-transcribes the new audio', async () => {
  const newPlan = cutPlan(2, [{ ...cut, end: 1 }]);
  let calls = 0;
  const result = await verifyPlan(original, words, speech, '', undefined, async (pcm) => {
    calls++;
    assert.equal(pcm.length, (calls === 1 ? 1.4 : 1.5) * 16000);
    if (calls === 1) return [words[0]];
    return keptWords(words, newPlan).map((word) => ({ ...word, text: word.text === 'Claude' ? 'Cloud' : word.text }));
  });
  assert.equal(calls, 2);
  assert.deepEqual(result.plan, newPlan);
  assert.deepEqual(result.verify, { checked: 1, fixed: 1, restored: 0, clear: 0, remaining_issues: [] });
});

test('an uncertain repaired cut is restored and a single word cannot verify both edges', async () => {
  const result = await verifyPlan(original, words, speech, '', undefined, async () => [words[0]]);
  assert.deepEqual(result.plan.removed, []);
  assert.deepEqual(result.verify, { checked: 1, fixed: 0, restored: 1, clear: 0, remaining_issues: [] });
  const duplicate = words.map((word, i) => i === 2 ? { ...word, text: 'Keep' } : word);
  assert.deepEqual(joinIssues(duplicate, original, [{ text: 'Keep', start: 0.1, end: 0.3 }]),
    [{ index: 0, join: 0.5, side: 'right', expected: 'Keep' }]);
});

test('Whisper attention timing corrects a token offset on the wrong side of a pause', () => {
  const tokens = [
    { text: ' once', t_dtw: 40, offsets: { from: 200, to: 440 } },
    { text: ' um', t_dtw: 140, offsets: { from: 440, to: 1600 } },
    { text: ',', t_dtw: 145, offsets: { from: 1600, to: 1600 } },
    { text: ' again', t_dtw: 207, offsets: { from: 1800, to: 2400 } },
  ];
  const words = whisperWords({ transcription: [{ tokens }] });
  assert.equal(words[1].text, 'um,');
  assert.ok(words[1].start >= 1.09 && words[1].end <= 1.63, JSON.stringify(words[1]));
  assert.ok(words[0].end < words[1].start && words[1].end < words[2].start);
});

test('an earlier identical word cannot stand in for a missing word at the join', () => {
  const source = [
    { text: 'we', start: 0.08, end: 0.18 }, { text: 'can', start: 0.19, end: 0.27 },
    { text: 'can', start: 0.29, end: 0.44 }, { text: 'um', start: 0.7, end: 0.8 },
    { text: 'finish', start: 1.25, end: 1.49 }, { text: 'now', start: 1.51, end: 1.79 },
  ];
  const heard = keptWords(source, original).filter((word) => word.start !== 0.29);
  assert.deepEqual(joinIssues(source, original, heard), [{ index: 0, join: 0.5, side: 'left', expected: 'can' }]);
});

test('a cut silent at both edges is not listened to; one with sound or a word at an edge is, with the quick search', async () => {
  const said = [{ text: 'One', start: 0.2, end: 0.5 }, { text: 'two', start: 3.2, end: 3.5 }, { text: 'three', start: 4.32, end: 4.7 }, { text: 'four', start: 5.6, end: 5.9 }];
  /* a long pause 1-3 s, silent from 0.6 to 3.15; a pause 3.8-4.2 whose right edge runs into "three" */
  const quiet = [[0.6, 3.15], [3.6, 4.25], [4.9, 5.5]];
  const silentCut = { start: 1, end: 3, reason: 'pause' };
  const tightCut = { start: 3.8, end: 4.2, reason: 'pause' };
  assert.equal(clearCut(silentCut, quiet, said, 6), true);
  assert.equal(clearCut(tightCut, quiet, said, 6), false, 'sound right after the cut');
  assert.equal(clearCut({ start: 1, end: 3 }, quiet, [...said, { text: 'uh', start: 2.9, end: 3.05 }], 6), false, 'a word timed at an edge');
  assert.equal(clearCut(silentCut, [], said, 6), false, 'no measured silence: listened to');
  const plan = cutPlan(6, [silentCut, tightCut]);
  const asked = [];
  const result = await verifyPlan(plan, said, { pcm: new Int16Array(16000 * 6), frames: [0, 1, 3, 3.8, 4.2, 6], quiet }, '', undefined, async (pcm, tmp, signal, options) => {
    asked.push({ seconds: pcm.length / 16000, options });
    return keptWords(said, plan);
  });
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0].options, { quick: true });
  assert.ok(asked[0].seconds <= 3.2 + 1e-9, `only the one join heard (${asked[0].seconds} s)`);
  assert.deepEqual(result.verify, { checked: 2, fixed: 0, restored: 0, clear: 1, remaining_issues: [] });
  assert.deepEqual(result.plan, plan);
});

test('every join silent: nothing is listened to at all', async () => {
  const said = [{ text: 'One', start: 0.2, end: 0.5 }, { text: 'two', start: 3.2, end: 3.5 }];
  let calls = 0;
  const plan = cutPlan(4, [{ start: 1, end: 3, reason: 'pause' }]);
  const result = await verifyPlan(plan, said, { pcm: new Int16Array(16000 * 4), frames: [0, 1, 3, 4], quiet: [[0.6, 3.15]] }, '', undefined, async () => { calls++; return []; });
  assert.equal(calls, 0);
  assert.equal(result.verify.clear, 1);
  assert.deepEqual(result.plan, plan);
});
