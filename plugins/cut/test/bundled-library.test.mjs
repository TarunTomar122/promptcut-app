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

const hasFfmpeg = (() => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; }
  catch { return false; }
})();

test('the offline Library lists and previews bundled music, LUT looks and B-roll', { timeout: 90_000, skip: !hasFfmpeg }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'promptcut-bundled-ui-'));
  for (const key of ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS']) {
    const name = `PROMPTCUT_${key}`;
    const previous = process.env[name];
    process.env[name] = join(scratch, key.toLowerCase());
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }
  let studio, browser;
  t.after(async () => {
    await browser?.close();
    await studio?.close();
    await rm(scratch, { recursive: true, force: true });
  });
  const root = join(process.env.PROMPTCUT_LIBRARY, 'Bundled');
  await mkdir(root, { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=24', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(root, 'test.mp4')]);
  await writeFile(join(root, 'film.html'), filmHtml({
    stage: { w: 320, h: 180 },
    tracks: [{ clips: [{ id: 'test', src: 'test.mp4', time: [0, 6] }] }],
  }));
  const project = await openProject(root);
  studio = await startStudio({ port: 0, openBrowser: () => {} });
  browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, locale: 'en-US' });
  page.setDefaultTimeout(15_000);
  await page.route('**/*', (route) => ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  await page.addInitScript(() => {
    localStorage.setItem('promptcut.language', 'en');
    const layout = { assets: true, chat: true, libraryDock: 'chat', chatSide: 'left', assetsWidth: 320, libraryHeight: 280, chatWidth: 420 };
    localStorage.setItem('promptcut.workspace.page.v1', JSON.stringify(layout));
    localStorage.setItem('promptcut.workspace.current.v3', JSON.stringify({
      version: 3,
      arrangements: { cut: { ...layout, mode: 'cut', tree: null, blocks: { timeline: { open: true, edge: 'bottom', size: 320 } } } },
    }));
  });
  await page.goto(`${studio.origin}/projects/${project.id}?key=${studio.key}`);
  await page.locator('[data-block-kind="video"]').first().waitFor();
  const drawer = page.locator('[data-studio-library]:visible').first();
  const category = (name) => drawer.getByRole('button', { name, exact: true }).first().click();

  await category('Music');
  const mta = drawer.locator('[data-library-audio="music/mta.m4a"]');
  await mta.waitFor();
  assert.equal(await drawer.locator('[data-library-audio^="music/"]').count(), 8);
  const sample = await page.request.get(`${studio.origin}/api/library/file?path=music%2Fpreviews%2Fmta.m4a`);
  assert.ok(sample.ok());
  assert.equal(sample.headers()['content-type'], 'audio/mp4');
  // Listen to the sample in the editor, without starting or moving the film.
  const playhead = page.locator('[role="slider"][aria-label="Drag the playhead"]');
  await playhead.waitFor();
  const parked = await playhead.getAttribute('aria-valuenow');
  const filmBefore = await readFile(join(root, 'film.html'), 'utf8');
  await mta.locator('[data-audio-play]').click();
  const preview = page.locator('[data-audio-player="playing"]');
  await preview.waitFor();
  await preview.locator('[role="slider"]:not([aria-valuenow="0"])').waitFor();
  assert.equal(await playhead.getAttribute('aria-valuenow'), parked, 'music plays independently of the timeline');
  await preview.locator('button').first().click();
  await page.locator('[data-audio-player="paused"]').waitFor();
  assert.equal(await playhead.getAttribute('aria-valuenow'), parked);
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), filmBefore);
  await page.locator('[data-audio-player] [data-library-trial-done]').click();
  const taken = page.waitForResponse((res) => res.url().endsWith('/saved/take'));
  await mta.getByRole('button', { name: 'Add at the playhead' }).press('Enter');
  const response = await taken;
  assert.ok(response.ok(), await response.text());
  await page.locator('[data-block-id]:not([data-block-kind="video"]):not([data-block-kind="mg"])').first().waitFor();
  await page.locator('[data-block-kind="music"]').first().waitFor();
  assert.match(await readFile(join(root, 'film.html'), 'utf8'), /data-sound-role="music"/);
  assert.match(await readFile(join(root, 'CREDITS.md'), 'utf8'), /MTA.*Kevin MacLeod/);

  await category('Filters');
  const warm = drawer.locator('[data-library-card="luts/golden-room"]');
  await warm.locator('img').waitFor();
  assert.equal(await drawer.locator('[data-library-card^="luts/"]').count(), 8);
  await page.locator('[data-block-kind="video"]').first().click({ position: { x: 20, y: 10 } });
  const picture = page.frameLocator('[data-viewer-picture] iframe[title="film"]:not([data-loading]):not([data-leaving])');
  const video = picture.locator('video').first();
  await category('Filters');
  const original = await video.evaluate((element) => {
    const frame = document.createElement('canvas');
    frame.width = element.videoWidth;
    frame.height = element.videoHeight;
    const context = frame.getContext('2d');
    context.drawImage(element, 0, 0);
    return [...context.getImageData(4, 4, 1, 1).data].slice(0, 3);
  });
  const beforeTrial = await readFile(join(root, 'film.html'), 'utf8');
  await warm.click();
  const draft = picture.locator('canvas[data-film-lut="test"]');
  await draft.waitFor();
  const graded = await draft.evaluate((canvas) => [...canvas.getContext('2d').getImageData(4, 4, 1, 1).data].slice(0, 3));
  assert.ok(graded.every((channel, i) => channel - original[i] >= 5), `Golden Room lifts the black patch from ${original} to ${graded}`);
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), beforeTrial);
  await warm.click();
  await draft.waitFor({ state: 'hidden' });
  await warm.hover();
  const savedLook = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith('/edit') && res.request().method() === 'POST');
  await warm.locator('button').filter({ has: page.locator('svg.lucide-plus') }).click();
  const savedLookResponse = await savedLook;
  assert.ok(savedLookResponse.ok(), await savedLookResponse.text());
  await page.locator('[data-block-kind="video"]').first().click({ position: { x: 20, y: 10 } });
  await page.locator('[data-inspector-workspace]').getByRole('tab', { name: 'Color', exact: true }).click();
  await page.locator('[data-inspector-workspace]').getByText('Golden Room', { exact: true }).waitFor();
  assert.match(await readFile(join(root, 'film.html'), 'utf8'), /--pc-lut:.*bundled-golden-room-85-/);

  await category('B-roll');
  const post = drawer.locator('[data-library-card="broll/tweet-highlight"]');
  await post.waitFor();
  assert.equal(await drawer.locator('[data-library-card^="broll/"]').count(), 11);
  await post.hover();
  await post.locator('button').filter({ has: page.locator('svg.lucide-plus') }).click();
  await page.locator('[data-block-kind="mg"]').first().waitFor();
  assert.match(await readFile(join(root, 'film.html'), 'utf8'), /saved\/promptcut\/broll-tweet-highlight\/tweet-highlight-shot\.html/);
  await page.reload();
  await page.locator('[data-block-kind="music"]').first().waitFor();
});
