import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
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
async function opened(t, style, files = {}, { args = ['--use-angle=swiftshader'], text = film(style) } = {}) {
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
  for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
  await writeFile(join(root, 'film.html'), text);
  const project = await openProject(root);
  const studio = await startStudio({ port: 0, openBrowser: () => {}, editorDir: process.env.PROMPTCUT_TEST_EDITOR_DIR });
  const browser = await chromium.launch({ headless: true, args });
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
  /* the preview as it stays: an editor that has just opened loads its page again once it knows its size */
  const settled = async () => {
    let shown = filmFrame()?.url(), since = Date.now();
    while (Date.now() - since < 2500) {
      await new Promise((r) => setTimeout(r, 200));
      if (filmFrame()?.url() !== shown) { shown = filmFrame()?.url(); since = Date.now(); }
    }
  };
  return { root, page, filmFrame, until, settled };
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

test('a paused clip woken with a grade whose LUT is made already shows it graded at once: nothing else need draw it again', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 90_000 }, async (t) => {
  const { filmFrame, until, settled } = await opened(t, '--pc-lut: url(swap.cube)');
  await until((s) => s.live && s.rgb[0] > 150 && s.rgb[2] < 70, 'the graded picture');
  await settled();
  /* its grade left off and put back (an editor's before and after): each wakes the clip again, the film paused; its
     LUT is baked already, so it comes back from the cache, with no frame drawn after it unless the clip asks */
  await filmFrame()?.evaluate(() => /** @type {any} */ (window).__filmEditor.stage.compare(true));
  await until((s) => !s.live && s.rgb[2] > 150 && s.rgb[0] < 70, 'as it is');
  await filmFrame()?.evaluate(() => /** @type {any} */ (window).__filmEditor.stage.compare(false));
  await until((s) => s.live && s.rgb[0] > 150 && s.rgb[2] < 70, 'graded again, without a frame asked for');
});

test('a film written with only its clips\' grade changed (a look put on) is drawn in place: the preview is not loaded again', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 90_000 }, async (t) => {
  const { root, page, filmFrame, until, settled } = await opened(t, '');
  await until((s) => !s.live && s.rgb[2] > 150 && s.rgb[0] < 70, 'the video as it is');
  await settled();
  await filmFrame()?.evaluate(() => { /** @type {any} */ (window).__sameDocument = true; });
  await writeFile(join(root, 'film.html'), film('--pc-lut: url(swap.cube)'));
  await until((s) => s.live && s.rgb[0] > 150 && s.rgb[2] < 70, 'the new grade');
  const frames = page.frames().filter((f) => /\/film\.html/.test(f.url()) && !/film-host=0/.test(f.url()));
  assert.deepEqual(await Promise.all(frames.map((f) => f.evaluate(() => /** @type {any} */ (window).__sameDocument === true))), [true], 'the same page, changed in place');
});

test('a grade undone before the one it replaced has come is never put on: the picture stays as it is', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 90_000 }, async (t) => {
  /* B: everything green, its file held back 3 s, as a big LUT or a slow disk would be */
  const GREEN = `LUT_3D_SIZE 2\n${Array(8).fill('0 1 0').join('\n')}\n`;
  const { root, page, filmFrame, until, settled } = await opened(t, '--pc-lut: url(swap.cube)', { 'green.cube': GREEN });
  let asked = 0;
  await page.context().route(/\/green\.cube/, async (route) => { asked++; await new Promise((r) => setTimeout(r, 3000)); await route.fulfill({ status: 200, contentType: 'text/plain', body: GREEN }); });
  await until((s) => s.live && s.rgb[0] > 150 && s.rgb[2] < 70, 'A, red and blue swapped');
  await settled();
  await filmFrame()?.evaluate(() => { /** @type {any} */ (window).__sameDocument = true; });
  await writeFile(join(root, 'film.html'), film('--pc-lut: url(green.cube)'));
  const end = Date.now() + 10_000;
  while (!asked && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  assert.ok(asked, 'B asked for');
  /* undone (A written back) while B is on its way: A all along, B never put on */
  await writeFile(join(root, 'film.html'), film('--pc-lut: url(swap.cube)'));
  const seen = [];
  for (let i = 0; i < 25; i++) { seen.push((await until(() => true, 'the picture')).rgb.join(',')); await new Promise((r) => setTimeout(r, 200)); }
  assert.deepEqual([...new Set(seen)], ['192,95,31'], 'A all along');
  assert.equal(await filmFrame()?.evaluate(() => /** @type {any} */ (window).__sameDocument === true), true, 'changed in place');
});

test('a graded clip whose effects a style rule of the film sets plays a graded copy: the page draws no grade under effects', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 90_000 }, async (t) => {
  /* the effect set by a rule of the film's, not in the clip's own style */
  const ruled = filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [{ id: 'v', src: 'flat.mp4', at: 0, time: [0, 2], attrs: { class: 'cut' }, style: '--pc-lut: url(swap.cube)' }] }] })
    .replace('</head>', '<style>.cut { --pc-cutout: 1; --pc-cutout-mode: 0 }</style>\n</head>');
  const { until } = await opened(t, '', {}, { text: ruled });
  await until((s) => /pc-grade=/.test(s.src), 'its graded copy, for its effects');
});

test('where WebGL is off, a graded clip plays a graded copy: its grade shows all the same', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 90_000 }, async (t) => {
  const { until } = await opened(t, '--pc-lut: url(swap.cube)', {}, { args: ['--disable-gpu', '--disable-webgl', '--disable-3d-apis'] });
  const copy = await until((s) => /pc-grade=/.test(s.src) && s.rgb[0] > 150 && s.rgb[2] < 70, 'its graded copy, with no WebGL');
  assert.equal(copy.live, false);
});

test('a look that grades the person apart is never drawn in the page: the clip plays its copy, the person and the room graded apart as an export is', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 120_000 }, async (t) => {
  /* grey; its matte white on the left (the person), as Auto Cut keeps one; the look halves every colour, and turns the
     room blue first: its LUT alone would show all of it dark grey */
  const HALF = `LUT_3D_SIZE 2\n${[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${r / 2} ${g / 2} ${b / 2}`))).join('\n')}\n`;
  const name = `${'cd'.repeat(12)}.mp4`;
  const { root, page, filmFrame, until, settled } = await opened(t, '');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x808080:size=320x180:rate=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(root, 'flat.mp4')]);
  await mkdir(join(root, '.promptcut/cache/matte'), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:size=64x36:rate=2:d=2', '-vf', "geq=lum='if(lt(X,32),255,0)'", '-c:v', 'libx264', '-g', '1', '-pix_fmt', 'yuvj420p', join(root, '.promptcut/cache/matte', name)]);
  const { size, mtimeMs } = await stat(join(root, 'flat.mp4'));
  await writeFile(join(root, 'blue.cube'), `# promptcut-mix matte=".promptcut/cache/matte/${name}" source="${size}:${mtimeMs}" mixer="0 0 0 0 0 0 0 0 1"\n${HALF}`);
  let live = 0;
  await until((s) => !s.live && s.rgb[0] > 100, 'grey');
  await settled();
  await writeFile(join(root, 'film.html'), film('--pc-lut: url(blue.cube)'));
  /* the page never draws this grade by its LUT alone (the room dark grey, not blue), at any frame until the copy plays */
  const watch = setInterval(() => {
    void filmFrame()?.evaluate(() => {
      const own = /** @type {HTMLCanvasElement | null} */ (document.querySelector('video[data-film-lut-source]') && document.querySelector('canvas[data-film-lut]'));
      if (!own) return false;
      const c = Object.assign(document.createElement('canvas'), { width: 320, height: 180 });
      const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
      g.drawImage(own, 0, 0, 320, 180);
      const [r, , b] = g.getImageData(280, 90, 1, 1).data;
      return r > 40 && r < 90 && b > 40 && b < 90;
    }).then((wrong) => { if (wrong) live++; }, () => {});
  }, 100);
  t.after(() => clearInterval(watch));
  await until((s) => /pc-grade=/.test(s.src), 'its graded copy');
  clearInterval(watch);
  const sides = await filmFrame()?.evaluate(() => {
    const v = /** @type {HTMLVideoElement} */ (document.querySelector('video'));
    const c = Object.assign(document.createElement('canvas'), { width: 320, height: 180 });
    const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
    g.drawImage(v, 0, 0, 320, 180);
    return [[...g.getImageData(40, 90, 1, 1).data.slice(0, 3)], [...g.getImageData(280, 90, 1, 1).data.slice(0, 3)]];
  });
  const [left, right] = /** @type {number[][]} */ (sides);
  assert.ok(left[0] > 45 && left[0] < 85 && Math.abs(left[0] - left[2]) < 20 && right[2] > 45 && right[0] < 25, `the person dark grey, the room blue: ${JSON.stringify(sides)}`);
  assert.equal(live, 0, 'never drawn by its LUT alone in the page');
  void page;
});

test('a look that grades the person apart, undone back to a plain look: the clip is drawn through the plain look at once, never black between', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 120_000 }, async (t) => {
  const HALF = `LUT_3D_SIZE 2\n${[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${r / 2} ${g / 2} ${b / 2}`))).join('\n')}\n`;
  const name = `${'ce'.repeat(12)}.mp4`;
  const { root, filmFrame, until, settled } = await opened(t, '--pc-lut: url(swap.cube)');
  await mkdir(join(root, '.promptcut/cache/matte'), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:size=64x36:rate=2:d=2', '-vf', "geq=lum='if(lt(X,32),255,0)'", '-c:v', 'libx264', '-g', '1', '-pix_fmt', 'yuvj420p', join(root, '.promptcut/cache/matte', name)]);
  const { size, mtimeMs } = await stat(join(root, 'flat.mp4'));
  await writeFile(join(root, 'blue.cube'), `# promptcut-mix matte=".promptcut/cache/matte/${name}" source="${size}:${mtimeMs}" mixer="0 0 0 0 0 0 0 0 1"\n${HALF}`);
  const plain = film('--pc-lut: url(swap.cube)');
  await until((s) => s.live && s.rgb[0] > 150 && s.rgb[2] < 70, 'the plain look');
  await settled();
  await writeFile(join(root, 'film.html'), film('--pc-lut: url(blue.cube)'));
  await until((s) => /pc-grade=/.test(s.src), 'its graded copy');
  await new Promise((r) => setTimeout(r, 1000));
  /* undone: the film's text as it was before */
  await writeFile(join(root, 'film.html'), plain);
  const seen = [];
  const end = Date.now() + 6000;
  while (Date.now() < end) {
    const s = await filmFrame()?.evaluate(() => {
      const v = /** @type {HTMLVideoElement | null} */ (document.querySelector('video'));
      const live = v?.hasAttribute('data-film-lut-source') ? /** @type {HTMLCanvasElement | null} */ (document.querySelector('canvas[data-film-lut]')) : null;
      const shown = live ?? v;
      if (!shown || !v || v.readyState < 2) return { none: true };
      const visible = getComputedStyle(shown).visibility !== 'hidden' && getComputedStyle(shown).opacity !== '0' && getComputedStyle(shown).display !== 'none';
      const c = Object.assign(document.createElement('canvas'), { width: 32, height: 18 });
      const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
      g.drawImage(shown, 0, 0, 32, 18);
      return { visible, live: Boolean(live), rgb: [...g.getImageData(16, 9, 1, 1).data.slice(0, 3)] };
    }).catch(() => null);
    seen.push(s);
    await new Promise((r) => setTimeout(r, 100));
  }
  const last = seen.at(-1);
  assert.ok(last?.live && last.rgb[0] > 150 && last.rgb[2] < 70, `drawn through the plain look: ${JSON.stringify(last)}`);
  const dark = seen.filter((s) => s && !s.none && s.visible && Math.max(...s.rgb) < 12);
  assert.deepEqual(dark, [], 'never black');
});

test('a graded clip whose video this browser can\'t decode plays its graded copy instead: never black for good', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 120_000 }, async (t) => {
  const { root, page, filmFrame, until } = await opened(t, '', {}, { text: filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [] }] }) });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x2060c0:size=320x180:rate=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(root, 'own.mp4')]);
  /* its own file, as this browser gets it, can't be decoded (as HEVC where the browser has no decoder for it); ffmpeg
     reads it as ever, and so does its copy, which plays */
  let refused = 0;
  await page.context().route(/\/own\.mp4(?![^?]*\?[^#]*pc-grade=)/, async (route) => { refused++; await route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.alloc(4096, 7) }); });
  await writeFile(join(root, 'film.html'), filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [{ id: 'v', src: 'own.mp4', at: 0, time: [0, 2], style: '--pc-lut: url(swap.cube)' }] }] }));
  const copy = await until((s) => /pc-grade=/.test(s.src) && s.rgb[0] > 150 && s.rgb[2] < 70, 'its graded copy, in place of the file it can\'t decode');
  assert.equal(copy.live, false);
  assert.ok(refused, 'its own file was asked for, and failed');
  assert.deepEqual(await filmFrame()?.evaluate(() => /** @type {any} */ (window).__filmEditor.unplayed()), ['own.mp4'], 'told to the editor too');
});
