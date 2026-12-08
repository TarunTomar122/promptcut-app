import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LITE_EDIT, liteOverrides } from './lite-edit.ts';

const file = (value: unknown) => new Blob([typeof value === 'string' ? value : JSON.stringify(value)]);

test('a Lite edit file is known by its name', () => {
  assert.ok(LITE_EDIT.test('my talk.promptcut'));
  assert.ok(!LITE_EDIT.test('my talk.mp4'));
});

test('Lite choices become the Auto edit settings', async () => {
  const got = await liteOverrides(file({
    promptcut: 'lite-edit', version: 1, video: { name: 'talk.mp4', duration: 60 },
    cuts: { on: true, keep: [[1.2, 1.8], [30, 31.5]] }, look: 'film', captions: 'box', flip: true, shape: '9:16',
  }));
  assert.deepEqual(got, {
    cuts: { on: true, keep: [[1.2, 1.8], [30, 31.5]] },
    look: { on: true, preset: 'portra-film' },
    captions: { on: true, style: 'boxed' },
    mirror: { on: true },
  });
});

test('nothing picked in Lite is off; cuts stay on unless turned off', async () => {
  const got = await liteOverrides(file({ promptcut: 'lite-edit', cuts: { keep: [] }, look: 'none', captions: 'off' }));
  assert.deepEqual(got, { cuts: { on: true }, look: { on: false }, captions: { on: false }, mirror: { on: false } });
  const off = await liteOverrides(file({ promptcut: 'lite-edit', cuts: { on: false } }));
  assert.equal(off?.cuts.on, false);
});

test('bad spans are dropped and the list kept to what the app takes', async () => {
  const many = Array.from({ length: 700 }, (_, i) => [i, i + 0.5]);
  const got = await liteOverrides(file({ promptcut: 'lite-edit', cuts: { keep: [[2, 1], [-1, 3], ['a', 2], [4], ...many] } }));
  const keep = got?.cuts.keep as number[][];
  assert.equal(keep.length, 500);
  assert.deepEqual(keep[0], [0, 0.5]);
});

test('anything else is not a Lite edit', async () => {
  assert.equal(await liteOverrides(file('not json')), null);
  assert.equal(await liteOverrides(file({ promptcut: 'something' })), null);
  assert.equal(await liteOverrides(file(null)), null);
});

test('names from an object are not looks or caption styles', async () => {
  const got = await liteOverrides(file({ promptcut: 'lite-edit', look: 'constructor', captions: '__proto__' }));
  assert.deepEqual([got?.look, got?.captions], [{ on: false }, { on: false }]);
});
