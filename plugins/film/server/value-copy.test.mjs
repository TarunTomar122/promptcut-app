import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyValue } from './value-copy.mjs';
import { applyOps } from './ops.mjs';
import { EMPTY_FILM } from './film.mjs';

const film = () => ({
  stage: { w: 1920, h: 1080 },
  tracks: [{ clips: Array.from({ length: 20 }, (_, i) => ({ id: `v${i}`, src: `a${i % 3}.mp4`, at: i * 2, time: [0, 2], box: { x: 0, y: 0, w: 10, h: 10 }, overrides: [{ fade: [0.2, 0.2] }] })) }],
});

test('copyValue: the same as structuredClone for a film, unshared and unfrozen; edits of it leave the original alone', () => {
  const a = film();
  (function freeze(o) { if (o && typeof o === 'object') { Object.freeze(o); Object.values(o).forEach(freeze); } })(a);
  const b = copyValue(a);
  assert.deepEqual(b, structuredClone(a));
  assert.equal(Object.isFrozen(b.tracks[0].clips[0].overrides[0]), false);
  const ops = [{ op: 'set', clip: 'v1', field: 'volume', value: 0.4 }, { op: 'split', clip: 'v2', at: 5, time: [0, 1], restTime: [1, 2] }, { op: 'move', clip: 'v3', at: 99 }];
  assert.equal(JSON.stringify(applyOps(b, ops)), JSON.stringify(applyOps(structuredClone(a), ops)));
  const empty = copyValue(EMPTY_FILM);
  assert.deepEqual(empty, { stage: { w: 1920, h: 1080 }, tracks: [] });
  empty.tracks.push({ clips: [] });
});

test('copyValue: anything but plain data copies with structuredClone', () => {
  const cyc = { a: [1] };
  cyc.self = cyc;
  const c = copyValue(cyc);
  assert.equal(c.self, c);
  const d = copyValue({ when: new Date(3), bytes: new Uint8Array([1, 2]) });
  assert.ok(d.when instanceof Date && d.bytes instanceof Uint8Array && d.bytes[1] === 2);
  const p = copyValue(JSON.parse('{"__proto__":{"x":1}}'));
  assert.equal(Object.getPrototypeOf(p), Object.prototype);
  assert.deepEqual(Object.keys(p), ['__proto__']);
});

test('shared edit targets stay shared inside the copy only', () => {
  const point = { x: 1 };
  const updated = copyValue({ points: [point], selected: point });
  updated.selected.x = 2;
  assert.equal(updated.points[0].x, 2);
  assert.equal(point.x, 1);
});
