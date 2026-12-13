import assert from 'node:assert/strict';
import test from 'node:test';
import { needsSeekPage } from './timeline-follow.ts';

test('a playhead inside the known view needs no layout read', () => {
  assert.equal(needsSeekPage(500, 0, 1000), false);
  assert.equal(needsSeekPage(0, 0, 1000), false);
  assert.equal(needsSeekPage(1000, 0, 1000), false);
  assert.equal(needsSeekPage(2400, 2000, 1000), false);
});

test('past either edge asks the page (same edges as before)', () => {
  assert.equal(needsSeekPage(1000.5, 0, 1000), true);
  assert.equal(needsSeekPage(1999, 2000, 1000), true);
  assert.equal(needsSeekPage(3001, 2000, 1000), true);
});

test('an unknown width or bad numbers fall back to reading the page', () => {
  assert.equal(needsSeekPage(10, 0, 0), true);
  assert.equal(needsSeekPage(10, Number.NaN, 1000), true);
  assert.equal(needsSeekPage(Number.NaN, 0, 1000), true);
});
