import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spotClock, spotLength, spotRangeText } from './spot-time.ts';

test('a spot reads as minutes and seconds, its length after', () => {
  assert.equal(spotRangeText(10_020, 47_020), '0:10 – 0:47 · 37s');
});

test('an hour in, the hours too; a minute or more long, in minutes', () => {
  assert.equal(spotClock(3_725_000), '1:02:05');
  assert.equal(spotLength(65), '1m 5s');
  assert.equal(spotLength(0.2), '200 ms');
  assert.equal(spotRangeText(3200, 3400), '0:03.200 – 0:03.400 · 200 ms');
});
