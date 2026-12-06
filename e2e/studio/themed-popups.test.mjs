import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { filmHtml, readFilmFile } from '../../plugins/film/lib/film-doc.mjs';
import { openProject } from '../../packages/promptcut/studio/server/projects.mjs';
import { startStudio } from '../../packages/promptcut/studio/server/server.mjs';

test('Studio chroma key popup follows the theme', { timeout: 120_000 }, async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'pc-themed-popups-'));
  const names = ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS'];
  const saved = new Map(names.map(n => [`PROMPTCUT_${n}`, process.env[`PROMPTCUT_${n}`]]));
  for (const n of names) process.env[`PROMPTCUT_${n}`] = join(scratch, n.toLowerCase());
  let studio, browser;
  try {
    const root = join(process.env.PROMPTCUT_LIBRARY, 'Popups');
    await mkdir(root, { recursive: true });
    await mkdir(process.env.PROMPTCUT_SAVED, { recursive: true });
    await writeFile(join(root, 'page.html'), '<!doctype html><body style="margin:0;background:#224"><script>window.film={duration:4,frame(){}}</script>');
    await writeFile(join(root, 'film.html'), filmHtml({ stage: { w: 1280, h: 720 }, tracks: [{ clips: [{ id: 'page', src: 'page.html', time: [0, 4] }] }] }));
    const project = await openProject(root);
    studio = await startStudio({ port: 0, openBrowser: () => {}, editorDir: process.env.PROMPTCUT_TEST_EDITOR_DIR });
    browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader'] });
    const errors = [];
    const newPage = async (platform, theme, projectId = project.id) => {
      const page = await browser.newPage({ viewport: { width: 1500, height: 950 }, locale: 'en-US', colorScheme: theme === 'dark' ? 'light' : 'dark',
        userAgent: `Mozilla/5.0 (${platform === 'Win32' ? 'Windows NT 10.0; Win64; x64' : 'Macintosh; Intel Mac OS X 10_15_7'}) AppleWebKit/537.36 Chrome/145.0.0.0 Safari/537.36` });
      page.setDefaultTimeout(10_000);
      page.on('pageerror', e => errors.push(e.message));
      await page.addInitScript(({ platform, theme }) => {
        Object.defineProperty(navigator, 'platform', { get: () => platform });
        localStorage.setItem('promptcut.language', 'en');
        localStorage.setItem('promptcut.theme', theme);
        window.promptcutHost = { version: 1, refer: () => {}, panel: { label: 'Chat', open: true, width: 480, assets: { open: true, bottom: 0 }, setOpen: () => {}, setAssetsOpen: () => {}, onChange: () => {} } };
      }, { platform, theme });
      await page.route('**/api/library', route => route.fulfill({ json: { version: 1, groups: {}, items: [] } }));
      await page.goto(`${studio.origin}/projects/${projectId}?key=${studio.key}`);
      await page.locator('[data-block-id]').first().waitFor({ state: 'visible' });
      return page;
    };
    const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
    const chromaSkip = !hasFfmpeg ? 'no ffmpeg' : false;
    await t.test('chroma key opens the themed RGB picker, commits a hex and can undo it', { skip: chromaSkip }, async () => {
      const videoRoot = join(process.env.PROMPTCUT_LIBRARY, 'Key color');
      await mkdir(videoRoot);
      /* VP9, which every platform's headless browser decodes: an H.264 clip waits there for a copy it can play */
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=160x90:r=10:d=1', '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p', join(videoRoot, 'key.webm')]);
      await writeFile(join(videoRoot, 'film.html'), filmHtml({ stage: { w: 1280, h: 720 }, tracks: [{ clips: [{ id: 'key', src: 'key.webm', time: [0, 1], style: '--pc-cutout:1;--pc-cutout-mode:3;--pc-cutout-color:#00ff00' }] }] }));
      const videoProject = await openProject(videoRoot);
      const page = await newPage('Win32', 'dark', videoProject.id);
      try {
        await page.locator('[data-block-kind="video"]').first().click({ position: { x: 20, y: 10 } });
        await page.getByRole('tab', { name: 'Effects', exact: true }).click();
        const swatch = page.getByRole('button', { name: 'Background color', exact: true });
        await swatch.click();
        const picker = page.locator('[data-color-picker]');
        await picker.waitFor();
        const bounds = await picker.boundingBox();
        assert.ok(bounds.x >= 12 && bounds.x + bounds.width <= 1488 && bounds.y >= 12 && bounds.y + bounds.height <= 938);
        assert.equal(await page.locator('input[type="color"]').count(), 0);
        assert.equal(await picker.getByRole('textbox', { name: 'Background color opacity', exact: true }).count(), 0);
        await picker.getByRole('textbox', { name: 'Background color hex', exact: true }).fill('00AAFF');
        await page.keyboard.press('Enter');
        await page.waitForFunction(async id => /00aaff/i.test(await (await fetch(`/api/projects/${id}`)).text()), videoProject.id);
        if (process.env.PROMPTCUT_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.PROMPTCUT_TEST_ARTIFACTS, 'color-picker-windows.png') });
        await page.keyboard.press('Escape');
        await picker.waitFor({ state: 'detached' });
        await page.locator('[data-mg-handle]').first().waitFor();
        /* A popover can consume Escape and unmount before the stage's listener runs (#498). The event still
           belongs to the popover even though its DOM is gone; it must not clear the clip and its controls. */
        await page.evaluate(() => {
          const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
          event.preventDefault();
          document.body.dispatchEvent(event);
        });
        if (process.env.PROMPTCUT_TEST_ARTIFACTS) await page.screenshot({ path: join(process.env.PROMPTCUT_TEST_ARTIFACTS, 'color-picker-closed.png') });
        await swatch.click();
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+z');
        await page.waitForFunction(async id => /00ff00/i.test(await (await fetch(`/api/projects/${id}`)).text()), videoProject.id);
        /* An Escape nobody consumed still deselects the clip. */
        await page.keyboard.press('Escape');
        await swatch.waitFor({ state: 'hidden' });
      } finally { await page.close(); }
    });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await studio?.close();
    for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
