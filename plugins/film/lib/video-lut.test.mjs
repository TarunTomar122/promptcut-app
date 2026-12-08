import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { sampleBaked } from 'promptcut/color';
import { serve } from './host.mjs';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

/** A .cube of `n` points a side, each point's colour `at(r, g, b)` (0–1), red fastest. */
const cube = (n, at) => {
  const rows = [];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) rows.push(at(r / (n - 1), g / (n - 1), b / (n - 1)).map((v) => v.toFixed(6)).join(' '));
  return `LUT_3D_SIZE ${n}\n${rows.join('\n')}\n`;
};
const CUBES = {
  /* only white set: tetrahedral gives mid grey 0.5, a trilinear lookup 0.125 */
  'white.cube': cube(2, (r, g, b) => (r && g && b ? [1, 1, 1] : [0, 0, 0])),
  /* curved and crossed, on few points: where the two ways of looking up differ most */
  'curve.cube': cube(5, (r, g, b) => [r * r, Math.sqrt(g), 0.6 * b + 0.4 * r * g]),
  'cross.cube': cube(17, (r, g, b) => [0.8 * b + 0.2 * g, 0.9 * r * r + 0.1, Math.min(1, 0.3 + 0.7 * g * b)]),
};

/* the colours looked up: a grey ramp, and others spread over the cube (fixed, so a failure is the same each run) */
const PIXELS = (() => {
  const out = [];
  for (let v = 0; v <= 255; v += 15) out.push([v, v, v]);
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) % 256;
  for (let i = 0; i < 120; i++) out.push([next(), next(), next()]);
  return out;
})();

test('a .cube drawn live is looked up on its own points as ffmpeg\'s lut3d does (tetrahedral): the same colours within a code, in the page and in JS', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 90_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pc-video-lut-'));
  for (const [name, text] of Object.entries(CUBES)) writeFileSync(join(root, name), text);
  writeFileSync(join(root, 'test.html'), '<!doctype html><body></body>');
  const site = await serve(root);
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader'] });
  t.after(async () => { await browser.close(); await site.close(); rmSync(root, { recursive: true, force: true }); });
  const page = await browser.newPage();
  await page.goto(`${site.url}/test.html`);
  const input = Buffer.from(PIXELS.flat());
  writeFileSync(join(root, 'in.rgb'), input);
  for (const name of Object.keys(CUBES)) {
    /* ffmpeg, as a graded copy and an export grade (seekable.mjs) */
    const want = execFileSync('ffmpeg', ['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${PIXELS.length}x1`, '-i', join(root, 'in.rgb'),
      '-vf', `lut3d=file=${join(root, name)}:interp=tetrahedral`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
    /* the page: the worker's LUT for the file, drawn by the shader over a picture of those colours */
    const { size, data, got } = await page.evaluate(async ([name, pixels]) => {
      const { drawVideoLut, largestLut } = await import('/__film/video-lut.mjs');
      const worker = new Worker('/__film/color/live-worker.mjs', { type: 'module' });
      const lut = await new Promise((done) => { worker.onmessage = ({ data }) => done(data); worker.postMessage({ id: 1, files: [new URL(name, location.href).href], exact: largestLut() }); });
      worker.terminate();
      const picture = Object.assign(document.createElement('canvas'), { width: pixels.length, height: 1 });
      const image = new ImageData(pixels.length, 1);
      pixels.forEach((p, i) => image.data.set([...p, 255], i * 4));
      /** @type {CanvasRenderingContext2D} */ (picture.getContext('2d')).putImageData(image, 0, 0);
      /* a canvas in a video's place: what drawVideoLut reads of one */
      Object.assign(picture, { readyState: 4, videoWidth: pixels.length, videoHeight: 1, currentTime: 0 });
      document.body.append(picture);
      const c = { el: picture, id: name, shown: true };
      if (!drawVideoLut(c, { size: lut.size, data: lut.data, key: name })) return { size: lut.size, data: [...lut.data], got: null };
      const own = /** @type {HTMLCanvasElement} */ (document.querySelector(`canvas[data-film-lut="${name}"]`));
      const out = /** @type {CanvasRenderingContext2D} */ (own.getContext('2d')).getImageData(0, 0, pixels.length, 1).data;
      return { size: lut.size, data: [...lut.data], got: [...out].filter((_, i) => i % 4 !== 3) };
    }, [name, PIXELS]);
    assert.ok(got, `${name}: drawn`);
    assert.equal(size, Number(/LUT_3D_SIZE (\d+)/.exec(CUBES[name])[1]), `${name}: its own grid, not baked`);
    const far = (list) => Math.max(...list.map((v, i) => Math.abs(v - want[i])));
    /* ffmpeg truncates to a code, the page rounds: a code apart at most */
    assert.ok(far(got) <= 1, `${name}: the page ${far(got)} codes from ffmpeg (${got.slice(0, 12)} | ${[...want.subarray(0, 12)]})`);
    const js = PIXELS.flatMap((p) => { const out = [0, 0, 0]; sampleBaked({ size, lut: Float32Array.from(data), shaper: null }, p[0] / 255, p[1] / 255, p[2] / 255, out); return out.map((v) => Math.min(255, Math.max(0, v * 255))); });
    assert.ok(far(js) <= 1, `${name}: JS ${far(js)} codes from ffmpeg`);
  }
  /* the case that showed it: mid grey through a LUT with only white set is mid grey, not an eighth of it */
  const grey = PIXELS.findIndex((p) => p[0] === 135);
  const mid = execFileSync('ffmpeg', ['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${PIXELS.length}x1`, '-i', join(root, 'in.rgb'),
    '-vf', `lut3d=file=${join(root, 'white.cube')}:interp=tetrahedral`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])[grey * 3];
  assert.ok(Math.abs(mid - 135) <= 1, `ffmpeg: ${mid}`);
});

test('a grade written again under the same name is drawn with its new points; a picture held is the graded one on screen, not the video without its grade', { timeout: 60_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pc-video-lut-'));
  writeFileSync(join(root, 'test.html'), '<!doctype html><body></body>');
  const site = await serve(root);
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader'] });
  t.after(async () => { await browser.close(); await site.close(); rmSync(root, { recursive: true, force: true }); });
  const page = await browser.newPage();
  await page.goto(`${site.url}/test.html`);
  const got = await page.evaluate(async () => {
    const { drawVideoLut, holdVideoLut } = await import('/__film/video-lut.mjs');
    /* a mid grey picture, in a video's place */
    const picture = Object.assign(document.createElement('canvas'), { width: 4, height: 4 });
    const ink = /** @type {CanvasRenderingContext2D} */ (picture.getContext('2d'));
    ink.fillStyle = 'rgb(128,128,128)';
    ink.fillRect(0, 0, 4, 4);
    Object.assign(picture, { readyState: 4, videoWidth: 4, videoHeight: 4, currentTime: 0 });
    picture.style.visibility = 'visible';
    document.body.append(picture);
    const c = { el: picture, id: 'clip', shown: true };
    /* 2 points a side, every point one colour: the whole picture comes out that colour */
    const flat = (r, g, b) => ({ size: 2, data: Float32Array.from({ length: 24 }, (_, i) => [r, g, b][i % 3]), key: 'of=a.mp4&lut=looks/shot.ctf' });
    const shown = () => {
      const own = /** @type {HTMLCanvasElement} */ (document.querySelector('canvas[data-film-lut="clip"]'));
      return [.../** @type {CanvasRenderingContext2D} */ (own.getContext('2d')).getImageData(1, 1, 1, 1).data].slice(0, 3);
    };
    const out = {};
    drawVideoLut(c, flat(1, 0, 0));
    out.first = shown();
    /* the file changed in place: the same name, other points */
    drawVideoLut(c, flat(0, 0, 1));
    out.again = shown();
    /* held a while after it was drawn (paused, it is drawn once): still the graded picture */
    await new Promise((done) => setTimeout(done, 400));
    out.held = holdVideoLut(c) && shown();
    return out;
  });
  assert.deepEqual(got.first, [255, 0, 0]);
  assert.deepEqual(got.again, [0, 0, 255], 'the LUT given under the same name is the one drawn');
  assert.deepEqual(got.held, [0, 0, 255], 'held as graded, not the grey of the video itself');
});
