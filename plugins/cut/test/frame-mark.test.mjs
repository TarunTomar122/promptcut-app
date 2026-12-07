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
/* screenshots of each step, when asked for (a folder) */
const SHOTS = process.env.PROMPTCUT_TEST_SHOTS || null;

test('a paused frame marked with a box goes to the chat as a picture of the frame\'s size, the box where it was drawn', { timeout: 180_000, skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'pc-frame-mark-'));
  const names = ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS'];
  const saved = new Map(names.map((name) => [`PROMPTCUT_${name}`, process.env[`PROMPTCUT_${name}`]]));
  for (const name of names) process.env[`PROMPTCUT_${name}`] = join(scratch, name.toLowerCase());
  let studio, browser;
  try {
    const root = join(process.env.PROMPTCUT_LIBRARY, 'Marks');
    await mkdir(join(root, 'assets'), { recursive: true });
    /* a film bigger than the viewer shows it: the marks must land in the frame's own pixels */
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=25:duration=4', '-pix_fmt', 'yuv420p', join(root, 'assets', 'clip.mp4')]);
    await writeFile(join(root, 'film.html'), filmHtml({ stage: { w: 1280, h: 720 }, tracks: [{ clips: [{ id: 'clip', src: 'assets/clip.mp4', time: [0, 4] }] }] }));
    const filmBefore = await readFile(join(root, 'film.html'), 'utf8');
    const project = await openProject(root);
    studio = await startStudio({ port: 0, openBrowser: () => {} });
    browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-US', reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    /* the app's chat: what it is handed is kept to look at */
    await page.addInitScript(() => {
      window.attached = [];
      window.captured = [];
      /* the app's picture of the screen: a plain 640×360 one, and each rect it was asked for */
      const capture = async (rect) => {
        window.captured.push(rect);
        const canvas = document.createElement('canvas');
        canvas.width = 640; canvas.height = 360;
        canvas.getContext('2d').fillRect(0, 0, 640, 360);
        return canvas.toDataURL('image/png');
      };
      window.promptcutHost = { version: 1, refer: () => {}, capture, attach: (request) => window.attached.push(request) };
    });
    await page.goto(`${studio.origin}/projects/${project.id}?key=${studio.key}`);
    const shot = async (name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) }); };

    /* paused: the pen is on the picture */
    const start = page.locator('[data-frame-mark-start]');
    await start.waitFor({ state: 'visible', timeout: 60_000 });
    /* a moment into the film: the playhead a second on (→ steps a frame) */
    await page.locator('[data-viewer-pane]').first().click({ position: { x: 5, y: 5 } }).catch(() => {});
    for (let i = 0; i < 25; i += 1) await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('[data-viewer-timecode] [data-timecode="frames"]')?.textContent?.startsWith('00:00:01:00'), null, { timeout: 10_000 });
    await shot('1-paused-pen');

    /* Esc leaves Mark, and so does playing */
    await start.click();
    const layer = page.locator('[data-frame-mark]');
    await layer.waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });
    await start.click();
    await layer.waitFor({ state: 'visible' });
    await page.locator('[data-viewer-play]').click();
    await layer.waitFor({ state: 'detached' });
    assert.equal(await start.count(), 0, 'no pen while playing');
    await page.locator('[data-viewer-play]').click();
    await start.waitFor({ state: 'visible' });
    /* back on the second the test marks */
    await page.keyboard.press('Home').catch(() => {});
    await page.waitForFunction(() => document.querySelector('[data-viewer-timecode] [data-timecode="frames"]')?.textContent?.startsWith('00:00:00:00'), null, { timeout: 10_000 });
    for (let i = 0; i < 25; i += 1) await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('[data-viewer-timecode] [data-timecode="frames"]')?.textContent?.startsWith('00:00:01:00'), null, { timeout: 10_000 });

    await start.click();
    await layer.waitFor({ state: 'visible' });
    const r = await layer.boundingBox();
    assert.ok(r && r.width > 100, 'the layer covers the picture');
    /* the picture fills the layer (its own shape): a quarter in from each side is a quarter of the frame */
    const at = (fx, fy) => ({ x: r.x + r.width * fx, y: r.y + r.height * fy });
    const drag = async (from, to) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      for (let i = 1; i <= 8; i += 1) await page.mouse.move(from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8);
      await page.mouse.up();
    };
    /* an arrow, then a line by hand, both taken back: undo, then clear */
    await page.locator('[data-frame-mark-tool="arrow"]').click();
    await drag(at(0.1, 0.9), at(0.2, 0.8));
    await page.locator('[data-frame-mark-tool="pen"]').click();
    await drag(at(0.8, 0.1), at(0.9, 0.2));
    assert.equal(await layer.locator('[data-frame-marks] path').count(), 2);
    await page.locator('[data-frame-mark-undo]').click();
    assert.equal(await layer.locator('[data-frame-marks] path').count(), 1);
    await page.locator('[data-frame-mark-clear]').click();
    assert.equal(await layer.locator('[data-frame-marks] path').count(), 0);
    /* a click is not a box */
    await page.locator('[data-frame-mark-tool="box"]').click();
    await page.mouse.click(at(0.5, 0.5).x, at(0.5, 0.5).y);
    assert.equal(await layer.locator('[data-frame-marks] path').count(), 0);
    /* the box: a quarter in from each side */
    await drag(at(0.25, 0.25), at(0.75, 0.75));
    assert.equal(await layer.locator('[data-frame-marks] path').count(), 1);
    await shot('2-box-drawn');
    await page.locator('[data-frame-mark-send]').click();
    await page.waitForFunction(() => window.attached.length === 1, null, { timeout: 30_000 });
    await layer.waitFor({ state: 'detached' });

    /* what the chat was handed: one PNG named for its moment, the moment's words after it */
    const sent = await page.evaluate(async () => {
      const request = window.attached[0];
      const file = request.files[0];
      const bitmap = await createImageBitmap(new Blob([file.bytes], { type: file.type }));
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      const px = (x, y) => [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)];
      /* the marker's color as the page has it (the dark theme's dawn) */
      const probe = document.createElement('div');
      probe.dataset.theme = 'dark';
      document.body.append(probe);
      const dawn = getComputedStyle(probe).getPropertyValue('--dawn').trim();
      probe.remove();
      return {
        name: file.name, type: file.type, text: request.text, w: bitmap.width, h: bitmap.height, dawn,
        /* on the box's four sides, and inside and outside it */
        left: px(320, 360), right: px(960, 360), top: px(640, 180), bottom: px(640, 540),
        inside: px(500, 300), outside: px(150, 360), corner: px(330, 190),
      };
    });
    assert.equal(sent.name, 'frame-0m1s.png');
    assert.equal(sent.type, 'image/png');
    assert.equal(sent.text, 'at 0:01 ');
    assert.deepEqual([sent.w, sent.h], [1280, 720], 'the frame at the film\'s own size');
    const hex = sent.dawn.replace('#', '');
    const dawn = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const isDawn = (rgb) => rgb.every((v, i) => Math.abs(v - dawn[i]) <= 6);
    for (const side of ['left', 'right', 'top', 'bottom']) assert.ok(isDawn(sent[side]), `the box's ${side} side is at the same place in the frame: ${sent[side]}`);
    for (const off of ['inside', 'outside', 'corner']) assert.ok(!isDawn(sent[off]), `nothing drawn ${off} the box: ${sent[off]}`);
    await shot('3-sent');
    /* the picture itself, as the chat was handed it */
    if (SHOTS) await writeFile(join(SHOTS, '4-sent-frame.png'), Buffer.from(await page.evaluate(() => [...new Uint8Array(window.attached[0].files[0].bytes)])));

    /* ── a send that no longer counts hands nothing over ── */
    const drawBox = async () => {
      await start.click();
      await layer.waitFor({ state: 'visible' });
      await drag(at(0.25, 0.25), at(0.75, 0.75));
      assert.equal(await layer.locator('[data-frame-marks] path').count(), 1);
    };
    /* the frame's drawing held until the test lets it go (then failing), so what happens meanwhile is in its hands */
    let release = () => {};
    const hold = async (route) => { await new Promise((done) => { release = done; }); await route.abort().catch(() => {}); };
    const fail = (route) => route.abort().catch(() => {});
    const PEEK = (url) => url.pathname.endsWith('/covers/peek');
    const THUMB = (url) => url.pathname.endsWith('/media') && url.searchParams.get('what') === 'frame';
    const counts = () => page.evaluate(() => ({ attached: window.attached.length, captured: window.captured.length }));
    await page.evaluate(() => { window.attached = []; window.captured = []; });

    /* Esc while the frame is drawn: Mark is left, the drawing's request stopped, nothing handed to the chat */
    await page.route(PEEK, hold);
    await page.route(THUMB, fail);
    await drawBox();
    const aborted = page.waitForEvent('requestfailed', { predicate: (r) => r.url().includes('/covers/peek'), timeout: 10_000 });
    await page.locator('[data-frame-mark-send]').click();
    await page.waitForFunction(() => document.querySelector('[data-frame-mark-send]')?.getAttribute('aria-busy') === 'true');
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });
    await aborted;
    release();
    await page.waitForTimeout(800);
    assert.deepEqual(await counts(), { attached: 0, captured: 0 }, 'a send left by Esc hands nothing over and takes no picture');

    /* the playhead moved while the frame is drawn and both ways of drawing it fail: the screen (now another frame) is
       not taken, nothing is handed over */
    await drawBox();
    await page.locator('[data-frame-mark-send]').click();
    await page.waitForFunction(() => document.querySelector('[data-frame-mark-send]')?.getAttribute('aria-busy') === 'true');
    await page.keyboard.press('ArrowRight');
    await layer.waitFor({ state: 'detached' });
    release();
    await page.waitForTimeout(800);
    assert.deepEqual(await counts(), { attached: 0, captured: 0 }, 'no capture of a frame the marks are not of');
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(() => document.querySelector('[data-viewer-timecode] [data-timecode="frames"]')?.textContent?.startsWith('00:00:01:00'), null, { timeout: 10_000 });

    /* both fail and nothing moved: the screen is taken (the last way), the marks scaled to its size */
    await page.unroute(PEEK);
    await page.route(PEEK, fail);
    await drawBox();
    await page.locator('[data-frame-mark-send]').click();
    await page.waitForFunction(() => window.attached.length === 1, null, { timeout: 15_000 });
    assert.equal((await counts()).captured, 1);
    const fallback = await page.evaluate(async () => {
      const bitmap = await createImageBitmap(new Blob([window.attached[0].files[0].bytes], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      return { w: bitmap.width, h: bitmap.height, edge: [...ctx.getImageData(160, 180, 1, 1).data.slice(0, 3)], inside: [...ctx.getImageData(320, 180, 1, 1).data.slice(0, 3)] };
    });
    assert.deepEqual([fallback.w, fallback.h], [640, 360]);
    assert.ok(isDawn(fallback.edge), `the box's side at half the scale: ${fallback.edge}`);
    assert.deepEqual(fallback.inside, [0, 0, 0]);
    await page.unrouteAll({ behavior: 'ignoreErrors' });

    /* ── the viewer made inert (the cover design over the edit): Mark ends ── */
    await drawBox();
    await page.evaluate(() => document.querySelector('[data-viewer-pane]').setAttribute('inert', ''));
    await layer.waitFor({ state: 'detached' });
    await page.evaluate(() => document.querySelector('[data-viewer-pane]').removeAttribute('inert'));

    /* ── keys pressed outside the viewer are not Mark's ── */
    await drawBox();
    await page.evaluate(() => {
      const outside = document.createElement('div');
      outside.id = 'outside-viewer'; outside.tabIndex = 0;
      document.body.append(outside);
      outside.focus();
    });
    for (const key of ['Delete', 'Backspace', 'Meta+z', 'Escape']) await page.keyboard.press(key);
    assert.equal(await layer.count(), 1, 'Esc outside the viewer leaves Mark on');
    assert.equal(await layer.locator('[data-frame-marks] path').count(), 1, 'nor are the marks taken back');
    await page.evaluate(() => { document.getElementById('outside-viewer').remove(); document.activeElement?.blur?.(); });
    await page.keyboard.press('Delete');
    assert.equal(await layer.locator('[data-frame-marks] path').count(), 0, 'with nothing focused, Delete takes the mark back');
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });

    /* nothing written in the film */
    assert.equal(await readFile(join(root, 'film.html'), 'utf8'), filmBefore);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await studio?.close();
    for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await rm(scratch, { recursive: true, force: true });
  }
});
