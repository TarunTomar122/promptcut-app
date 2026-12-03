import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cutPlan, keptWords } from '../planner.mjs';
import { joinIssues, verifyPlan } from '../verify.mjs';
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
  assert.deepEqual(result.verify, { checked: 1, fixed: 1, restored: 0, remaining_issues: [] });
});

test('an uncertain repaired cut is restored and a single word cannot verify both edges', async () => {
  const result = await verifyPlan(original, words, speech, '', undefined, async () => [words[0]]);
  assert.deepEqual(result.plan.removed, []);
  assert.deepEqual(result.verify, { checked: 1, fixed: 0, restored: 1, remaining_issues: [] });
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
