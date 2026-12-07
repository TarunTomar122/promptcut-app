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

/** A 3D LUT (.cube, 2 points) that swaps red and blue. */
const SWAP = `LUT_3D_SIZE 2\n${[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${b} ${g} ${r}`))).join('\n')}\n`;
const film = (style) => filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [{ id: 'v', src: 'flat.mp4', at: 0, time: [0, 2], ...(style ? { style } : {}) }] }] });

/** Studio open on a project of one flat blue clip graded by `style`: the page, the folder, and the clip's picture as shown. */
async function opened(t, style) {
  const scratch = await mkdtemp(join(tmpdir(), 'pc-film-graded-'));
  const names = ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR', 'SKILLS_INDEX'];
  const saved = new Map(names.map((n) => [`PROMPTCUT_${n}`, process.env[`PROMPTCUT_${n}`]]));
  for (const n of names) process.env[`PROMPTCUT_${n}`] = join(scratch, n.toLowerCase());
  await writeFile(process.env.PROMPTCUT_SKILLS_INDEX, '{"version":1,"skills":[]}');
  await mkdir(process.env.PROMPTCUT_TRASH_DIR, { recursive: true });
  const root = join(process.env.PROMPTCUT_LIBRARY, 'Graded');
  await mkdir(root, { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x2060c0:size=320x180:rate=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(root, 'flat.mp4')]);
  await writeFile(join(root, 'swap.cube'), SWAP);
  await writeFile(join(root, 'film.html'), film(style));
  const project = await openProject(root);
  const studio = await startStudio({ port: 0, openBrowser: () => {}, editorDir: process.env.PROMPTCUT_TEST_EDITOR_DIR });
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader'] });
  t.after(async () => {
    await browser.close();
    await studio.close();
    for (const [n, v] of saved) { if (v === undefined) delete process.env[n]; else process.env[n] = v; }
    await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-US', reducedMotion: 'reduce' });
  await page.goto(`${studio.origin}/projects/${project.id}?key=${studio.key}`);
  await page.locator('[data-viewer-picture] iframe').first().waitFor({ state: 'attached' });
  /* the clip's video as the film's page shows it: where it plays from, and its middle pixel (drawn through its grade
     in the page, video-lut.mjs, when it is: an 8-bit video graded by one LUT has no copy made for the preview) */
  const filmFrame = () => page.frames().find((f) => /\/film\.html/.test(f.url()) && !/film-host=0/.test(f.url()));
  const seen = async () => {
    return filmFrame()?.evaluate(() => {
      const v = /** @type {HTMLVideoElement | null} */ (document.querySelector('video'));
      if (!v || v.readyState < 2) return null;
      const live = v.hasAttribute('data-film-lut-source') ? /** @type {HTMLCanvasElement | null} */ (document.querySelector('canvas[data-film-lut]')) : null;
      const c = document.createElement('canvas');
      c.width = v.videoWidth; c.height = v.videoHeight;
      const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
      g.drawImage(live ?? v, 0, 0, c.width, c.height);
      return { src: v.currentSrc, live: Boolean(live), rgb: [...g.getImageData(c.width >> 1, c.height >> 1, 1, 1).data.slice(0, 3)] };
    }).catch(() => null);
  };
  const until = async (/** @type {(s: { src: string, rgb: number[] }) => boolean} */ ok, what) => {
    const end = Date.now() + 30_000;
    let last = null;
    while (Date.now() < end) {
      last = await seen();
      if (last && ok(last)) return last;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.fail(`${what}: ${JSON.stringify(last)}`);
  };
  return { root, page, filmFrame, until };
}

test('a clip plays with its existing or imported LUT, and returns to the original picture when the LUT is removed', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 90_000 }, async (t) => {
  const { root, page, until } = await opened(t, '--pc-lut: url(swap.cube)');
  /* drawn through its LUT in the page: red and blue swapped, its own file playing (no copy made, none to swap to later) */
  const graded = await until((s) => s.live && s.rgb[0] > 150 && s.rgb[2] < 70, 'the graded picture');
  assert.doesNotMatch(graded.src, /pc-grade=/);
  /* the LUT taken off: the video as it is again */
  await writeFile(join(root, 'film.html'), film(''));
  await until((s) => !s.live && s.rgb[2] > 150 && s.rgb[0] < 70, 'the video as it is');

  const video = page.locator('[data-block-kind="video"]').first();
  await video.click({ position: { x: 20, y: 10 } });
  await page.locator('[data-inspector-workspace]').getByRole('tab', { name: 'Color', exact: true }).click();
  const importLut = async (name, data) => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import LUT…', exact: true }).click();
    await (await chooser).setFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(data) });
  };
  await importLut('Invalid.cube', 'LUT_3D_SIZE 2\n0 0 0\n');
  await page.getByText('Choose a valid .cube LUT file.').waitFor();
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), film(''));
  await importLut('Swap Red Blue.cube', SWAP);
  await page.getByText('Swap Red Blue.cube', { exact: true }).waitFor();
  await until((s) => s.live && s.rgb[0] > 150 && s.rgb[2] < 70, 'the imported LUT is playing');
  const imported = /looks\/luts\/Swap Red Blue-[0-9a-f]+\.cube/.exec(await readFile(join(root, 'film.html'), 'utf8'))?.[0];
  assert.ok(imported);
  assert.equal(await readFile(join(root, imported), 'utf8'), SWAP);

  await page.getByRole('button', { name: 'Remove LUT', exact: true }).click();
  await until((s) => !s.live && s.rgb[2] > 150 && s.rgb[0] < 70, 'removing the LUT restores the picture');
  assert.doesNotMatch(await readFile(join(root, 'film.html'), 'utf8'), /--pc-lut/);

  await video.focus();
  await page.keyboard.press('ControlOrMeta+z');
  await until((s) => s.live && s.rgb[0] > 150 && s.rgb[2] < 70, 'undo restores the imported LUT');
});

test('a film written with only its clips\' grade changed (a look put on) is drawn in place: the preview is not loaded again', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 90_000 }, async (t) => {
  const { root, page, filmFrame, until } = await opened(t, '');
  await until((s) => !s.live && s.rgb[2] > 150 && s.rgb[0] < 70, 'the video as it is');
  await filmFrame()?.evaluate(() => { /** @type {any} */ (window).__sameDocument = true; });
  await writeFile(join(root, 'film.html'), film('--pc-lut: url(swap.cube)'));
  await until((s) => s.live && s.rgb[0] > 150 && s.rgb[2] < 70, 'the new grade');
  const frames = page.frames().filter((f) => /\/film\.html/.test(f.url()) && !/film-host=0/.test(f.url()));
  assert.deepEqual(await Promise.all(frames.map((f) => f.evaluate(() => /** @type {any} */ (window).__sameDocument === true))), [true], 'the same page, changed in place');
});
