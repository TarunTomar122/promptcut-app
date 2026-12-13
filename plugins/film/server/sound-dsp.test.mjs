import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clipSounds, sliceAudioCurve } from '../lib/film-doc.mjs';
import { dbGain, gainAt } from 'promptcut/kernel/sound-engine';
import { duckCurve, loopFit, validateCues, voiceFilters } from './sound-dsp.mjs';

test('speech ducks on a 150 ms attack and 400 ms release, keeping short word gaps ducked', () => {
  const curve = duckCurve([[1, 2], [2.2, 3], [4, 4.5]], 5, 8);
  const low = dbGain(-8);
  assert.equal(gainAt(curve, 0.85), 1);
  assert.equal(gainAt(curve, 1), low);
  assert.equal(gainAt(curve, 2.1), low);
  assert.equal(gainAt(curve, 3.4), 1);
  assert.ok(Math.abs(gainAt(curve, 3.2) - (1 + low) / 2) < 1e-8);
  assert.equal(gainAt(sliceAudioCurve(curve, 2.5, 3.5), 0), low);
  assert.equal(gainAt(duckCurve([[-1, 1]], 2, 8), 0), low);
  assert.deepEqual(duckCurve([], 10), [[0, 1]]);
});

test('music trims a longer source and uses enough overlapping bars for a short source', () => {
  assert.deepEqual(loopFit(12, 2), { span: 2, count: 1, cross: 0 });
  const { span, count, cross } = loopFit(9.8, 24, 120);
  assert.equal(span, 8);
  assert.equal(count, 4);
  assert.ok(count * span - (count - 1) * cross >= 24);
  assert.ok((count - 1) * span - (count - 2) * cross < 24);
});

test('cue density uses every sliding 30-second window and checks already placed effects', () => {
  const cue = (at, id) => ({ at, id });
  assert.throws(() => validateCues([cue(0, 'pop'), cue(1, 'soft'), cue(2, 'pop')]), /at least 3 seconds/);
  assert.throws(() => validateCues([cue(0, 'pop'), cue(5, 'pop')]), /back-to-back/);
  /* the same sound straight after itself is fine once 8 s have passed (it is varied a little) */
  assert.equal(validateCues([cue(0, 'pop'), cue(40, 'pop')]), null);
  const hits = Array.from({ length: 10 }, (_, i) => cue(23 + i, String(i)));
  assert.match(validateCues(hits.slice(0, 5)), /5 effects/);
  assert.throws(() => validateCues(hits), /9 in any 30 seconds/);
  assert.equal(validateCues([cue(0, 'pop'), cue(0.5, 'soft'), cue(3, 'pop')]), null);
});

test('dialogue fragments apply cleanup without imposing a delivery target', () => {
  assert.match(voiceFilters().join(','), /^highpass=f=80,.*afftdn=nr=6:nf=-45,.*deesser=.*acompressor=.*equalizer=/);
  assert.ok(!voiceFilters(false).some((f) => f.startsWith('afftdn')));
  assert.ok(!voiceFilters().some((f) => f.includes('loudnorm')));
});

test('disjoint dialogue patches share one dry envelope and map retained source time through reverse', () => {
  const span = { from: 0, to: 6, length: 6, speed: 1 };
  const [dry, first, second] = clipSounds({ id: 'dialogue', src: 'model.wav', reverse: true }, span, 0, 1, [
    { src: 'a.wav', from: 1, to: 2, offset: 0.5 }, { src: 'b.wav', from: 3, to: 4, offset: 0 },
  ]);
  assert.equal(dry.gains.length, 1);
  for (const [at, expected] of [[1, 1], [2.5, 0], [3.5, 1], [4.5, 0], [5.5, 1]]) assert.equal(gainAt(dry.gains[0], at), expected);
  assert.deepEqual([first.at, first.from, first.to], [4, 0.5, 1.5]);
  assert.deepEqual([second.at, second.from, second.to], [2, 0, 1]);
});
