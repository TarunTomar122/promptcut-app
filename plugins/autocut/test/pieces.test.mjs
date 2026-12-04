import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pieceEdges } from '../speech.mjs';
import { clock } from '../edit.mjs';

test('a long take is heard in pieces split in its quiet: the first about a minute', () => {
  const quiet = [[58, 59], [62, 63.5], [205, 206], [349, 350.2], [500, 501]];
  const pieces = pieceEdges(600, quiet, { each: 150 });
  /* the first ends in the quiet nearest a minute; each next about 150 s on, in its nearest quiet, else at the mark */
  assert.deepEqual(pieces, [[0, 58.5], [58.5, 205.5], [205.5, 349.6], [349.6, 500.5], [500.5, 600]]);
  /* a short take is one piece, and one a little over a minute too */
  assert.deepEqual(pieceEdges(40), [[0, 40]]);
  assert.deepEqual(pieceEdges(85), [[0, 85]]);
  assert.deepEqual(pieceEdges(100), [[0, 60], [60, 100]]);
});

test('lengths are said as a clock', () => {
  assert.equal(clock(1180.9), '19:41');
  assert.equal(clock(65), '1:05');
  assert.equal(clock(3725), '1:02:05');
});
