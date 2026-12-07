import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Film } from '@promptcut/film/page';
import { styleOnly } from './style-only.ts';

/* A look put on by Auto Cut (its clips' grade and its state changed, nothing else) is drawn in place: the picture is not
   loaded again. Anything else about the clips is a new film to draw. */
const film = (clip: object, more: object[] = []): Film => ({ stage: { w: 1920, h: 1080 }, tracks: [{ clips: [{ id: 'a', src: 'a.mp4', at: 0, time: [0, 4], ...clip }, ...more] }] } as unknown as Film);

test('only the clips\' style and attributes changed: in place', () => {
  const before = film({ style: '--pc-lut: url(looks/luts/autocut-aaa.cube)', attrs: { 'data-promptcut-state': 'one' } });
  assert.equal(styleOnly(before, film({ style: '--pc-lut: url(looks/luts/autocut-bbb.cube)', attrs: { 'data-promptcut-state': 'two' } })), true);
  assert.equal(styleOnly(before, film({})), true, 'the look taken off');
});

test('a clip moved, trimmed, swapped or added, or a track changed: not in place', () => {
  const before = film({ style: '--pc-lut: url(x.cube)' });
  assert.equal(styleOnly(before, film({ style: '--pc-lut: url(y.cube)', time: [0, 3] })), false);
  assert.equal(styleOnly(before, film({ style: '--pc-lut: url(y.cube)', at: 1 })), false);
  assert.equal(styleOnly(before, film({ style: '--pc-lut: url(x.cube)', src: 'b.mp4' })), false);
  assert.equal(styleOnly(before, film({ style: '--pc-lut: url(x.cube)' }, [{ id: 'b', src: 'b.mp4', at: 4 }])), false);
  assert.equal(styleOnly(before, { ...before, tracks: [{ ...before.tracks[0]!, muted: true }] } as Film), false);
});
