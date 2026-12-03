import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shownTabs } from './tab-overflow.ts';

test('every tab shows when they all fit', () => {
  assert.deepEqual(shownTabs([60, 40, 40], 140, 50, 0), [0, 1, 2]);
});

test('the rest go to More, in order', () => {
  assert.deepEqual(shownTabs([60, 40, 40, 40, 60], 200, 50, 0), [0, 1, 2]);
});

test('the tab shown is always among them, in its place', () => {
  assert.deepEqual(shownTabs([60, 40, 40, 40, 60], 200, 50, 4), [0, 4]);
  assert.deepEqual(shownTabs([60, 40, 40, 40, 60], 200, 50, 3), [0, 1, 3]);
});

test('nothing measured yet: all of them', () => {
  assert.deepEqual(shownTabs([0, 0, 0], 0, 0, 1), [0, 1, 2]);
});
