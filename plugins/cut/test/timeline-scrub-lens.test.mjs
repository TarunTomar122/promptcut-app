import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { filmHtml } from '@promptcut/film';
import { openProject } from 'promptcut/kernel/server/projects';
import { startStudio } from 'promptcut/server';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const FPS = 30;
const FRAMES = 120;

/**
 * A video whose every frame says which it is: the pattern's counter shows the frame's number (a pattern made one a
 * second, played 30 a second), and the 40 × 40 corner is a color the number is read back from (three digits base 8,
 * 32 apart: a JPEG of an H.264 frame stays well inside that).
 */
function numberedVideo(dir) {
  const corner = (k) => `if(lt(X,40)*lt(Y,40),${k},`;
  const digit = (div) => `mod(floor(N/${div}),8)*32+16`;
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=320x180:rate=1:duration=${FRAMES}`, join(dir, 'f%04d.png')]);
  execFileSync('ffmpeg', ['-v', 'error', '-framerate', String(FPS), '-start_number', '1', '-i', join(dir, 'f%04d.png'),
    '-vf', `format=rgb24,geq=r='${corner(digit(1))}r(X,Y))':g='${corner(digit(8))}g(X,Y))':b='${corner(digit(64))}b(X,Y))'`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', join(dir, 'clip.mp4')]);
}

test('the scrub lens shows the exact frames at a trimmed edge, follows ⇧ frame steps and hides on release', { timeout: 120_000, skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'pc-scrub-lens-'));
  const names = ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR'];
  const saved = new Map(names.map((name) => [`PROMPTCUT_${name}`, process.env[`PROMPTCUT_${name}`]]));
  for (const name of names) process.env[`PROMPTCUT_${name}`] = join(scratch, name.toLowerCase());
  let studio, browser;
  try {
    const root = join(process.env.PROMPTCUT_LIBRARY, 'Lens');
    await mkdir(join(root, '.frames'), { recursive: true });
    numberedVideo(join(root, '.frames'));
    execFileSync('mv', [join(root, '.frames', 'clip.mp4'), join(root, 'clip.mp4')]);
    await rm(join(root, '.frames'), { recursive: true, force: true });
    const path = join(root, 'film.html');
    const original = filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [{ id: 'a', src: 'clip.mp4', time: [0, 3] }] }] });
    await writeFile(path, original);
    const project = await openProject(root);
    studio = await startStudio({ port: 0, openBrowser: () => {}, editorDir: process.env.PROMPTCUT_TEST_EDITOR_DIR });
    browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader'] });
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, locale: 'en-US', reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(15_000);
    await page.addInitScript(() => {
      localStorage.setItem('promptcut.language', 'en');
      localStorage.setItem('promptcut.timeline.snap', '0');
      localStorage.setItem('promptcut.timeline.mainTrackMagnet', '0');
    });
    await page.goto(`${studio.origin}/projects/${project.id}?key=${studio.key}`);
    const clip = page.locator('[data-block-id][data-block-kind="video"]').first();
    await clip.waitFor({ timeout: 60_000 });
    await clip.click({ position: { x: 30, y: 8 } });
    const box = await clip.boundingBox();
    const y = box.y + box.height / 2;
    /* the clip's end handle: the trim edge under the pointer just inside its right side */
    let x = box.x + box.width - 1;
    for (let dx = -1; dx <= 6; dx += 1) {
      const edge = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-trim]')?.getAttribute('data-trim'), { x: box.x + box.width - dx, y });
      if (edge === 'end') { x = box.x + box.width - dx; break; }
    }
    const lens = page.locator('[data-scrub-lens]');
    const layout = async () => page.evaluate(() => {
      const r = document.querySelector('[data-block-id]')?.closest('.tl-scroll, [data-timeline], main')?.getBoundingClientRect();
      return r ? [r.x, r.y, r.width, r.height].map(Math.round).join(',') : '';
    });
    const before = await layout();
    assert.equal(await page.locator('[data-scrub-lens]').count(), 0, 'no lens before a drag');

    /* the frame a lens picture shows, read from its corner */
    const frameOf = (selector) => page.evaluate(async (selector) => {
      const img = document.querySelector(selector);
      if (!img) return null;
      await img.decode().catch(() => {});
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const at = Math.round(img.naturalWidth * (16 / 320));
      const [r, gr, b] = g.getImageData(at, at, 1, 1).data;
      const digit = (v) => Math.max(0, Math.min(7, Math.round((v - 16) / 32)));
      return digit(r) + 8 * digit(gr) + 64 * digit(b);
    }, selector);
    const settled = async () => {
      await page.waitForSelector('[data-scrub-lens][data-lens-rested] img[data-lens-picture="main"][data-lens-src="exact"]');
      await page.waitForFunction(() => [...document.querySelectorAll('[data-scrub-lens] img[data-lens-picture^="cell-"]')].every((i) => i.dataset.lensSrc === 'exact' && i.complete));
      const ms = Number(await lens.getAttribute('data-lens-ms'));
      return { frame: Math.round((ms * FPS) / 1000), time: await lens.locator('[data-lens-time]').textContent() };
    };

    /* an end pulled in by 200 px (out of the scroller's auto-scroll band at its right): the lens shows the clip's new last frame, the one before it and the first left out */
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 200, y, { steps: 10 });
    await lens.waitFor();
    assert.equal(await lens.getAttribute('data-scrub-lens'), 'trim-end');
    const first = await settled();
    assert.ok(first.frame > 30 && first.frame < 85, `a frame the edge was pulled in to (${first.frame})`);
    assert.equal(await frameOf('[data-scrub-lens] img[data-lens-picture="main"]'), first.frame, 'the big picture is the exact frame');
    assert.deepEqual(await Promise.all([0, 1, 2].map((i) => frameOf(`[data-scrub-lens] img[data-lens-picture="cell-${i}"]`))),
      [first.frame - 1, first.frame, first.frame + 1], 'the strip: before, at, and the first frame cut away');
    assert.deepEqual(await page.locator('[data-lens-cell]').evaluateAll((els) => els.map((e) => e.dataset.lensCell)), ['kept', 'at', 'cut']);
    const s = Math.floor(first.frame / FPS);
    assert.equal(first.time, `0:${String(s).padStart(2, '0')}.${String(first.frame - s * FPS).padStart(2, '0')}`);
    const style = await lens.evaluate((el) => ({ position: getComputedStyle(el).position, events: getComputedStyle(el).pointerEvents }));
    assert.deepEqual(style, { position: 'fixed', events: 'none' }, 'out of the flow, taking no pointer');
    const lensBox = await lens.boundingBox();
    assert.ok(lensBox.y + lensBox.height <= y, 'above the pointer');
    assert.equal(await layout(), before, 'nothing on the page moved for it');
    if (process.env.LENS_SHOTS) await lens.screenshot({ path: join(process.env.LENS_SHOTS, 'lens-trim-end.png') });
    if (process.env.LENS_SHOTS) await page.screenshot({ path: join(process.env.LENS_SHOTS, 'lens-trim-page.png') });

    /* ⇧: one frame for every 8 px from here */
    await page.keyboard.down('Shift');
    await page.mouse.move(x - 200 - 8 * 3, y, { steps: 6 });
    await page.waitForFunction((want) => Math.round(Number(document.querySelector('[data-scrub-lens]')?.getAttribute('data-lens-ms')) * 30 / 1000) === want, first.frame - 3);
    assert.equal(await lens.locator('text=Frame by frame').count(), 1, 'the lens says the edge steps by frames');
    const stepped = await settled();
    assert.equal(stepped.frame, first.frame - 3);
    assert.equal(await frameOf('[data-scrub-lens] img[data-lens-picture="main"]'), first.frame - 3);
    if (process.env.LENS_SHOTS) await lens.screenshot({ path: join(process.env.LENS_SHOTS, 'lens-fine.png') });
    await page.keyboard.up('Shift');

    await page.mouse.up();
    await page.waitForSelector('[data-scrub-lens]', { state: 'detached' });
    assert.equal(await page.locator('[data-scrub-lens]').count(), 0, 'gone on release');

    /* the playhead dragged: the frame under it */
    await page.waitForFunction(() => document.querySelector('[data-scrub-lens]') == null);
    const knob = page.locator('span:has(> svg[viewBox="0 0 12 17"])').first();
    const k = await knob.boundingBox();
    await page.mouse.move(k.x + k.width / 2, k.y + k.height / 2);
    await page.mouse.down();
    await page.mouse.move(k.x + k.width / 2 + 120, k.y + k.height / 2, { steps: 10 });
    await lens.waitFor();
    assert.equal(await lens.getAttribute('data-scrub-lens'), 'scrub');
    await page.waitForSelector('[data-scrub-lens][data-lens-rested] img[data-lens-picture="main"][data-lens-src="exact"]');
    const scrubFrame = Math.round((Number(await lens.getAttribute('data-lens-ms')) * FPS) / 1000);
    assert.equal(await frameOf('[data-scrub-lens] img[data-lens-picture="main"]'), scrubFrame);
    assert.equal(await page.locator('[data-lens-cell]').count(), 0, 'a scrub has no strip');
    const below = await lens.boundingBox();
    assert.ok(below.y >= 8 && below.x >= 8, 'kept inside the window near its top');
    if (process.env.LENS_SHOTS) await lens.screenshot({ path: join(process.env.LENS_SHOTS, 'lens-scrub.png') });
    await page.mouse.up();
    await page.waitForSelector('[data-scrub-lens]', { state: 'detached' });

    assert.deepEqual(errors, []);
    await page.close();
  } finally {
    await browser?.close();
    await studio?.close();
    for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
