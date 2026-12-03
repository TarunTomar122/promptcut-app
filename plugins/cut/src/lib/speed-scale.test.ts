import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FULL_SPEED_SCALE, QUICK_SPEED_SCALE, labelAnchor, scalePosition, scaleSpeedAt } from './speed-scale.ts';
import { speedAtPosition, speedPosition } from './clip-speed.ts';

test('the full scale is the slider the Timing section always had', () => {
  for (const s of [0.1, 0.37, 1, 2, 7.5, 100]) assert.equal(scalePosition(FULL_SPEED_SCALE, s), speedPosition(s));
  for (const p of [0, 0.2, 1 / 3, 0.5, 0.9, 1]) assert.equal(scaleSpeedAt(FULL_SPEED_SCALE, p), speedAtPosition(p));
});

test('Quick runs 0.25× to 4×, 1× in the middle, halving and doubling a quarter each', () => {
  assert.equal(scalePosition(QUICK_SPEED_SCALE, 0.25), 0);
  assert.equal(scalePosition(QUICK_SPEED_SCALE, 1), 0.5);
  assert.equal(scalePosition(QUICK_SPEED_SCALE, 2), 0.75);
  assert.equal(scalePosition(QUICK_SPEED_SCALE, 4), 1);
  assert.equal(scaleSpeedAt(QUICK_SPEED_SCALE, 0), 0.25);
  assert.equal(scaleSpeedAt(QUICK_SPEED_SCALE, 1), 4);
  assert.equal(scaleSpeedAt(QUICK_SPEED_SCALE, 0.505), 1);
  const mid = scaleSpeedAt(QUICK_SPEED_SCALE, 0.6);
  assert.ok(mid > 1 && mid < 2, String(mid));
});

test('a speed past the quick ends sits at that end; the field beside it keeps the real one', () => {
  assert.equal(scalePosition(QUICK_SPEED_SCALE, 10), 1);
  assert.equal(scalePosition(QUICK_SPEED_SCALE, 0.1), 0);
});

test('labels are few and far enough apart to read on a 190 px track', () => {
  for (const scale of [FULL_SPEED_SCALE, QUICK_SPEED_SCALE]) {
    assert.ok(scale.labels.length <= 4);
    const at = scale.labels.map((s) => scalePosition(scale, s) * 190);
    for (let i = 1; i < at.length; i++) assert.ok(at[i]! - at[i - 1]! >= 44, `${scale.labels[i]}: ${at[i]! - at[i - 1]!}px`);
  }
  assert.equal(labelAnchor(FULL_SPEED_SCALE, 0.1), 'start');
  assert.equal(labelAnchor(FULL_SPEED_SCALE, 100), 'end');
  assert.equal(labelAnchor(QUICK_SPEED_SCALE, 0.5), 'middle');
  assert.equal(labelAnchor(QUICK_SPEED_SCALE, 4), 'end');
});
