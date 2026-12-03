import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keptWords, planCuts } from '../planner.mjs';

const timed = (line) => line.split(' ').map((text, i) => ({ text, start: 0.15 + i * 0.4, end: 0.33 + i * 0.4 }));
const plan = (line) => {
  const words = timed(line);
  return planCuts(words, words.at(-1).end + 0.4);
};

test('fillers match whole words and consecutive stutters keep the last word', () => {
  const input = 'Um, I I I think the umbrella has ah, er, hmm, mm, uh, holes.';
  const result = plan(input);
  assert.deepEqual(result.removed.map((cut) => cut.reason), ['filler+stutter', 'filler']);
  assert.equal(keptWords(timed(input), result).map((w) => w.text).join(' '), 'I think the umbrella has holes.');
  assert.ok(result.seconds_saved > 0);
});

test('a retake keeps the last complete take, including a chain of restarts', () => {
  const input = 'Okay. So the thing is— so the thing is— so the thing is that it worked.';
  const result = plan(input);
  assert.deepEqual(result.removed.map((cut) => cut.reason), ['retake']);
  assert.equal(keptWords(timed(input), result).map((w) => w.text).join(' '), 'Okay. so the thing is that it worked.');
  assert.equal(plan('The dog ran the dog saw the fox.').removed.length, 0);
  assert.equal(plan('It was an interview. I got rejected. It was one of my first.').removed.length, 0);
  assert.equal(plan('I want to finish it. I want to—').removed.length, 0);
});

test('short pauses stay and pace controls the same long pause', () => {
  assert.equal(plan('Keep the short pause.').removed.length, 0);
  const words = [{ text: 'Hello.', start: 0.1, end: 0.4 }, { text: 'Again.', start: 1.6, end: 2.1 }];
  const runs = ['loose', 'natural', 'tight'].map((pace) => planCuts(words, 2.5, { pace }));
  assert.ok(runs[0].seconds_saved < runs[1].seconds_saved);
  assert.ok(runs[1].seconds_saved < runs[2].seconds_saved);
});

test('measured silence selects actual VFR frame times and rejects a voiced boundary', () => {
  const words = timed('Keep um this.');
  const frames = [0, 0.349, 0.437, 0.519, 0.55, 0.744, 0.776, 0.81, 0.85, 1.2, 1.5];
  const result = planCuts(words, 1.5, { frames, quiet: [[0.394, 0.53], [0.735, 0.85]] });
  assert.deepEqual(result.removed, [{ start: 0.437, end: 0.776, reason: 'filler', text: 'um' }]);
  assert.equal(planCuts(words, 1.5, { frames, quiet: [[0.394, 0.53]] }).removed.length, 0);
});

test('a complete sentence followed by a similar sentence is kept', () => {
  assert.deepEqual(plan('I told him. I told him again.').removed, []);
  assert.deepEqual(plan('I know what it was. I know what it was because I read it.').removed, []);
});

test('a filler between voiced edges uses a frame near the energy minimum', () => {
  const words = [
    { text: 'one', start: 0.1, end: 0.42 }, { text: 'um', start: 0.44, end: 0.59 },
    { text: 'two', start: 0.64, end: 0.95 },
  ];
  const frames = [0, 0.42, 0.45, 0.48, 0.55, 0.59, 0.62, 0.65, 1];
  const energy = Array(100).fill(-14);
  energy[45] = -32;
  energy[62] = -29;
  const result = planCuts(words, 1, { quiet: [], frames, energy });
  assert.deepEqual(result.removed, [{ start: 0.45, end: 0.62, text: 'um', reason: 'filler' }]);
});

test('a single abandoned subject can restart after a short aside', () => {
  const line = 'Okay, I, at worst I lose time.';
  const result = plan(line);
  assert.equal(result.removed[0].reason, 'stutter');
  assert.equal(keptWords(timed(line), result).map((w) => w.text).join(' '), 'Okay, at worst I lose time.');
});
