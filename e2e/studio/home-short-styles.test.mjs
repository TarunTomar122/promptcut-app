/** Offline Home previews, imports and chat handoff. The agent receiver is stubbed. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { startStudio } from '../../packages/promptcut/studio/server/server.mjs';

test('Creator styles open the two matching Shorts and send references with user media or a launch link', { timeout: 45000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'promptcut-home-styles-'));
  const saved = new Map();
  let studio, browser;
  try {
    for (const key of ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR', 'SKILLS']) {
      const env = 'PROMPTCUT_' + key;
      saved.set(env, process.env[env]);
      process.env[env] = join(scratch, key);
      await mkdir(process.env[env]);
    }
    const clip = join(scratch, 'take.mp4'), voice = join(scratch, 'voiceover.wav');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', voice]);
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=10:d=2', '-c:v', 'libx264', clip]);
    studio = await startStudio({ port: 0, openBrowser: () => {}, editorDir: process.env.PROMPTCUT_TEST_EDITOR_DIR });
    browser = await chromium.launch({ headless: true, executablePath: process.env.PROMPTCUT_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
    const page = await browser.newPage({ viewport: { width: 920, height: 640 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    const errors = [], made = [], starts = [];
    let failVoice = true;
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.hostname === 'i.ytimg.com') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="16"/>' });
      if (url.hostname === 'www.youtube-nocookie.com') return route.fulfill({ contentType: 'text/html', body: '<p>Player</p>' });
      if (![studio.origin, studio.pagesOrigin, studio.pluginOrigin].includes(url.origin)) return route.abort();
      if (req.method() === 'POST' && url.pathname.endsWith('/api/projects')) made.push(req.postDataJSON()?.name);
      if (req.method() === 'POST' && url.pathname.endsWith('/start')) { starts.push(req.postDataJSON()); return route.abort(); }
      /* the voiceover's import fails once, after the photo landed */
      if (req.method() === 'PUT' && url.pathname.endsWith('/files') && url.searchParams.get('path') === 'assets/voiceover.wav' && failVoice) {
        failVoice = false;
        return route.fulfill({ status: 500, json: { error: 'The disk is busy.' } });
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
      window.promptcutHost = {
        version: 1,
        conversations: { startEdit: async (id, message) => { window.requests.push({ id, message }); return true; },
          get: () => null, subscribe, list: async () => ({ current: null, sessions: [] }), open: noop, setTitleSlot: noop, setManagerSlot: noop },
        settings: { onOpen: subscribe },
        tabs: { list: async () => ({ self: null, tabs: [] }), onChange: subscribe, onPick: subscribe, report: noop,
          open: id => window.opened.push(id), openRequest: noop, show: noop, move: noop, close: noop },
      };
    });
    await page.goto(studio.origin + '/?key=' + studio.key, { waitUntil: 'domcontentloaded' });

    const row = page.locator('[data-short-row]');
    const cards = row.locator('[data-short-style]');
    await row.scrollIntoViewIfNeeded();
    assert.equal(await cards.count(), 8);
    assert.equal(await page.locator('[data-video-library]').count(), 0);
    await row.locator('[data-creator-add]').waitFor();
    assert.ok(await row.evaluate(el => el.lastElementChild.matches('[data-creator-add]') && el.scrollWidth <= el.clientWidth));
    assert.ok((await cards.last().boundingBox()).y > (await cards.first().boundingBox()).y);
    await cards.first().focus();
    await page.keyboard.press('End');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.shortStyle), 'schiffer');
    await page.keyboard.press('Home');
    assert.equal(await row.locator('video').count(), 0, 'reduced motion');
    const ids = ['hormozi', 'mayya', 'abdaal', 'abram', 'mkbhd', 'digiovanni', 'king', 'schiffer'];
    const requests = () => page.evaluate(() => window.requests);
    for (const [i, id] of ids.entries()) {
      const card = cards.nth(i);
      assert.equal(await card.getAttribute('data-short-style'), id);
      await card.scrollIntoViewIfNeeded();
      await card.locator('img').evaluate(el => el.decode());
      await card.click();
      const dialog = page.locator('dialog[data-short-dialog=' + id + ']');
      const use = dialog.locator('[data-short-use]');
      assert.ok(await use.isDisabled());
      const player = dialog.locator('[data-short-preview]');
      await player.waitFor();
      const left = await player.boundingBox(), right = await dialog.locator('[data-short-add]').boundingBox();
      assert.ok(left.x + left.width < right.x);
      assert.ok((await dialog.locator('[data-short-note]').boundingBox()).x >= right.x - 2);
      if (i === 0) {
        await dialog.locator('[data-short-add]').evaluate(el => {
          const dataTransfer = new DataTransfer();
          dataTransfer.items.add(new File(['x'], 'drop.mov', { type: 'video/quicktime' }));
          for (const type of ['dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
        });
        await dialog.getByRole('button', { name: 'Remove drop.mov' }).click();
        assert.ok(await use.isDisabled());
      }
      const first = await dialog.getByRole('link').getAttribute('href');
      assert.ok((await player.getAttribute('src')).includes(first.split('/').pop()));
      assert.ok((await card.locator('img').getAttribute('src')).includes(first.split('/').pop()));
      await dialog.getByRole('button', { name: 'Short 2' }).click();
      const second = await dialog.getByRole('link').getAttribute('href');
      assert.notEqual(first, second);
      assert.ok((await player.getAttribute('src')).includes(second.split('/').pop()));
      assert.equal(await dialog.getByLabel('App or website link').count(), 0, id);
      await dialog.locator('[data-short-files]').setInputFiles(i === 0 ? [clip, voice] : [clip]);
      await dialog.locator('[data-short-note]').fill('Square. Keep the natural sound.');
      if (i === 0) {
        await use.click();
        await dialog.getByText(/Imported files are saved/).waitFor();
        assert.deepEqual(await requests(), []);
      }
      await use.click();
      await dialog.waitFor({ state: 'detached' });
      const list = await requests();
      assert.equal(list.length, i + 1);
      const { message } = list[i];
      assert.ok(message.includes('in the ' + (await card.getAttribute('aria-label')).slice(0, -6) + ' style'));
      assert.ok(message.endsWith('Square. Keep the natural sound.'));
      assert.ok(message.includes('assets/take.mp4'));
      assert.ok(message.includes(first) && message.includes(second));
      if (i === 0) assert.match(message, /assets\/voiceover.wav/);
    }
    await page.getByRole('button', { name: 'Launch video', exact: true }).click();
    await page.getByLabel('App or website link').waitFor();
    assert.equal(made.length, 8);
    assert.deepEqual(starts, []);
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
