import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampTrackHeight, fillTrackHeights, ownTrackHeight, sizeOf, trackHeightsOf, withTrackHeight, MAIN_TRACK_H, OVERLAY_TRACK_H, TRACK_FILL_MAX, TRACK_MAX_H, TRACK_MIN_H, TRACK_SIZES } from './track-heights.ts';

const tracks = (...ids: string[][]) => ids.map((clips) => ({ clips: clips.map((id) => ({ id })) }));

test('a height stays with its track when tracks move', () => {
  const before = tracks(['title'], ['a', 'b'], ['vo']);
  const saved = withTrackHeight([], before, [1], 90);
  assert.deepEqual(saved, [{ height: 90, index: 1, clips: ['a', 'b'] }]);
  /* a track opened on top: the footage track is now third */
  const after = tracks(['new'], ['title'], ['a', 'b'], ['vo']);
  assert.deepEqual([...trackHeightsOf(saved, after)], [[2, 90]]);
});

test('setting several tracks, and back to the timeline\'s own height', () => {
  const now = tracks(['a'], ['b'], ['c']);
  let saved = withTrackHeight([], now, [0, 2], 36);
  assert.deepEqual([...trackHeightsOf(saved, now)].sort(), [[0, 36], [2, 36]]);
  saved = withTrackHeight(saved, now, [0], null);
  assert.deepEqual([...trackHeightsOf(saved, now)], [[2, 36]]);
});

test('heights are kept between the least and the most a track can be', () => {
  assert.equal(clampTrackHeight(4), TRACK_MIN_H);
  assert.equal(clampTrackHeight(999), TRACK_MAX_H);
  assert.equal(clampTrackHeight(60.4), 60);
  assert.equal(sizeOf(TRACK_SIZES.medium.visual, 'visual'), 'medium');
  assert.equal(sizeOf(30, 'audio'), 'small');
  assert.equal(sizeOf(57, 'visual'), null);
});

test('a track of the film is taller than one of things laid over it', () => {
  assert.equal(ownTrackHeight({ kind: 'visual', main: true }), MAIN_TRACK_H);
  assert.equal(ownTrackHeight({ kind: 'visual', main: true, overlay: true }), OVERLAY_TRACK_H);
  const visualHeight = ownTrackHeight({ kind: 'visual' });
  assert.ok(OVERLAY_TRACK_H < visualHeight && visualHeight < MAIN_TRACK_H);
});

test('the timeline\'s own sizes: the main track 72 px, a sound track 56, each size taller than the one before', () => {
  assert.equal(ownTrackHeight({ kind: 'visual', main: true }), 72);
  assert.equal(ownTrackHeight({ kind: 'audio' }), 56);
  /* the timeline's own rows don't grow past their own height (an empty band under the pictures) */
  assert.equal(TRACK_FILL_MAX.main, MAIN_TRACK_H);
  for (const kind of ['visual', 'audio'] as const) {
    assert.ok(TRACK_SIZES.small[kind] < TRACK_SIZES.medium[kind] && TRACK_SIZES.medium[kind] < TRACK_SIZES.large[kind]);
    assert.ok(TRACK_SIZES.large[kind] <= TRACK_MAX_H && TRACK_SIZES.small[kind] >= TRACK_MIN_H);
  }
});

test('room below the last row goes to the rows that may grow, by their height, up to their most', () => {
  const rows = [
    { height: 28, max: null },
    { height: 84, max: 132 },
    { height: 64, max: 96 },
  ];
  const filled = fillTrackHeights(rows, 60);
  assert.equal(filled[0], 28, 'a captions row keeps its height');
  assert.equal(filled.reduce((a, b) => a + b, 0), 28 + 84 + 64 + 60, 'all the room is used');
  assert.ok(filled[1]! - 84 > filled[2]! - 64, 'the taller row takes more');
  /* more room than they can take: each stops at its most, the rest stays empty */
  assert.deepEqual(fillTrackHeights(rows, 1000), [28, 132, 96]);
  /* one at its most already: the other takes it all */
  assert.deepEqual(fillTrackHeights([{ height: 132, max: 132 }, { height: 64, max: 96 }], 20), [132, 84]);
  assert.deepEqual(fillTrackHeights(rows, -40), [28, 84, 64]);
});
