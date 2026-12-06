import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  arrowHead, ARROW_HEAD_DEG, boxOf, contentRect, frameScale, markedFrameName, markKept, markPath, paintMarks, scaleMark,
  strokePath, thinPoints, timeWords, toFramePoint, type Mark, type MarkPainter,
} from './frame-marks.ts';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);
const nearPoint = (a: { x: number; y: number }, b: { x: number; y: number }, eps = 1e-6) => { near(a.x, b.x, eps); near(a.y, b.y, eps); };

test('a frame of the viewer\'s own shape fills it; another shape is fitted whole, with bars', () => {
  assert.deepEqual(contentRect({ w: 960, h: 540 }, { w: 1920, h: 1080 }), { x: 0, y: 0, w: 960, h: 540 });
  /* a 16:9 frame in a square box: bars above and below */
  assert.deepEqual(contentRect({ w: 600, h: 600 }, { w: 1920, h: 1080 }), { x: 0, y: 131.25, w: 600, h: 337.5 });
  /* a 9:16 frame in a 16:9 box: bars left and right */
  assert.deepEqual(contentRect({ w: 1600, h: 900 }, { w: 1080, h: 1920 }), { x: 546.875, y: 0, w: 506.25, h: 900 });
  assert.deepEqual(contentRect({ w: 0, h: 600 }, { w: 1920, h: 1080 }), { x: 0, y: 0, w: 0, h: 0 });
});

test('a point on the viewer is the same place on the full-size frame, bars and all', () => {
  const frame = { w: 1920, h: 1080 };
  /* no bars: the viewer at half size */
  nearPoint(toFramePoint({ x: 480, y: 270 }, { w: 960, h: 540 }, frame), { x: 960, y: 540 });
  nearPoint(toFramePoint({ x: 0, y: 0 }, { w: 960, h: 540 }, frame), { x: 0, y: 0 });
  nearPoint(toFramePoint({ x: 960, y: 540 }, { w: 960, h: 540 }, frame), { x: 1920, y: 1080 });
  /* a square viewer: the picture starts 131.25 px down; its top left and middle */
  const square = { w: 600, h: 600 };
  nearPoint(toFramePoint({ x: 0, y: 131.25 }, square, frame), { x: 0, y: 0 });
  nearPoint(toFramePoint({ x: 300, y: 300 }, square, frame), { x: 960, y: 540 });
  nearPoint(toFramePoint({ x: 150, y: 131.25 + 337.5 / 4 }, square, frame), { x: 480, y: 270 });
  /* on the bars: onto the frame's edge */
  nearPoint(toFramePoint({ x: 300, y: 10 }, square, frame), { x: 960, y: 0 });
  nearPoint(toFramePoint({ x: 700, y: 590 }, square, frame), { x: 1920, y: 1080 });
  /* a portrait frame in a wide viewer: the bars are at the sides */
  nearPoint(toFramePoint({ x: 546.875 + 506.25, y: 450 }, { w: 1600, h: 900 }, { w: 1080, h: 1920 }), { x: 1080, y: 960 });
  /* frame pixels per screen pixel */
  near(frameScale({ w: 960, h: 540 }, frame), 2);
  near(frameScale(square, frame), 3.2);
});

test('a box is its two corners either way round', () => {
  assert.deepEqual(boxOf({ x: 50, y: 80 }, { x: 10, y: 20 }), { x: 10, y: 20, w: 40, h: 60 });
  assert.equal(markPath({ tool: 'box', a: { x: 50, y: 80 }, b: { x: 10, y: 20 }, width: 3 }), 'M10 20H50V80H10Z');
});

test('an arrow\'s head is at its point, its two sides at the same angle either side of the shaft', () => {
  const a = { x: 0, y: 0 }, b = { x: 100, y: 0 };
  const head = arrowHead(a, b, 4)!;
  const side = 4 * 4.5;
  const turn = (ARROW_HEAD_DEG * Math.PI) / 180;
  nearPoint(head[0], { x: 100 - side * Math.cos(turn), y: -side * Math.sin(turn) });
  nearPoint(head[1], { x: 100 - side * Math.cos(turn), y: side * Math.sin(turn) });
  /* the sides are as long as each other, and point back along the shaft whatever its direction */
  const diag = arrowHead({ x: 10, y: 10 }, { x: 70, y: 90 }, 2)!;
  near(Math.hypot(diag[0].x - 70, diag[0].y - 90), 9);
  near(Math.hypot(diag[1].x - 70, diag[1].y - 90), 9);
  assert.ok(diag[0].y < 90 && diag[1].y < 90, 'behind the point');
  /* a short arrow's head is at most half of it; none without a length */
  const short = arrowHead({ x: 0, y: 0 }, { x: 10, y: 0 }, 4)!;
  near(Math.hypot(short[0].x - 10, short[0].y), 5);
  assert.equal(arrowHead(b, b, 4), null);
  /* the path: the shaft, then the head through the point */
  assert.match(markPath({ tool: 'arrow', a, b, width: 4 }), /^M0 0L100 0M[\d.]+ -[\d.]+L100 0L[\d.]+ [\d.]+$/);
});

test('a hand-drawn line: smooth through the middles of its points, from its first to its last', () => {
  assert.equal(strokePath([]), '');
  assert.equal(strokePath([{ x: 5, y: 6 }]), 'M5 6L5 6', 'a dot');
  assert.equal(strokePath([{ x: 0, y: 0 }, { x: 10, y: 0 }]), 'M0 0L10 0');
  assert.equal(strokePath([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 10 }]), 'M0 0Q10 0 10 5Q10 10 15 10L20 10');
  assert.equal(strokePath([{ x: 0.123, y: 1.987 }, { x: 2, y: 2 }]), 'M0.12 1.99L2 2', 'two decimals');
  /* points too close to the last are dropped; the last one is always kept */
  const pts = [{ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 2, y: 0 }, { x: 2.4, y: 0 }];
  assert.deepEqual(thinPoints(pts, 1.5), [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2.4, y: 0 }]);
  assert.deepEqual(thinPoints([{ x: 1, y: 1 }], 1.5), [{ x: 1, y: 1 }]);
});

test('a click is not a mark; a line of one point is', () => {
  assert.equal(markKept({ tool: 'box', a: { x: 0, y: 0 }, b: { x: 2, y: 2 }, width: 3 }, 8), false);
  assert.equal(markKept({ tool: 'arrow', a: { x: 0, y: 0 }, b: { x: 30, y: 0 }, width: 3 }, 8), true);
  assert.equal(markKept({ tool: 'pen', points: [{ x: 3, y: 3 }], width: 3 }, 8), true);
  assert.equal(markKept({ tool: 'pen', points: [], width: 3 }, 8), false);
});

test('marks scale with the frame they are drawn on, widths too', () => {
  assert.deepEqual(scaleMark({ tool: 'box', a: { x: 10, y: 20 }, b: { x: 30, y: 40 }, width: 3 }, 0.5), { tool: 'box', a: { x: 5, y: 10 }, b: { x: 15, y: 20 }, width: 1.5 });
  assert.deepEqual(scaleMark({ tool: 'pen', points: [{ x: 2, y: 4 }], width: 2 }, 2), { tool: 'pen', points: [{ x: 4, y: 8 }], width: 4 });
});

test('painting: each mark its path at its width, in the one color, round ends', () => {
  const calls: string[] = [];
  const ctx = {
    strokeStyle: '', lineWidth: 0, lineCap: 'butt', lineJoin: 'miter',
    save() { calls.push('save'); }, restore() { calls.push('restore'); },
    stroke(path: unknown) { calls.push(`stroke ${(path as { d: string }).d} w=${ctx.lineWidth} ${ctx.strokeStyle} ${ctx.lineCap} ${ctx.lineJoin}`); },
  } as MarkPainter & { strokeStyle: string };
  const marks: Mark[] = [
    { tool: 'box', a: { x: 10, y: 10 }, b: { x: 50, y: 30 }, width: 4 },
    { tool: 'pen', points: [{ x: 0, y: 0 }, { x: 8, y: 8 }], width: 2 },
  ];
  paintMarks(ctx, marks, '#f0b27a', 0.5, (d) => ({ d }) as unknown as Path2D);
  assert.deepEqual(calls, ['save', 'stroke M5 5H25V15H5Z w=2 #f0b27a round round', 'stroke M0 0L4 4 w=1 #f0b27a round round', 'restore']);
});

test('the moment in words and in the file\'s name', () => {
  assert.equal(timeWords(134_000), '2:14');
  assert.equal(timeWords(134_460), '2:14.5');
  assert.equal(timeWords(5_040), '0:05');
  assert.equal(timeWords(0), '0:00');
  assert.equal(timeWords(3_734_000), '1:02:14');
  assert.equal(timeWords(59_960), '1:00', 'rounded up into the next minute');
  assert.equal(markedFrameName(134_460), 'frame-2m14.5s.png');
  assert.equal(markedFrameName(5_000), 'frame-0m5s.png');
});
