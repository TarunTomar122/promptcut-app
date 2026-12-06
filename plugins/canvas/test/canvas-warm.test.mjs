import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { filmHtml } from '@promptcut/film';
import { openProject } from 'promptcut/kernel/server/projects';
import { startStudio } from 'promptcut/server';
import { showWorkbench } from 'promptcut/testing/show-workbench';

async function withBoard(nodes, run) {
  const scratch = await mkdtemp(join(tmpdir(), 'pc-canvas-warm-'));
  const names = ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR'];
  const saved = new Map(names.map((name) => [`PROMPTCUT_${name}`, process.env[`PROMPTCUT_${name}`]]));
  for (const name of names) process.env[`PROMPTCUT_${name}`] = join(scratch, name.toLowerCase());
  let studio, browser;
  try {
    const root = join(process.env.PROMPTCUT_LIBRARY, 'Board');
    await mkdir(join(root, '.promptcut'), { recursive: true });
    await writeFile(join(root, 'page.html'), '<body style="background:#234"><script>window.film={duration:3,frame(){}}</script>');
    await writeFile(join(root, 'film.html'), filmHtml({ stage: { w: 1280, h: 720 }, tracks: [{ clips: [{ id: 'page', src: 'page.html', time: [0, 3] }] }] }));
    const board = JSON.stringify({ nodes, edges: [] });
    const file = join(root, '.promptcut', 'canvas.json');
    await writeFile(file, board);
    const project = await openProject(root);
    studio = await startStudio({ port: 0, openBrowser: () => {}, editorDir: process.env.PROMPTCUT_TEST_EDITOR_DIR });
    browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader'] });
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'en-US', reducedMotion: 'reduce' });
    const page = await context.newPage();
    /* the CI's Mac runner, on its three cores, can take past 8 s after a load to hold the top bar still for a press */
    page.setDefaultTimeout(20_000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await run({ page, url: `${studio.origin}/projects/${project.id}?key=${studio.key}`, path: `/api/plugins/canvas/projects/${project.id}/boards/main`, file, board });
    } catch (error) {
      console.error(await page.evaluate(() => ({
        ready: document.querySelector('[data-studio-canvas]')?.getAttribute('data-canvas-ready'),
        mode: document.querySelector('[data-work-mode]')?.getAttribute('data-work-mode'),
        loading: document.querySelector('[data-canvas-loading]')?.textContent,
      })), errors);
      throw error;
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await studio?.close();
    for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const picture = {
  node: { id: 'still', x: 0, y: 0, path: 'assets/still.png' },
  bytes: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN5sAAAAASUVORK5CYII=', 'base64'),
};

test('Cutout offers no download when the local model is unavailable', { timeout: 120_000 }, async () => {
  await withBoard([picture.node], async ({ page, url }) => {
    const root = join(process.env.PROMPTCUT_LIBRARY, 'Board');
    await mkdir(join(root, 'assets'), { recursive: true });
    await writeFile(join(root, picture.node.path), picture.bytes);
    await page.context().route('**/api/local-models', (route) => route.fulfill({ json: { models: [] } }));
    await page.goto(url);
    await page.locator('[data-work-mode]').waitFor();
    await showWorkbench(page, 'canvas');
    await page.locator('[data-studio-canvas][data-canvas-ready="1"]').waitFor();
    await page.getByTestId('rf__node-still').click();
    await page.getByRole('button', { name: 'Remove background', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Cut out on this computer' });
    await dialog.getByText('None is installed on this computer.', { exact: false }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: /download|cut out/i }).count(), 0);
    assert.equal(await dialog.getByRole('button', { name: 'Close', exact: true }).count(), 1);
  });
});

test('Cutout enables an installed model and resumes the edit', { timeout: 120_000 }, async () => {
  await withBoard([picture.node], async ({ page, url }) => {
    const root = join(process.env.PROMPTCUT_LIBRARY, 'Board');
    await mkdir(join(root, 'assets'), { recursive: true });
    await writeFile(join(root, picture.node.path), picture.bytes);
    let enabled = false;
    await page.context().route((url) => url.pathname.startsWith('/api/local-models'), (route) => {
      if (route.request().method() === 'PUT') {
        assert.deepEqual(route.request().postDataJSON(), { on: true });
        enabled = true;
      }
      return route.fulfill({ json: { models: [{ id: 'birefnet-lite', name: 'BiRefNet Lite', installed: true, on: enabled }] } });
    });
    await page.context().route('**/api/providers', (route) => route.fulfill({ json: {
      providers: [], use: { cutout: enabled ? 'local' : null }, model: {}, defaults: {}, catalog: {}, custom: [],
    } }));
    await page.context().route('**/api/get', (route) => route.fulfill({ json: { ok: true, text: '{ "src": "assets/still-cutout.png" }' } }));
    await page.goto(url);
    await page.locator('[data-work-mode]').waitFor();
    await showWorkbench(page, 'canvas');
    await page.locator('[data-studio-canvas][data-canvas-ready="1"]').waitFor();
    await page.getByTestId('rf__node-still').click();
    await page.getByRole('button', { name: 'Remove background', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Cut out on this computer' });
    const action = dialog.getByRole('button', { name: 'Cut out', exact: true });
    await action.waitFor();
    const [cutout] = await Promise.all([
      page.waitForRequest('**/api/get', { timeout: 45_000 }),
      action.dispatchEvent('click'),
    ]);
    assert.equal(enabled, true);
    const input = cutout.postDataJSON();
    assert.equal(input.verb, 'cutout');
    assert.equal(input.via, 'local');
    assert.equal(input.args.src, picture.node.path);
    await dialog.waitFor({ state: 'hidden' });
  });
});

test('the edit warms a fitted hidden canvas without writing it; the first switch reuses that board', { timeout: 120_000 }, async () => {
  /* Overlap forces the display layout to change, so warming cannot silently save that change. */
  const nodes = ['One', 'Two'].map((text, i) => ({ id: `n${i}`, x: 0, y: 0, w: 350, h: 200, text }));
  await withBoard(nodes, async ({ page, url, path, file, board }) => {
    await page.addInitScript(() => {
      localStorage.setItem('promptcut.workspace.page.v1', JSON.stringify({ assets: true, chat: true, libraryDock: 'chat', chatSide: 'left', assetsWidth: 380, libraryHeight: 280, chatWidth: 420 }));
    });
    const requests = [];
    page.on('request', (r) => { if (new URL(r.url()).pathname === path) requests.push(r.method()); });
    await page.goto(url);
    await page.locator('[data-work-mode="cut"]').waitFor({ state: 'visible' });
    await page.locator('.react-flow__node').first().waitFor({ state: 'attached' });
    await page.waitForFunction(() => document.querySelector('[data-studio-canvas]')?.dataset.canvasReady === '1');
    await page.waitForTimeout(800); // past the normal autosave delay
    assert.deepEqual(requests, ['GET'], 'only reads the current board, with no warm-up writes');
    assert.equal(await readFile(file, 'utf8'), board);
    assert.equal(await page.locator('[data-work-mode="cut"]').count(), 1, 'still on the edit');
    assert.equal(await page.locator('.react-flow__node').evaluateAll((list) => list.some((el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))), false);
    const viewport = page.locator('[data-studio-canvas] .react-flow__viewport');
    const fitted = await viewport.getAttribute('style');
    const frame = page.locator('[data-viewer-picture] iframe').first();
    await frame.waitFor({ state: 'visible' });
    const size = await frame.evaluate((el) => el.getBoundingClientRect().width);
    await page.evaluate(() => {
      window.__editTimeline = document.querySelector('[data-workspace-timeline]');
      window.__editFrame = document.querySelector('[data-viewer-picture] iframe');
    });
    await showWorkbench(page, 'canvas');
    assert.equal(await frame.evaluate((el) => el.getBoundingClientRect().width), size, 'the hidden editor keeps its own size');
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => window.__editTimeline === document.querySelector('[data-workspace-timeline]')
      && window.__editFrame === document.querySelector('[data-viewer-picture] iframe')), true, 'timeline and preview stay mounted');
    assert.equal(await page.locator('[data-canvas-loading]').count(), 0, 'the first switch is already prepared');
    assert.equal(await page.locator('.react-flow__node').count(), 2);
    assert.equal(await viewport.getAttribute('style'), fitted, 'no first-open refit');
    await showWorkbench(page, 'cut');
    await showWorkbench(page, 'canvas');
    assert.equal(await viewport.getAttribute('style'), fitted, 'switching back also preserves the view');
    await page.waitForTimeout(800); // opening or changing layouts must stay clean past the autosave window too
    assert.equal(await readFile(file, 'utf8'), board);
    assert.deepEqual(requests, ['GET'], 'no second load on switching');
  });
});

test('opening before warm-up shows a canvas loading surface until an empty board is ready', { timeout: 120_000 }, async () => {
  await withBoard([], async ({ page, url, path }) => {
    /* Do not run optional idle work: exercise the immediate first click, on a slow connection. */
    await page.addInitScript(() => {
      window.requestIdleCallback = () => 1;
      window.cancelIdleCallback = () => {};
    });
    let release;
    const hold = new Promise((done) => { release = done; });
    await page.route(`**${path}`, async (route) => { await hold; await route.continue(); });
    try {
      await page.goto(url);
      // Test the first click while the board request is held, independently of frame scheduling on the runner.
      await page.locator('[data-work-mode="cut"]').waitFor();
      await showWorkbench(page, 'canvas', { dispatch: true });
      const loading = page.locator('[data-canvas-loading]');
      await loading.waitFor({ state: 'visible' });
      assert.equal(await loading.getAttribute('aria-busy'), 'true');
      assert.notEqual(await loading.evaluate((el) => getComputedStyle(el).backgroundImage), 'none');
      release();
      await page.waitForFunction(() => document.querySelector('[data-studio-canvas]')?.dataset.canvasReady === '1');
      await loading.waitFor({ state: 'detached' });
      assert.equal(await page.locator('[data-work-mode="canvas"]').count(), 1);
    } finally { release(); }
  });
});

test('a failed optional canvas preload leaves the edit usable', { timeout: 120_000 }, async () => {
  await withBoard([], async ({ page, url }) => {
    /* the canvas's code is its workbench's module (built as workbench-canvas), loaded as it is warmed */
    const warming = page.waitForRequest((request) => /\/assets\/workbench-canvas-[^/]+\.js$/.test(new URL(request.url()).pathname));
    await page.route('**/assets/workbench-canvas-*.js', (route) => route.abort());
    await page.goto(url);
    await page.locator('[data-work-mode="cut"]').waitFor({ state: 'visible' });
    await warming;
    await page.waitForTimeout(1800); // also cover the old delayed preload's unhandled rejection
    assert.equal(await page.locator('[data-work-mode="cut"]').isVisible(), true);
    assert.equal(await page.locator('[data-studio-canvas]').count(), 0);
  });
});
