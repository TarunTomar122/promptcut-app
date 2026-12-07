import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { filmHtml } from '@promptcut/film';
import { openProject } from 'promptcut/kernel/server/projects';
import { startStudio } from 'promptcut/server';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const FPS = 30;

/**
 * A video whose every frame says which it is: the pattern's counter shows the frame's number (a pattern made one a
 * second, played `fps` a second), and the 40 × 40 corner is a color the number is read back from (three digits base
 * 8, 32 apart: a JPEG of an H.264 frame stays well inside that).
 */
async function numberedVideo(root, name, fps, frames) {
  const dir = join(root, `.frames-${name}`);
  await mkdir(dir, { recursive: true });
  const corner = (k) => `if(lt(X,40)*lt(Y,40),${k},`;
  const digit = (div) => `mod(floor(N/${div}),8)*32+16`;
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=320x180:rate=1:duration=${frames}`, join(dir, 'f%04d.png')]);
  execFileSync('ffmpeg', ['-v', 'error', '-framerate', String(fps), '-start_number', '1', '-i', join(dir, 'f%04d.png'),
    '-vf', `format=rgb24,geq=r='${corner(digit(1))}r(X,Y))':g='${corner(digit(8))}g(X,Y))':b='${corner(digit(64))}b(X,Y))'`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', String(fps), join(dir, name)]);
  await rename(join(dir, name), join(root, name));
  await rm(dir, { recursive: true, force: true });
}

/** A Studio of its own on a free port, a project made of `film`, and a headless page open on it. */
async function withEditor(name, make, run) {
  const scratch = await mkdtemp(join(tmpdir(), 'pc-scrub-lens-'));
  const names = ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR'];
  const saved = new Map(names.map((n) => [`PROMPTCUT_${n}`, process.env[`PROMPTCUT_${n}`]]));
  for (const n of names) process.env[`PROMPTCUT_${n}`] = join(scratch, n.toLowerCase());
  let studio, browser;
  try {
    const root = join(process.env.PROMPTCUT_LIBRARY, name);
    await mkdir(root, { recursive: true });
    await writeFile(join(root, 'film.html'), filmHtml(await make(root)));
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
    await page.locator('[data-block-id][data-block-kind="video"]').first().waitFor({ timeout: 60_000 });
    await run(page, lensHelpers(page));
    assert.deepEqual(errors, []);
    await page.close();
  } finally {
    await browser?.close();
    await studio?.close();
    for (const [n, value] of saved) { if (value === undefined) delete process.env[n]; else process.env[n] = value; }
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function lensHelpers(page) {
  const lens = page.locator('[data-scrub-lens]');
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
  /* rested, and every picture the exact one: the film time it shows and its timecode */
  const settled = async () => {
    await page.waitForSelector('[data-scrub-lens][data-lens-rested] img[data-lens-picture="main"][data-lens-src="exact"]');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-scrub-lens] [data-lens-frame^="cell-"]')].every((f) => f.querySelector('img[data-lens-src="exact"]')?.complete));
    const ms = Number(await lens.getAttribute('data-lens-ms'));
    return { ms, frame: Math.round((ms * FPS) / 1000), time: await lens.locator('[data-lens-time]').textContent() };
  };
  const knob = async () => {
    /* the playhead's own grab area, centred on its line (its time flag beside it scrubs too) */
    const k = await page.locator('[data-playhead-grab]').first().boundingBox();
    return { x: k.x + k.width / 2, y: k.y + k.height / 2 };
  };
  const seekValue = () => page.locator('[role="slider"][aria-label="Drag the playhead"]').getAttribute('aria-valuenow');
  const gone = () => page.waitForSelector('[data-scrub-lens]', { state: 'detached' });
  return { lens, frameOf, settled, knob, seekValue, gone };
}

test('the scrub lens: exact frames at a trimmed edge, ⇧ frame steps, gone on release; empty over a gap; Esc and blur end it', { timeout: 240_000, skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
  await withEditor('Lens', async (root) => {
    await numberedVideo(root, 'clip.mp4', FPS, 150);
    /* a gap from 3 s to 4 s */
    return { stage: { w: 320, h: 180 }, tracks: [{ clips: [{ id: 'a', src: 'clip.mp4', time: [0, 3] }, { id: 'b', src: 'clip.mp4', at: 4, time: [4, 5] }] }] };
  }, async (page, { lens, frameOf, settled, knob, seekValue, gone }) => {
    const clip = page.locator('[data-block-id][data-block-kind="video"]').first();
    await clip.click({ position: { x: 30, y: 8 } });
    const box = await clip.boundingBox();
    const y = box.y + box.height / 2;
    /* the clip's end handle: the trim edge under the pointer just inside its right side */
    let x = box.x + box.width - 1;
    for (let dx = -1; dx <= 6; dx += 1) {
      const edge = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-trim]')?.getAttribute('data-trim'), { x: box.x + box.width - dx, y });
      if (edge === 'end') { x = box.x + box.width - dx; break; }
    }
    const layout = async () => page.evaluate(() => {
      const r = document.querySelector('[data-block-id]')?.closest('.tl-scroll, [data-timeline], main')?.getBoundingClientRect();
      return r ? [r.x, r.y, r.width, r.height].map(Math.round).join(',') : '';
    });
    const before = await layout();
    assert.equal(await lens.count(), 0, 'no lens before a drag');

    /* an end pulled in by 150 px: the lens shows the clip's new last frame, the one before it and the first left out */
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 150, y, { steps: 10 });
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
    assert.ok((await lens.boundingBox()).y + (await lens.boundingBox()).height <= y, 'above the pointer');
    assert.equal(await layout(), before, 'nothing on the page moved for it');
    if (process.env.LENS_SHOTS) await lens.screenshot({ path: join(process.env.LENS_SHOTS, 'lens-trim-end.png') });

    /* ⇧: one frame for every 8 px from here */
    await page.keyboard.down('Shift');
    await page.mouse.move(x - 150 - 8 * 3, y, { steps: 6 });
    await page.waitForFunction((want) => Math.round(Number(document.querySelector('[data-scrub-lens]')?.getAttribute('data-lens-ms')) * 30 / 1000) === want, first.frame - 3);
    assert.equal(await lens.locator('text=Frame by frame').count(), 1, 'the lens says the edge steps by frames');
    const stepped = await settled();
    assert.equal(stepped.frame, first.frame - 3);
    assert.equal(await frameOf('[data-scrub-lens] img[data-lens-picture="main"]'), first.frame - 3);
    if (process.env.LENS_SHOTS) await lens.screenshot({ path: join(process.env.LENS_SHOTS, 'lens-fine.png') });
    await page.keyboard.up('Shift');
    await page.mouse.up();
    await gone();

    /* the playhead dragged into a clip shows its frame; on into the gap, no picture (not the clip's last) */
    const a = await page.locator('[data-block-kind="video"]').nth(0).boundingBox();
    const b = await page.locator('[data-block-kind="video"]').nth(1).boundingBox();
    let k = await knob();
    await page.mouse.move(k.x, k.y);
    await page.mouse.down();
    await page.mouse.move(a.x + a.width / 2, k.y, { steps: 10 });
    await lens.waitFor();
    assert.equal(await lens.getAttribute('data-scrub-lens'), 'scrub');
    const inClip = await settled();
    assert.equal(await frameOf('[data-scrub-lens] img[data-lens-picture="main"]'), inClip.frame);
    assert.equal(await page.locator('[data-lens-cell]').count(), 0, 'a scrub has no strip');
    if (process.env.LENS_SHOTS) await lens.screenshot({ path: join(process.env.LENS_SHOTS, 'lens-scrub.png') });
    await page.mouse.move((a.x + a.width + b.x) / 2, k.y, { steps: 6 });
    await page.waitForSelector('[data-scrub-lens] [data-lens-frame="main"][data-lens-state="empty"]');
    assert.equal(await page.locator('[data-scrub-lens] [data-lens-picture]').count(), 0, 'no picture over the gap');
    if (process.env.LENS_SHOTS) await lens.screenshot({ path: join(process.env.LENS_SHOTS, 'lens-gap.png') });
    await page.mouse.up();
    await gone();

    /* Esc during a playhead drag: the lens goes and the playhead is back where it was */
    const was = await seekValue();
    k = await knob();
    await page.mouse.move(k.x, k.y);
    await page.mouse.down();
    await page.mouse.move(k.x + 150, k.y, { steps: 8 });
    await lens.waitFor();
    await page.keyboard.press('Escape');
    await gone();
    await page.waitForFunction((was) => document.querySelector('[role="slider"][aria-label="Drag the playhead"]')?.getAttribute('aria-valuenow') === was, was);
    await page.mouse.move(k.x + 250, k.y, { steps: 4 });
    await page.mouse.up();
    assert.equal(await lens.count(), 0, 'moving on after Esc brings nothing back');
    assert.equal(await seekValue(), was, 'and moves no playhead');

    /* a range pulled on the ruler: the lens, then Esc ends it marking nothing; the window losing focus ends it too */
    const ruler = await page.locator('[role="slider"][aria-label="Drag the playhead"]').boundingBox();
    const ry = ruler.y + ruler.height / 2;
    for (const end of ['Escape', 'blur']) {
      await page.mouse.move(a.x + 40, ry);
      await page.mouse.down();
      await page.mouse.move(a.x + 260, ry, { steps: 8 });
      await lens.waitFor();
      assert.equal(await page.locator('[data-timeline-range]').count(), 1, 'the range being pulled is drawn');
      if (end === 'Escape') await page.keyboard.press('Escape');
      else await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      await gone();
      await page.mouse.move(a.x + 300, ry, { steps: 4 });
      await page.mouse.up();
      assert.equal(await lens.count(), 0, `after ${end} the lens stays gone`);
      assert.equal(await page.locator('[data-timeline-range]').count(), 0, `after ${end} no range is marked`);
    }

    /* a frame still on its way when the lens is let go of is aborted, not left decoding: the frame server is held so
       the request is surely pending, then the drag ends */
    await page.route('**/media?what=frame*', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      await route.continue().catch(() => {});
    });
    /* what the page's frame fetches end with, read in the page */
    await page.evaluate(() => {
      const own = window.fetch;
      window.__frameEnds = [];
      window.__frameStarts = 0;
      window.fetch = (url, options) => (String(url).includes('what=frame') && (window.__frameStarts += 1), own(url, options)).then((res) => { if (String(url).includes('what=frame')) window.__frameEnds.push('done'); return res; },
        (e) => { if (String(url).includes('what=frame')) window.__frameEnds.push(e.name); throw e; });
    });
    k = await knob();
    await page.mouse.move(k.x, k.y);
    await page.mouse.down();
    /* a frame not asked for before (each picture fetched is kept) */
    await page.mouse.move(b.x + b.width * 0.37, k.y, { steps: 6 });
    await lens.waitFor();
    /* rested: the lens's own fetch of the exact frame is on its way (held by the route) */
    await page.waitForFunction(() => window.__frameStarts > 0);
    await page.mouse.up();
    await gone();
    await page.waitForFunction(() => window.__frameEnds.length > 0, null, { timeout: 2000 });
    const ends = await page.evaluate(() => window.__frameEnds);
    assert.ok(ends.every((e) => e === 'AbortError'), `the pending frame was aborted at once, not waited for (${JSON.stringify(ends)})`);
    await page.unroute('**/media?what=frame*');
  });
});

test('the lens shows the frame of the file on screen: a 25 fps file and a 0.75× clip on a 30 fps timeline', { timeout: 240_000, skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
  await withEditor('Rates', async (root) => {
    await numberedVideo(root, 'first.mp4', 30, 30);
    await numberedVideo(root, 'pal.mp4', 25, 60);
    await numberedVideo(root, 'slow.mp4', 30, 60);
    /* the first footage sets the timeline's rate: 30. Then 2 s of the 25 fps file, then 1.5 s of a 30 fps file at 0.75× (2 s) */
    return { stage: { w: 320, h: 180 }, tracks: [{ clips: [
      { id: 'first', src: 'first.mp4', time: [0, 1] },
      { id: 'pal', src: 'pal.mp4', at: 1, time: [0, 2] },
      { id: 'slow', src: 'slow.mp4', at: 3, time: [0, 1.5], speed: 0.75 },
    ] }] };
  }, async (page, { lens, frameOf, settled, knob }) => {
    const clips = page.locator('[data-block-kind="video"]');
    const pal = await clips.nth(1).boundingBox();
    const slow = await clips.nth(2).boundingBox();
    const k = await knob();
    /* what the file shows at a timeline time: the frame whose interval holds the source time there */
    const fileFrame = (filmMs, clip) => Math.floor((((filmMs - clip.atMs) * clip.speed) * clip.fps) / 1000 + 1e-6);
    const checked = [];
    await page.mouse.move(k.x, k.y);
    await page.mouse.down();
    /* the knob (24 px wide) is grabbed off its centre: to land on a timeline frame between file frames, positions
       are walked; each rest is checked against the file frame for the time the lens says */
    for (const [box, clip] of [[pal, { atMs: 1000, speed: 1, fps: 25 }], [slow, { atMs: 3000, speed: 0.75, fps: 30 }]]) {
      for (const f of [0.13, 0.31, 0.52, 0.77]) {
        await page.mouse.move(box.x + box.width * f, k.y, { steps: 4 });
        const at = await settled();
        const want = fileFrame(at.ms, clip);
        assert.equal(await frameOf('[data-scrub-lens] img[data-lens-picture="main"]'), want,
          `timeline frame ${at.frame} (${at.time}) shows file frame ${want} of the ${clip.fps} fps ${clip.speed}× clip`);
        checked.push({ timeline: at.frame, file: want, between: Math.abs(((at.ms - clip.atMs) * clip.speed * clip.fps) / 1000 - want) > 0.05 });
      }
    }
    if (process.env.LENS_SHOTS) await lens.screenshot({ path: join(process.env.LENS_SHOTS, 'lens-slow.png') });
    await page.mouse.up();
    /* the walk did land between file frames, where the next frame's start was asked for before */
    assert.ok(checked.filter((c) => c.between).length >= 4, JSON.stringify(checked));
  });
});
