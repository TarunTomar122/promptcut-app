import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAgentSpots, ruleSpots, sentencesOf, spaced, spotMarker, spotPrompt } from '../spots.mjs';
import { parseMarkers } from '../../film/markers.mjs';

const said = (text, gap = 0.4) => text.split(' ').map((t, i) => ({ text: t, start: i * gap, end: i * gap + 0.3 }));
const words = said('So Anthropic just launched Claude Code 2.0. It is 40% faster than before. Basically it means agents can run longer.');

test('words are read as sentences at their end marks', () => {
  assert.deepEqual(sentencesOf(words).map((s) => s.text), [
    'So Anthropic just launched Claude Code 2.0.', 'It is 40% faster than before.', 'Basically it means agents can run longer.',
  ]);
});

test("an agent's sections are placed on their sentences, with their beats; bad ones are left out", () => {
  const sentences = sentencesOf(words);
  const answer = `Sure: [
    {"from":0,"to":1,"title":"Claude Code 2.0","beats":[{"kind":"tweet","show":"Anthropic's launch post"},{"kind":"stat","show":"40% faster"},{"kind":"poster","show":"x"}]},
    {"from":9,"to":10,"title":"nope","beats":[{"kind":"stat","show":"x"}]},
    {"from":2,"to":1,"title":"backwards","beats":[{"kind":"stat","show":"x"}]},
    {"from":2,"to":2,"title":"no beats","beats":[]}
  ]`;
  assert.deepEqual(parseAgentSpots(answer, sentences), [{
    from: 0, to: 6, kind: 'tweet', title: 'Claude Code 2.0',
    beats: [{ kind: 'tweet', show: "Anthropic's launch post" }, { kind: 'stat', show: '40% faster' }],
  }]);
  assert.equal(parseAgentSpots('no json here', sentences), null);
});

test('sections never overlap; the earlier one stays', () => {
  const kept = spaced([{ from: 20, to: 30 }, { from: 1, to: 10 }, { from: 8, to: 15 }, { from: 10.6, to: 18 }]);
  assert.deepEqual(kept.map((s) => s.from), [1, 10.6, 20]);
});

test('without an agent, rules make sections of sentences that name things or give numbers', () => {
  const spots = ruleSpots(sentencesOf(said('Hey guys. So Anthropic launched Claude Code today. I feel good about it. It is 40 percent faster now and that is wild.', 0.5)), 4);
  assert.ok(spots.length >= 1);
  assert.ok(spots.every((s) => s.to - s.from >= 6 && s.beats.length));
});

test('the prompt numbers every sentence and asks for sections', () => {
  const prompt = spotPrompt(sentencesOf(words), 360, 10);
  assert.match(prompt, /\[0\] \(0:00\) So Anthropic/);
  assert.match(prompt, /Up to 10 sections/);
  assert.match(prompt, /an animation you design/);
  assert.doesNotMatch(prompt, /B-roll style/, 'no style line when none is known');
  const styled = spotPrompt(sentencesOf(words), 360, 10, { name: 'Notebook', about: 'Grid paper, handwriting, marker', image: 'broll-style-notebook.jpg' });
  assert.match(styled, /The B-roll style of this video is Notebook: grid paper, handwriting, marker\. broll-style-notebook\.jpg shows it\./);
});

test('an answer\'s shots are its beats, an animation among them', () => {
  const answer = JSON.stringify([{ from: 0, to: 2, title: 'Faster agents', shots: [{ kind: 'animation', show: 'an agent loop drawn as a circle that speeds up' }, { kind: 'screenshot', show: 'launch page', fetch: 'https://www.anthropic.com' }] }]);
  const [spot] = parseAgentSpots(answer, sentencesOf(words));
  assert.deepEqual(spot.beats.map((b) => b.kind), ['animation', 'screenshot']);
});

test('a section is a yellow band marker the film keeps, its plan as the note', () => {
  const marker = spotMarker({ from: 0, to: 6, kind: 'tweet', title: 'Claude Code 2.0', beats: [{ kind: 'tweet', show: 'launch post' }, { kind: 'stat', show: '40% faster' }] }, 1);
  assert.deepEqual(parseMarkers([marker]), [{ id: 'spot1', t: 0, end: 6, color: 'yellow', name: 'Claude Code 2.0', spot: { kind: 'tweet', note: 'tweet: launch post → stat: 40% faster' } }]);
  /* an end before the start, or on a clip marker, is not a span */
  assert.deepEqual(parseMarkers([{ id: 'a', t: 3, end: 2, color: 'blue' }, { id: 'b', t: 1, end: 4, clip: 'c', color: 'red' }]),
    [{ id: 'a', t: 3, color: 'blue' }, { id: 'b', t: 1, clip: 'c', color: 'red' }]);
});
