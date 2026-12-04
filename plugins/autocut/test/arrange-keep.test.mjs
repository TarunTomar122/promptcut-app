import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ARRANGE_TRACK, ARRANGED, withArrangement } from '../arrange.mjs';

const placedClip = (id, src, extra = {}) => ({ id, src, at: 2, time: [0, 3], style: 'object-fit: cover',
  attrs: { [ARRANGED]: JSON.stringify({ at: 2, time: [0, 3] }), 'data-sound-role': 'music' }, ...extra });

test('arranging again keeps a shot the person touched (graded) and never places its file twice; an untouched one is placed anew', () => {
  const graded = placedClip('a', 'assets/desk.mp4', { style: 'object-fit: cover; filter: url(#warm)' });
  const balanced = placedClip('b', 'assets/coffee.mp4', { volume: 0.2 });
  balanced.attrs = { ...balanced.attrs, 'data-sound-mix': '1:0.2', 'data-audio-gain': '{"auto-duck":[[0,1],[3,0.5]]}' };
  const value = { tracks: [{ clips: [graded, balanced], attrs: { [ARRANGE_TRACK]: '1' } }] };
  const next = withArrangement(value, [
    { path: 'assets/desk.mp4', at: 5, from: 0, length: 2 },
    { path: 'assets/coffee.mp4', at: 8, from: 0, length: 2 },
  ]);
  const clips = next.tracks.flatMap((t) => t.clips);
  assert.equal(clips.filter((c) => c.src === 'assets/desk.mp4').length, 1, 'the graded shot is theirs, its file not placed again');
  assert.equal(clips.find((c) => c.src === 'assets/desk.mp4').id, 'a');
  /* the balance's level and dip are not the person's touch: that shot is placed anew */
  assert.deepEqual(clips.filter((c) => c.src === 'assets/coffee.mp4').map((c) => c.at), [8]);
});
