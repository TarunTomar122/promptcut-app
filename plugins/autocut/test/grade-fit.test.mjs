import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compile, parseCube } from 'promptcut/color';
import { lookStyle } from '../layers.mjs';
import { backgroundMixer, faceLift, fitBalance, fitLook, fittedCube, frameColours, H, lab, measureTake, mixer, prepare, scope, SKIN_LINE, takeColours, W } from '../grade-fit.mjs';

const WALL = [0.8, 0.69, 0.55], SKIN = [0.6, 0.455, 0.385], SHIRT = [0.15, 0.18, 0.25];
/** A talking head: a warm wall, a face in `box`, a dark shirt below it. */
function frame(box = [0.4, 0.2, 0.6, 0.6]) {
  const rgb = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const fx = x / W, fy = y / H;
    const c = fx > box[0] && fx < box[2] && fy > box[1] && fy < box[3] ? SKIN : fy > box[3] && fx > 0.25 && fx < 0.75 ? SHIRT : WALL;
    rgb.set(c.map((v) => Math.round(v * 255)), (y * W + x) * 3);
  }
  return rgb;
}
const near = (a, b, d = 0.01) => a.every((v, i) => Math.abs(v - b[i]) <= d);
const identity = (c, out) => { out[0] = c[0]; out[1] = c[1]; out[2] = c[2]; return out; };
/* a warm look: red up, blue down in the mids */
const warm = (c, out) => { out[0] = Math.min(1, c[0] * 1.08); out[1] = c[1]; out[2] = c[2] * 0.86; return out; };
const through = (grade, c, { temp, tint }) => {
  const lin = c.map((v) => v ** 2.2), y = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  const g = [lin[0] * 2 ** temp, lin[1] * 2 ** -tint, lin[2] * 2 ** -temp];
  const k = y / (0.2126 * g[0] + 0.7152 * g[1] + 0.0722 * g[2]);
  return grade(g.map((v) => Math.min(1, (v * k) ** (1 / 2.2))), [0, 0, 0]);
};

test('a frame gives the skin of its face and the neutral of its room, away from the person', () => {
  const colours = frameColours(frame(), [0.4, 0.2, 0.6, 0.6]);
  assert.ok(colours.skin.length >= 12 && colours.skin.every((c) => near(c, SKIN)));
  assert.ok(near(colours.neutral, WALL));
  /* no face: no skin, the room still read */
  const none = frameColours(frame(), null);
  assert.equal(none.skin, null);
  const take = takeColours([colours, none]);
  assert.ok(near(take.neutral, WALL) && take.skin.length === colours.skin.length);
});

test('a warm room is cooled under a neutral look, the face kept on the skin-tone line', () => {
  const take = { skin: [SKIN], neutral: WALL };
  const fit = fitBalance(identity, take);
  assert.ok(fit.temp < -0.05, JSON.stringify(fit));
  const wall = lab(through(identity, WALL, fit)), before = lab(WALL);
  assert.ok(wall[2] < before[2] - 2.5, `wall b* ${before[2]} → ${wall[2]}`);
  assert.ok(Math.abs(scope(through(identity, SKIN, fit)).hue - SKIN_LINE) <= 2.6);
});

test('a face lit cooler than its room is not turned grey to cool the room', () => {
  /* a face already at the cool edge of the skin-tone line, a tungsten wall behind it */
  const cool = [0.55, 0.43, 0.39];
  assert.ok(scope(cool).hue < SKIN_LINE - 1);
  const fit = fitBalance(identity, { skin: [cool], neutral: [0.82, 0.68, 0.5] });
  const face = through(identity, cool, fit);
  assert.ok(scope(face).hue >= SKIN_LINE - 2.6, `face hue ${scope(face).hue}`);
  const c0 = Math.hypot(...lab(cool).slice(1)), c1 = Math.hypot(...lab(face).slice(1));
  assert.ok(c1 >= c0 * 0.97, `face chroma ${c0} → ${c1}`);
});

test('a warm look on a warm room adds only the warmth the room lacks', () => {
  const take = { skin: [SKIN], neutral: WALL };
  const plain = lab(warm(WALL, [0, 0, 0]))[2];
  const fitted = lab(through(warm, WALL, fitBalance(warm, take)))[2];
  assert.ok(plain > 30 && fitted < plain - 10, `wall b* plain ${plain}, fitted ${fitted}`);
});

test('a dark face is lifted toward its skin type\'s brightness, at most half a stop; a bright one is not', () => {
  const dark = [0.42, 0.31, 0.26], lift = faceLift({ skin: [dark] });
  assert.ok(lift > 0);
  const lifted = prepare(dark, { lift }, [0, 0, 0]), y = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  assert.ok(y(lifted) > y(dark) && (y(lifted) / y(dark)) ** 2.2 <= 2 ** 0.5 + 1e-6);
  /* hue kept, highlights held */
  assert.ok(Math.abs(scope(lifted).hue - scope(dark).hue) < 0.5);
  assert.ok(Math.abs(y(prepare([0.97, 0.97, 0.97], { lift }, [0, 0, 0])) - 0.97) < 0.005);
  assert.equal(faceLift({ skin: [[0.85, 0.7, 0.62]] }), 0);
  assert.equal(faceLift({ skin: null }), 0);
});

test('a warm look is lowered from the strength asked until the room stays below b* 16', () => {
  const size = 9, rows = [];
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    const c = [r, g, b].map((v) => v / (size - 1));
    rows.push([Math.min(1, c[0] * 1.15), c[1], c[2] * 0.72].map((v) => v.toFixed(6)).join(' '));
  }
  const cube = fittedCube(fitLook(parseCube(`LUT_3D_SIZE ${size}\n${rows.join('\n')}\n`), 0.9, { skin: [SKIN], neutral: WALL }));
  const strength = Number(/strength (\d+)%/.exec(cube)[1]);
  assert.ok(strength < 90 && strength >= 20, cube.split('\n')[0]);
});

test('the fitted look is a 33-point cube; nothing to fit gives none (the look is mixed as ever)', () => {
  const size = 3, rows = [];
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) rows.push([r, g, b].map((v) => (v / 2).toFixed(6)).join(' '));
  const ops = parseCube(`LUT_3D_SIZE ${size}\n${rows.join('\n')}\n`);
  const cube = fittedCube(fitLook(ops, 0.9, { skin: [SKIN], neutral: WALL }));
  assert.match(cube, /^TITLE "Promptcut Look \(fitted: strength 90%, temp -[\d.]+, tint -?[\d.]+, lift [\d.]+\)"\nLUT_3D_SIZE 33\n/);
  assert.equal(cube.trim().split('\n').length, 2 + 33 ** 3);
  assert.equal(fittedCube(fitLook(ops, 0.9, { skin: null, neutral: null })), null);
});

test('a screen recording is measured as one and its look is not fitted', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'grade-fit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'slides.mp4');
  const boxes = [[40, 40, 400, 50], [40, 130, 260, 30], [40, 190, 300, 30], [460, 40, 140, 280]].map(([x, y, w, h]) => `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=0x2050a0:t=fill`).join(',');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=0xf4f4f4:s=640x360:d=3:r=10,${boxes}`, '-pix_fmt', 'yuv420p', '-y', file]);
  const take = await measureTake(file);
  assert.deepEqual(take, { interface: true });
  assert.equal(fittedCube(fitLook(parseCube('LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n'), 0.9, take)), null);
});

test('the background behind a face is changed before the look for the room alone, and set back; none without a face and a room, nor when the room needs no more than the face', () => {
  const size = 9, rows = [];
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) rows.push([r, g, b].map((v) => (v / (size - 1)).toFixed(6)).join(' '));
  const ops = parseCube(`LUT_3D_SIZE ${size}\n${rows.join('\n')}\n`);
  /* the matrix: no change of balance keeps a grey grey, only darker; a warmer one makes it warmer */
  const grey = (m) => [0, 1, 2].map((i) => 0.5 * (m[i * 3] + m[i * 3 + 1] + m[i * 3 + 2]));
  const plain = grey(mixer(0, 0)), warmer = grey(mixer(0.2, 0));
  assert.ok(Math.max(...plain) - Math.min(...plain) < 0.002 && plain[0] < 0.5, `${plain}`);
  assert.ok(warmer[0] > warmer[2] + 0.02, `${warmer}`);
  /* a face lit cool in a warm room: the person's grade can't cool the wall far without greying the face */
  const take = { skin: [[0.55, 0.43, 0.39]], neutral: [0.82, 0.68, 0.5] };
  const fit = fitLook(ops, 0.9, take), behind = backgroundMixer(fit, take);
  assert.equal(behind.length, 9);
  const person = (c) => fit.at(fit.s)(prepare(c, fit, [0, 0, 0]), [0, 0, 0]);
  const apply = (c) => [0, 1, 2].map((i) => Math.min(1, behind[i * 3] * c[0] + behind[i * 3 + 1] * c[1] + behind[i * 3 + 2] * c[2]));
  const wall = lab(person(apply(take.neutral))), wallAsPerson = lab(person(take.neutral));
  assert.ok(wall[2] < wallAsPerson[2] - 3, `wall b*: ${wallAsPerson[2]} as the person's, ${wall[2]} as the background's`);
  assert.ok(wall[0] < wallAsPerson[0] - 1, `set back: L* ${wallAsPerson[0]} → ${wall[0]}`);
  assert.equal(backgroundMixer(fit, { skin: null, neutral: take.neutral }), null);
  /* a face and a room lit alike: one look, no matte */
  const alike = { skin: [SKIN], neutral: [0.7, 0.7, 0.7] };
  assert.equal(backgroundMixer(fitLook(ops, 0.9, alike), alike), null);
});

test('face color asked for, its matte not made: one look, and the person told; a look alone never asks for a matte', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-grade-one-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const text = `LUT_3D_SIZE 2\n${[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${r} ${g} ${b}`))).join('\n')}\n`, said = [];
  let asked = 0;
  const take = { key: 'take', skin: [[0.55, 0.43, 0.39]], neutral: [0.82, 0.68, 0.5], matte: async () => { asked++; return null; } };
  const look = { text, ops: parseCube(text), key: 'plain' };
  const plain = await lookStyle(root, '', { path: 'looks/plain.cube', strength: 90 }, look, take, (message) => said.push(message));
  assert.equal(asked, 0, 'no matte for a look');
  assert.deepEqual(said, []);
  const style = await lookStyle(root, '', { path: 'looks/plain.cube', strength: 90, faceColor: true }, look, take, (message) => said.push(message));
  assert.equal(asked, 1);
  assert.equal(style, plain, 'one look, as without face color');
  assert.match(said.join(), /No person was found/);
});
