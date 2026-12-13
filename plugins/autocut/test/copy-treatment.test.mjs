import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timelineCaptionVtt } from '../layers.mjs';
import { parseStyle } from '../like-video/reference.mjs';
import { modulesFor } from '../like-video/plan.mjs';
import { sameRecording } from '../reel/same-recording.mjs';
import { matchLook, followBeat } from '../reel/match.mjs';

const parse = (captions, opening) => parseStyle(JSON.stringify({
  frames: 'FFF', captions: { style: 'quiet', ...captions }, opening, punchIns: false, titleCards: false,
  look: { preset: 'golden-room', warmth: 65 },
}), 3);
function vtt(parsed) {
  const { modules } = modulesFor({ ...parsed, music: {}, broll: {} });
  return timelineCaptionVtt({ clipSpan: () => ({ from: 0, to: 4, speed: 1, length: 4 }) }, [{}], [
    { text: 'Our story.', start: 0.15, end: 0.95 }, { text: 'Continues.', start: 2, end: 3 },
  ], 0, 4, 'quiet', modules.captions);
}

test('an opening uses the speaker’s own words and the body keeps its reference placement', () => {
  const text = vtt(parse({ position: 'middle', line: 58, height: 3.8, color: '#ffffed' }, { line: 18, font: 'serif', text: 'Do not copy' }));
  assert.match(text, /line:18%[\s\S]*<c.opening>[\s\S]*Our story[\s\S]*line:58%/);
  assert.match(text, /font-family: Georgia/);
  assert.doesNotMatch(text, /Do not copy/);
  assert.equal(text.match(/<c.opening>/g).length, 1);
});
test('legacy line names, clamping and plain CSS values', () => {
  for (const [position, line] of [['middle', 50], ['top', 16], ['bottom', 90]]) {
    assert.ok(vtt(parse({ position })).includes('line:' + line + '%'));
  }
  const text = vtt(parse({ line: 119, height: 81, color: 'red; bad', font: 'bad' }, { line: -7 }));
  assert.match(text, /line:10%[\s\S]*line:90%/);
  assert.match(text, /font-size: 6vh/);
  assert.doesNotMatch(text, /bad/);
});
test('an excerpt stays identifiable after a gain change, unrelated music and silence do not match', () => {
  const track = Array.from({ length: 500 }, (_, i) => Math.abs(Math.sin(i * i / 95)));
  assert.ok(sameRecording(track.slice(54, 410).map(x => x * 0.32), track));
  assert.ok(!sameRecording(track.slice().reverse(), track));
  assert.ok(!sameRecording(Array(400).fill(0), track));
});
test('snap nearby cuts only and back off grading for an already warm source', () => {
  assert.deepEqual(followBeat([0.45, 1.22, 1.48, 1.51, 2.04], { first: 0, period: 0.5 }), [0.5, 1.22, 1.48, 1.51, 2]);
  const target = { warmth: 0.2, light: 0.55, colour: 0.28 };
  const grade = warmth => matchLook(target, { preset: 'golden-room', warmth: 65 }, [{ ...target, warmth }]);
  assert.ok(grade(0).strength > grade(0.2).strength);
  assert.equal(matchLook(target, { preset: 'none' }, [target]).strength, 0);
});
