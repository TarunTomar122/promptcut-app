import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withKept } from '../edit.mjs';
import { keptWords, planCuts } from '../planner.mjs';
import { findRetakes, parseRetakeGroups, ruleRetakes } from '../retakes.mjs';
import { sentencesOf } from '../sentences.mjs';

const timed = (lines) => lines.flatMap((line, i) => line.split(' ').map((text, j) => ({
  text, start: 0.8 + i * 4 + j * 0.3, end: 1 + i * 4 + j * 0.3,
})));
const group = { attempts: [[2, 3], [6, 6]], keep: 1, reason: 'The second attempt is complete.' };

test('strictly parses whole, non-overlapping groups within the supplied lines', () => {
  const parse = (items) => parseRetakeGroups(JSON.stringify(items), 2, 5);
  assert.deepEqual(parse([]), []);
  assert.deepEqual(parseRetakeGroups('```json\n' + JSON.stringify([group]) + '\n```', 2, 5), [group]);
  for (const wrong of [
    { ...group, attempts: [['2', 3], [6, 6]] },
    { ...group, attempts: [[1, 3], [6, 6]] },
    { ...group, attempts: [[2, 3], [6, 7]] },
    { ...group, attempts: [[3, 2], [6, 6]] },
    { ...group, attempts: [[2, 4], [3, 6]] },
    { ...group, keep: '1' },
    { ...group, keep: 2 },
    { ...group, reason: '' },
  ]) {
    assert.equal(parse([wrong]), null);
    assert.deepEqual(parse([wrong, group]), [group]);
  }
  assert.deepEqual(parse([group, { ...group, attempts: [[3, 3], [5, 5]] }]), [group]);
  assert.equal(parseRetakeGroups('preface []', 2, 5), null);
});

test('rules prefer a complete attempt to a later cutoff and preserve nearby distinct lines', () => {
  const words = timed([
    'Our new local feature finds precise cuts.', 'Our new local feature finds precise—',
    'That keeps the original footage safe.', 'That keeps the original audio safe for export.',
    'My three red mugs are stacked by the door.',
    'My four red mugs are stacked by the door.',
  ]);
  assert.deepEqual(ruleRetakes(sentencesOf(words)).map(({ attempts, keep }) => ({ attempts, keep })), [
    { attempts: [[0, 0], [1, 1]], keep: 0 },
  ]);
});

test('a production cue permits a looser match, and matching ties keep the later line', async () => {
  const words = timed([
    'The model runs on my laptop.', 'Let me redo that.', 'The model runs on a laptop locally.',
    'I learned to code from my mother.', 'I learned to code from my mother.',
    'Wait.', 'Here are the results of our comparison.',
  ]);
  const { groups, ranges, by } = await findRetakes(words, { ask: async () => ({ why: 'No agent' }) });
  assert.deepEqual(by, ['rules']);
  assert.deepEqual(groups.map(({ attempts, keep }) => ({ attempts, keep })), [
    { attempts: [[3, 3], [4, 4]], keep: 1 },
    { attempts: [[0, 0], [2, 2]], keep: 1 },
  ]);
  assert.deepEqual(ranges, [[17, 23], [0, 5], [6, 9]]);
});

test('agent decisions take priority, including a valid empty answer', async () => {
  const words = timed([
    'A better interface makes editing much faster.', 'Color grading still needs real taste.',
    'Editors can work quicker with better design.', 'Color grading still needs real taste.',
  ]);
  const reply = async (groups) => findRetakes(words, { falseStarts: false, ask: async (prompt, accept) => {
    assert.match(prompt, /\[2\].*Editors can work quicker/);
    return { value: accept(JSON.stringify(groups)), by: 'Agent' };
  } });
  assert.deepEqual((await reply([])).ranges, []);
  assert.deepEqual((await reply([{ attempts: [[0, 0], [2, 2]], keep: 0, reason: 'The first attempt is clearer.' }])).ranges, [[13, 19]]);
});

test('long transcripts use overlapping stable line numbers', async () => {
  const words = timed(Array.from({ length: 515 }, (_, i) => `Line ${i}.`));
  const firstLines = [];
  await findRetakes(words, { falseStarts: false, ask: async (prompt, accept) => {
    firstLines.push(Number(prompt.match(/^\[(\d+)\]/m)[1]));
    return { value: accept('[]'), by: 'Agent' };
  } });
  assert.deepEqual(firstLines, [0, 420]);
});

test('retakes snap to quiet video frames and Keep restores the whole cut', () => {
  const words = timed(['Start here.', 'This is my first attempt.', 'Unrelated aside.', 'My cleaner attempt.']);
  const frames = Array.from({ length: 1601 }, (_, i) => i / 100);
  const quiet = [[1.4, 4.78], [6.03, 8.79], [9.4, 12.78], [14, 16]];
  const options = { quiet, frames, retakeRanges: [[2, 6]] };
  const plan = planCuts(words, 16, options);
  const retake = plan.removed.find(({ reason }) => reason === 'retake');
  /* the retake and the long pauses either side of it are one cut: no slivers of room tone between them */
  assert.deepEqual(retake, { start: 1.67, end: 8.67, reason: 'retake', text: 'This is my first attempt.' });
  assert.deepEqual(plan.removed.map((cut) => cut.reason), ['retake', 'pause', 'pause']);
  assert.equal(plan.removed.at(-1).end, 16, 'the quiet after the last word is cut');
  assert.ok(plan.kept.every(({ start, end }) => start < end && frames.includes(start) && frames.includes(end)));
  assert.deepEqual(keptWords(words, plan).map((w) => w.text), [...words.slice(0, 2), ...words.slice(7)].map((w) => w.text));
  const restored = withKept({ plan }, [[retake.start, retake.end]]);
  assert.deepEqual(keptWords(words, restored.plan).map((w) => w.text), words.map((w) => w.text));
  assert.deepEqual(restored.report.restored_cuts, [retake]);
  assert.deepEqual(planCuts(words, 16, { ...options, quiet: [] }).removed, []);
});

test('the low-energy fallback places retakes inside the gaps between neighboring words', () => {
  const words = [
    { text: 'Before.', start: 0.4, end: 0.9 },
    { text: 'Cut', start: 1.1, end: 1.5 },
    { text: 'this.', start: 1.6, end: 2 },
    { text: 'After.', start: 2.2, end: 2.5 },
  ];
  const options = { quiet: [], frames: [0, 0.95, 1.05, 2.05, 2.15, 3], retakeRanges: [[1, 2]] };
  const energy = Array(301).fill(-20);
  energy[95] = energy[215] = -40;
  const [cut] = planCuts(words, 3, { ...options, energy }).removed;
  assert.deepEqual(cut, { start: 0.95, end: 2.15, text: 'Cut this.', reason: 'retake' });
  assert.deepEqual(planCuts(words, 3, options).removed, []);
});

test('hallucinated repetitions with overlapping timestamps or silent audio cannot be retakes', async () => {
  const line = 'We are going to make some money.';
  const words = timed([line, line, line, line]);
  for (let i = 7; i < 21; i++) {
    words[i].start = 5;
    words[i].end = 5.25;
  }
  const result = await findRetakes(words, { quiet: [[12, 16]], falseStarts: false, ask: async (prompt, accept) => {
    assert.match(prompt, /\[0\].*We are going to make some money/);
    assert.match(prompt, /\[1\].*\[unclear audio or timing\]/);
    assert.match(prompt, /\[2\].*\[unclear audio or timing\]/);
    assert.match(prompt, /\[3\].*\[unclear audio or timing\]/);
    const invalid = { attempts: [[0, 0], [2, 2], [3, 3]], keep: 2, reason: 'Same words.' };
    return { value: accept(JSON.stringify([invalid])) };
  } });
  assert.deepEqual(result.ranges, []);
});

test('a cleaned line yields the words it deleted, the corrected words kept; a rewrite yields none', async () => {
  const { deletedRuns } = await import('../retakes.mjs');
  const said = (text) => text.split(' ').map((t, i) => ({ text: t, start: i, end: i + 0.5 }));
  assert.deepEqual(deletedRuns(said("I'm running three different research projects, four, four different research projects"), "I'm running four different research projects"), [[2, 6]]);
  assert.deepEqual(deletedRuns(said('a 30, 45 minutes, 30 to 45 minutes meeting'), 'a 30 to 45 minutes meeting'), [[1, 3]]);
  assert.equal(deletedRuns(said('hello world'), 'hello there'), null);
});

test('false starts from the agent become word ranges; fillers alone and rewrites are left to the planner', async () => {
  const { findFalseStarts } = await import('../retakes.mjs');
  const { sentencesOf } = await import('../sentences.mjs');
  const words = 'I am just, I got really lucky today. So, um, that is it. It was fine.'.split(' ').map((t, i) => ({ text: t, start: i * 0.4, end: i * 0.4 + 0.3 }));
  const sentences = sentencesOf(words);
  const ask = async (_prompt, accept) => ({ value: accept('{"0": "I got really lucky today.", "1": "So, that is it.", "2": "It went great."}'), by: 'test' });
  assert.deepEqual(await findFalseStarts(sentences, { ask }), [[0, 2]]);
});

const spoken = text => text.split(' ').map((text, i) => ({ text, start: i * 0.32, end: i * 0.32 + 0.22 }));
const cleanTo = desired => async (prompt, accept) => ({
  value: accept(prompt.includes('numbered passages') ? JSON.stringify({ 0: desired }) : '[]'), by: 'test',
});

test('keeps the completed thought once through a chain of rephrased starts and the 30-word boundary', async () => {
  const intro = "when somebody else, a stranger on the internet decides to buy a product, it's amazing,";
  const restarts = "and it's nothing like anything you have, and it's like nothing that I've ever, and it's like nothing that I had ever,";
  const ending = 'and it was like nothing that I had previously experienced, so that was a very interesting experience for me.';
  const words = spoken([intro, restarts, ending].join(' '));
  assert.equal(sentencesOf(words).length, 2);
  const wanted = intro + ' ' + ending;
  const decision = await findRetakes(words, { ask: cleanTo(wanted) });
  const first = intro.split(' ').length;
  assert.deepEqual(decision.ranges, [[first, first + 21]]);
  const duration = words.at(-1).end + 0.1;
  const frames = Array.from({ length: Math.ceil(duration * 30) }, (_, i) => i / 30);
  const quiet = [first, first + 22].map(i => [words[i - 1].end, words[i].start]);
  const plan = planCuts(words, duration, { quiet, frames, retakeRanges: decision.ranges });
  assert.equal(keptWords(words, plan).map(w => w.text).join(' '), wanted);
  assert.equal(plan.removed.filter(c => c.reason === 'retake').length, 1);
  assert.equal(keptWords(words, withKept({ plan }, plan.removed.map(c => [c.start, c.end])).plan).length, words.length);
});

test('single-sentence takes can be cleaned without a second sentence', async () => {
  const words = spoken('I meant, we should start with the roof.');
  const result = await findRetakes(words, { ask: cleanTo('we should start with the roof.') });
  assert.deepEqual(result.ranges, [[0, 1]]);
  assert.deepEqual((await findRetakes(words, { falseStarts: false, ask: () => assert.fail() })).ranges, []);
});

test('long edits reject invented replacements, deletion of unrelated details, negation, changes to quantities and missing final takes', async () => {
  for (const [before, after] of [
    ['They built a telescope in winter, we went out to observe the stars at night,', 'we spotted Jupiter.'],
    ['In 2022 I built the first example, in 2023 I built the second example,', 'in 2024 I built the third example.'],
    ['We could never sell the product there, we could never sell the product here,', 'we could sell the product overseas.'],
    ['The road we took at dawn, the road we took at dusk,', ''],
  ]) {
    const words = spoken([before, after].filter(Boolean).join(' '));
    assert.deepEqual((await findRetakes(words, { ask: cleanTo(after) })).ranges, []);
  }
});

test('do not merge an unreliable continuation, infer a cut after an empty answer, or change original sentence data', async () => {
  const { findFalseStarts } = await import('../retakes.mjs');
  const lines = sentencesOf(spoken('First take with the same words, '.repeat(5) + 'final take with the same words.'));
  const before = structuredClone(lines);
  const ask = async (prompt, accept) => {
    assert.match(prompt, /\[1\] \[unclear audio or timing\]/);
    assert.doesNotMatch(prompt, /final take/);
    return { value: accept('{}') };
  };
  assert.deepEqual(await findFalseStarts(lines, { unreliable: new Set([1]), ask }), []);
  assert.deepEqual(lines, before);
});
