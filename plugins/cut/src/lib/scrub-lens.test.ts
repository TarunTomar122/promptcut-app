import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frameAt, frameMs } from '@promptcut/film/page';
import {
  clipSourceMs, fineTrimDeltaMs, FINE_TRIM_PX_PER_FRAME, frameRequestMs, LENS_MARGIN, LENS_OFFSET, LENS_W, lensFrames,
  lensPlacement, lensSize, lensTimecode, sourceFrameMs,
} from './scrub-lens.ts';

test('the timecode reads m:ss.ff, frames counted within their second', () => {
  assert.equal(lensTimecode(0, 30), '0:00.00');
  assert.equal(lensTimecode(frameMs(132, 30), 30), '0:04.12');
  assert.equal(lensTimecode(frameMs(29, 30), 30), '0:00.29');
  assert.equal(lensTimecode(65_000, 25), '1:05.00');
  assert.equal(lensTimecode(3_723_040, 25), '1:02:03.01');
  /* 29.97: second 17's first frame starts 17 ms after 17 s, and reads :00 */
  assert.equal(lensTimecode(frameMs(510, 29.97), 29.97), '0:17.00');
  assert.equal(lensTimecode(frameMs(509, 29.97), 29.97), '0:16.29');
});

test('a scrub shows the one frame under the pointer, on the frame grid', () => {
  const [only, ...rest] = lensFrames('scrub', 4410, 30);
  assert.equal(rest.length, 0);
  assert.equal(only!.role, 'at');
  assert.equal(frameAt(only!.ms, 30), 132);
});

test('trimming a start: the frame left out, the new first frame, the one after', () => {
  const frames = lensFrames('trim-start', frameMs(132, 30), 30);
  assert.deepEqual(frames.map((f) => [frameAt(f.ms, 30), f.role]), [[131, 'cut'], [132, 'at'], [133, 'kept']]);
  /* at the film's start nothing is before it to leave out */
  assert.deepEqual(lensFrames('trim-start', 0, 30).map((f) => [frameAt(f.ms, 30), f.role]), [[0, 'kept'], [0, 'at'], [1, 'kept']]);
});

test('trimming an end: the clip ends before the edge frame, so its last frame is the one before', () => {
  const frames = lensFrames('trim-end', frameMs(132, 30), 30);
  assert.deepEqual(frames.map((f) => [frameAt(f.ms, 30), f.role]), [[130, 'kept'], [131, 'at'], [132, 'cut']]);
});

test('the lens size follows the film shape; a trim adds the strip of three', () => {
  const wide = lensSize(16 / 9, false);
  assert.equal(wide.pictureH, 113);
  const trim = lensSize(16 / 9, true);
  assert.equal(trim.h - wide.h, trim.cellH + 4);
  assert.ok(trim.cellW * 3 + 8 <= LENS_W);
  /* a broken shape falls back to 16:9, an extreme one is held to 1:4..4:1 */
  assert.equal(lensSize(Number.NaN, false).pictureH, 113);
  assert.equal(lensSize(100, false).pictureH, 50);
});

test('the lens sits centred above the pointer', () => {
  const p = lensPlacement({ x: 600, y: 500, w: 208, h: 160, viewW: 1200, viewH: 800 });
  assert.deepEqual(p, { left: 600 - 104, top: 500 - LENS_OFFSET - 160, below: false });
});

test('near the left and right edges the lens slides to stay inside the window', () => {
  assert.equal(lensPlacement({ x: 10, y: 500, w: 208, h: 160, viewW: 1200, viewH: 800 }).left, LENS_MARGIN);
  assert.equal(lensPlacement({ x: 1195, y: 500, w: 208, h: 160, viewW: 1200, viewH: 800 }).left, 1200 - LENS_MARGIN - 208);
  /* narrower than the lens: its left edge shows */
  assert.equal(lensPlacement({ x: 50, y: 500, w: 208, h: 160, viewW: 150, viewH: 800 }).left, LENS_MARGIN);
});

test('with no room above the pointer the lens goes below it', () => {
  const p = lensPlacement({ x: 600, y: 100, w: 208, h: 160, viewW: 1200, viewH: 800 });
  assert.deepEqual(p, { left: 496, top: 100 + LENS_OFFSET, below: true });
  /* no room either way: the roomier side, held inside the window */
  const tight = lensPlacement({ x: 600, y: 120, w: 208, h: 160, viewW: 1200, viewH: 250 });
  assert.equal(tight.below, true);
  assert.equal(tight.top, 250 - LENS_MARGIN - 160);
  const tightLow = lensPlacement({ x: 600, y: 150, w: 208, h: 160, viewW: 1200, viewH: 250 });
  assert.equal(tightLow.below, false);
  assert.equal(tightLow.top, LENS_MARGIN);
});

test('⇧ trimming steps the edge one frame per FINE_TRIM_PX_PER_FRAME, always on the grid', () => {
  const edgeMs = frameMs(100, 30);
  const at = (x: number, anchorDeltaMs = 0) => frameAt(edgeMs + fineTrimDeltaMs({ edgeMs, anchorDeltaMs, anchorX: 500, x, fps: 30 }), 30);
  assert.equal(at(500), 100);
  assert.equal(at(500 + FINE_TRIM_PX_PER_FRAME), 101);
  assert.equal(at(500 + 3 * FINE_TRIM_PX_PER_FRAME + 2), 103);
  assert.equal(at(500 - 2 * FINE_TRIM_PX_PER_FRAME), 98);
  /* ⇧ pressed after a coarse drag of 1.234 s: frames count from where the edge was, snapped to the grid */
  assert.equal(at(500, 1234), 137);
  assert.equal(at(500 + FINE_TRIM_PX_PER_FRAME, 1234), 138);
  /* the delta lands exactly on a frame (no float drift after many steps) */
  const d = fineTrimDeltaMs({ edgeMs, anchorDeltaMs: 0, anchorX: 0, x: 400 * FINE_TRIM_PX_PER_FRAME, fps: 29.97 });
  assert.equal(edgeMs + d, frameMs(frameAt(edgeMs, 29.97) + 400, 29.97));
});

test('a clip source time follows its in point, speed and direction, past its edges', () => {
  const clip = { startMs: 1000, endMs: 3000, inMs: 500 };
  assert.equal(clipSourceMs(clip, 1000), 500);
  assert.equal(clipSourceMs(clip, 900), 400);
  assert.equal(clipSourceMs({ ...clip, speed: 2 }, 1500), 1500);
  assert.equal(clipSourceMs({ ...clip, reverse: true }, 2999), 501);
  assert.equal(clipSourceMs(clip, 0), 0);
});

test('the frame asked for is the floor of its time, so a seek to the first frame at or after it lands on it', () => {
  assert.equal(frameRequestMs(frameMs(2, 30)), 66);
  assert.equal(frameRequestMs(frameMs(3, 30)), 100);
  assert.equal(frameRequestMs(99.99999999), 100);
  assert.equal(frameRequestMs(-3), 0);
});

/** The ms asked of the frame server for a clip at a timeline frame: the timeline at `timelineFps`, the file at `fileFps`. */
const asked = (clip: Parameters<typeof clipSourceMs>[0], timelineFrame: number, timelineFps: number, fileFps: number | null) =>
  frameRequestMs(sourceFrameMs(clipSourceMs(clip, frameMs(timelineFrame, timelineFps)), fileFps));

test('a 25 fps file on a 30 fps timeline: the file frame on screen, not the next one', () => {
  const clip = { startMs: 0, endMs: 4000 };
  /* timeline frame 1 is 33.3 ms: the file's frame 0 (0–40 ms) is on screen, though the file's frame 1 starts at 40 */
  assert.equal(asked(clip, 1, 30, 25), 0);
  /* timeline frame 2, 66.7 ms: file frame 1 (40–80 ms) */
  assert.equal(asked(clip, 2, 30, 25), 40);
  assert.equal(asked(clip, 3, 30, 25), 80);
  /* every timeline frame of a second, against the file frame whose interval holds it */
  for (let k = 0; k < 30; k += 1) {
    const at = frameMs(k, 30);
    assert.equal(asked(clip, k, 30, 25), Math.floor((at * 25) / 1000 + 1e-6) * 40, `timeline frame ${k}`);
  }
});

test('a clip at 0.75×: timeline frames fall between the file frames, and the one begun shows', () => {
  const clip = { startMs: 0, endMs: 4000, speed: 0.75 };
  /* timeline frame 1 → 25 ms of the file: frame 0 still (frame 1 starts at 33.3) */
  assert.equal(asked(clip, 1, 30, 30), 0);
  assert.equal(asked(clip, 2, 30, 30), 33);
  assert.equal(asked(clip, 3, 30, 30), 66);
  assert.equal(asked(clip, 4, 30, 30), 100);
  /* from an in point: frame 0 of the clip is the file's frame 15 at 500 ms */
  assert.equal(asked({ ...clip, startMs: 1000, inMs: 500 }, 30, 30, 30), 500);
});

test('the file grid: NTSC rates, float error, no rate', () => {
  assert.equal(sourceFrameMs(40, 25), 40);
  assert.equal(sourceFrameMs(39.9999999, 25), 40);
  assert.equal(sourceFrameMs(39.9, 25), 0);
  /* 29.97 as probed: frame 1 starts at 33.367 ms */
  assert.equal(frameRequestMs(sourceFrameMs(33.4, 29.97)), 33);
  assert.equal(sourceFrameMs(33.3, 29.97), 0);
  assert.equal(sourceFrameMs(-5, 25), 0);
  /* a page: any moment */
  assert.equal(sourceFrameMs(123.4, null), 123.4);
});
