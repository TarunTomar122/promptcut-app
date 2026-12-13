/** Exercise Home with real local imports. Simulate edit responses and the remote reference download. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { projectAssets } from '../../packages/promptcut/studio/server/asset-library.mjs';
import { projectById, TOOL_DIR } from '../../packages/promptcut/studio/server/projects.mjs';
import { startStudio } from '../../packages/promptcut/studio/server/server.mjs';

test('Home keeps the selected take across dialogs and keeps an import when the edit response is lost', { timeout: 45000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'promptcut-home-'));
  const saved = new Map();
  let studio, browser;
  try {
    for (const key of ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR', 'SKILLS']) {
      const env = 'PROMPTCUT_' + key;
      saved.set(env, process.env[env]);
      process.env[env] = join(scratch, key);
      await mkdir(process.env[env]);
    }
    const files = ['first.mp4', 'second.mp4', 'reference.mp4'].map(name => join(scratch, name));
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=10:d=3', '-c:v', 'libx264', files[0]]);
    await copyFile(files[0], files[1]);
    await copyFile(files[0], files[2]);
    studio = await startStudio({ port: 0, openBrowser: () => {}, editorDir: process.env.PROMPTCUT_TEST_EDITOR_DIR });
    browser = await chromium.launch({ headless: true, executablePath: process.env.PROMPTCUT_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
    const page = await browser.newPage({ viewport: { width: 920, height: 610 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    const errors = [], starts = [], copies = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (![studio.origin, studio.pagesOrigin, studio.pluginOrigin].includes(url.origin)) return route.abort();
      if (req.method() === 'POST' && url.pathname.endsWith('/check-reference') &&
          req.postDataJSON().reference === 'https://www.youtube.com/watch?v=example') {
        return route.fulfill({ json: { local: '.promptcut/cache/reference/example.mp4' } });
      }
      if (req.method() === 'POST' && url.pathname.endsWith('/start')) {
        starts.push(req.postDataJSON());
        return route.fulfill({ status: 503, json: { error: 'Service temporarily unavailable.' } });
      }
      if (req.method() === 'POST' && /\/(reel|like-video|launch)$/.test(url.pathname)) {
        copies.push({ ...req.postDataJSON(), start: url.searchParams.get('start') });
        return route.abort();
      }
      return route.continue();
    });
    await page.addInitScript(() => {
      if (window.top !== window || !location.href.startsWith('http')) return;
      localStorage.setItem('promptcut.language', 'en');
      const noop = () => {};
      const subscribe = () => noop;
      window.opened = [];
      window.requests = [];
      const startEdit = async (id, message) => {
        window.requests.push({ id, message });
        await new Promise(resolve => setTimeout(resolve, 120));
        return window.requests.length > 1;
      };
      window.promptcutHost = {
        version: 1,
        conversations: { startEdit, get: () => null, subscribe, list: async () => ({ current: null, sessions: [] }), open: noop, setTitleSlot: noop, setManagerSlot: noop },
        settings: { onOpen: subscribe },
        tabs: { list: async () => ({ self: null, tabs: [] }), onChange: subscribe, onPick: subscribe, report: noop,
          open: id => window.opened.push(id), openRequest: noop, show: noop, move: noop, close: noop },
      };
    });
    await page.goto(studio.origin + '/?key=' + studio.key, { waitUntil: 'domcontentloaded' });
    const home = page.locator('[data-home-start]');
    const add = home.getByRole('button', { name: 'Add footage', exact: true });
    const chooser = page.waitForEvent('filechooser');
    await add.press('Enter');
    await (await chooser).setFiles(files.slice(0, 2));
    await home.getByRole('button', { name: 'Make first cut' }).waitFor();
    await page.waitForFunction(() => document.querySelectorAll('[data-poster="ready"]').length === 2);
    assert.ok(await home.locator('canvas').first().evaluate(el => el.getContext('2d').getImageData(24, 24, 1, 1).data[3] === 255));
    const preview = home.getByRole('button', { name: 'Preview first.mp4' });
    await preview.press('Enter');
    await page.waitForFunction(() => document.querySelector('dialog video')?.readyState >= 2);
    await page.keyboard.press('Escape');
    await home.locator('video').waitFor({ state: 'detached' });
    await home.getByRole('button', { name: 'Auto cut one clip' }).click();
    await home.getByRole('button', { name: 'Use second.mp4 for Auto cut' }).press('Enter');
    assert.equal(await home.getByRole('button', { name: 'Use second.mp4 for Auto cut' }).getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await readdir(process.env.PROMPTCUT_LIBRARY), []);
    const copy = home.getByRole('button', { name: 'Copy video style' });
    await copy.press('Enter');
    const dialog = page.locator('[data-reel-dialog]');
    await dialog.locator('[title="second.mp4"]').waitFor();
    await page.keyboard.press('Escape');
    await home.locator('textarea').press('Enter');
    await page.keyboard.press('Enter');
    await home.getByText(/Your footage is saved/).waitFor();
    assert.deepEqual(starts.map(s => s.source), ['assets/second.mp4']);
    await home.getByRole('button', { name: 'Open project' }).press('Enter');
    const [first] = await page.evaluate(() => window.opened);
    const project = await projectById(first);
    const assets = await readdir(join(project.path, 'assets'));
    assert.ok(assets.includes('first.mp4') && assets.includes('second.mp4'));
    const binding = { assetId: 'previously-saved', source: 'old/first.mp4', taken: { path: 'assets/first.mp4' } };
    const path = join(project.path, TOOL_DIR, 'library-assets.json');
    await writeFile(path, JSON.stringify({ bindings: [binding] }));
    assert.deepEqual(await projectAssets(first), { items: [{ path: binding.source, taken: [binding.taken.path] }] });
    await writeFile(path, JSON.stringify({ bindings: [] }));
    assert.deepEqual(await projectAssets(first), { items: [] });
    assert.deepEqual(await projectAssets('missing'), { items: [] });

    await copy.press('Enter');
    const reference = dialog.locator('[data-reference-file-preview]');
    const picker = dialog.locator('input[accept="video/*"]');
    await picker.setInputFiles({ name: 'unreadable.mp4', mimeType: 'video/mp4', buffer: Buffer.from('no metadata') });
    await reference.getByText('Video details unavailable').waitFor({ timeout: 10000 });
    assert.ok(await dialog.getByRole('button', { name: /Brief and length/ }).isVisible());
    await dialog.getByRole('button', { name: 'Remove reference video' }).press('Enter');
    assert.ok(await dialog.locator('[data-make-reel]').isDisabled());
    await picker.setInputFiles(files[0]);
    await reference.getByText('first.mp4', { exact: true }).waitFor();
    const replacement = page.waitForEvent('filechooser');
    await dialog.getByRole('button', { name: 'Change reference video' }).press('Enter');
    await (await replacement).setFiles(files[2]);
    await reference.getByText('reference.mp4', { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('[data-reference-file-preview] video')?.readyState >= 2);
    assert.match(await reference.innerText(), /Landscape.*0:03/);
    await dialog.locator('[title="second.mp4"]').waitFor();
    // Actual label clicks used to be swallowed by the Projects folder drag handler.
    await dialog.getByText('Keep my voice', { exact: true }).click();
    const speech = dialog.getByRole('radio', { name: 'Keep my voice' });
    assert.ok(await speech.isChecked());
    await speech.press('ArrowLeft');
    assert.ok(await dialog.getByRole('radio', { name: 'Auto', exact: true }).isChecked());
    await dialog.getByText('Music reel', { exact: true }).click();
    assert.ok(await dialog.getByRole('radio', { name: 'Music reel' }).isChecked());
    const music = dialog.getByRole('combobox', { name: 'Soundtrack' });
    assert.equal(await music.inputValue(), 'match');
    await music.selectOption('none');
    await dialog.getByRole('button', { name: /Brief and length/ }).press('Enter');
    await dialog.locator('textarea').fill('Keep the ending');
    await dialog.getByRole('combobox', { name: 'Target length' }).selectOption('15');
    // A lost acknowledgement must not start a second project or a preset edit.
    await dialog.locator('[data-make-reel]:enabled').press('Enter');
    await page.keyboard.press('Enter');
    const recover = dialog.getByRole('button', { name: 'Open project' });
    await recover.waitFor();
    assert.deepEqual(copies, []);
    const requests = await page.evaluate(() => window.requests);
    assert.equal(requests.length, 1);
    const { id, message } = requests[0];
    for (const value of ['No music', 'Keep the ending', '15 seconds', 'assets/inspiration/reference.mp4', 'assets/second.mp4']) assert.ok(message.includes(value), message);
    assert.equal(await dialog.getByLabel('Your edit request').inputValue(), message);
    const imported = await projectById(id);
    assert.deepEqual(await readdir(join(imported.path, 'assets/inspiration')), ['reference.mp4']);
    await recover.press('Enter');
    assert.equal(await page.evaluate(() => new Set(window.opened).size), 2);
    assert.equal((await readdir(process.env.PROMPTCUT_LIBRARY)).length, 2);

    await copy.press('Enter');
    await dialog.getByLabel('The reel or video to copy').fill('https://www.youtube.com/watch?v=example');
    await dialog.getByText('Keep my voice', { exact: true }).click();
    await dialog.getByRole('button', { name: /Brief and length/ }).click();
    await dialog.getByLabel('Brief', { exact: true }).fill('Open on the demo.');
    await dialog.getByRole('combobox', { name: 'Target length' }).selectOption('30');
    await dialog.locator('[data-make-reel]').click();
    await dialog.waitFor({ state: 'hidden' });
    const sent = await page.evaluate(() => window.requests);
    assert.equal(sent.length, 2);
    assert.notEqual(sent[1].id, id);
    for (const value of ['youtube.com/watch?v=example', 'Keep my voice', 'Open on the demo.', '30 seconds']) assert.ok(sent[1].message.includes(value));
    assert.deepEqual(copies, []);
    await home.getByRole('button', { name: 'Edit together with AI' }).click();
    await home.getByRole('button', { name: 'Make first cut' }).click();
    await page.waitForFunction(() => window.requests.length === 3);
    const group = await page.evaluate(() => window.requests[2]);
    assert.match(group.message, /first cut directly on my blank timeline/);
    assert.doesNotMatch(group.message, /review cut|before inserting/i);
    assert.match(group.message, /"assets\/second.mp4", "assets\/first.mp4"/);
    assert.deepEqual((await readdir(join((await projectById(group.id)).path, 'assets'))).sort(), ['first.mp4', 'second.mp4']);
    assert.equal(starts.length, 1, 'no separate Auto cut started');
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await studio?.close();
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(scratch, { recursive: true, force: true });
  }
});
