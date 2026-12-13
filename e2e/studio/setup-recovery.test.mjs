/** First-run and editor recovery in a disposable Studio. No accounts or downloads. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { openProject } from '../../packages/promptcut/studio/server/projects.mjs';
import { writeTranscript } from '../../packages/promptcut/studio/server/transcripts.mjs';
import { startStudio } from '../../packages/promptcut/studio/server/server.mjs';

async function withStudio(run) {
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
    studio = await startStudio({ port: 0, openBrowser: () => {}, editorDir: process.env.PROMPTCUT_TEST_EDITOR_DIR });
    browser = await chromium.launch({ headless: true, executablePath: process.env.PROMPTCUT_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
    const page = await browser.newPage({ viewport: { width: 920, height: 610 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (![studio.origin, studio.pluginOrigin, studio.pagesOrigin].includes(url.origin)) return route.abort();
      if (url.pathname === '/api/speech-setup') return route.fulfill({ json: { ready: true } });
      return route.continue();
    });
    await run(page, studio);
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
}

test('Setup recovers from a missing agent list and unavailable video tools without repeating an action', { timeout: 45000 }, () => withStudio(async (page, studio) => {
  await page.addInitScript(() => {
    if (window.top !== window || !location.href.startsWith('http')) return;
    localStorage.setItem('promptcut.language', 'en');
    const noop = () => {};
    const subscribe = () => noop;
    window.opened = [];
    window.retries = 0;
    window.refreshes = 0;
    let tools = { state: 'failed', message: 'offline' };
    const roster = [{ id: 'codex', name: 'Codex', shown: true, status: 'sign-in' }];
    window.promptcutHost = {
      version: 1,
      conversations: { get: () => null, subscribe, list: async () => ({ current: null, sessions: [] }), open: noop, setTitleSlot: noop, setManagerSlot: noop },
      onboarding: {
        done: async () => false,
        finish: async () => {},
        onFfmpeg: notify => { window.tellTools = notify; notify(tools); return noop; },
        retryFfmpeg: async () => {
          window.retries++;
          await new Promise(resolve => { window.answer = resolve; });
          if (window.retries === 1) throw Error('Failed to start');
          tools = true;
          window.tellTools(tools);
        },
      },
      agents: {
        list: async () => window.refreshes ? roster : [],
        onChange: subscribe,
        refresh: async () => { window.refreshes++; return roster; },
      },
      settings: { onOpen: subscribe },
      tabs: { list: async () => ({ self: null, tabs: [] }), onChange: subscribe, onPick: subscribe, report: noop,
        open: id => window.opened.push(id), openRequest: noop, show: noop, move: noop, close: noop },
    };
  });
  await page.goto(studio.origin + '/?key=' + studio.key, { waitUntil: 'domcontentloaded' });
  const dialog = page.locator('dialog[open]');
  const video = dialog.getByRole('listitem').filter({ hasText: 'FFmpeg' });
  const retry = video.getByRole('button', { name: 'Retry' });
  await retry.waitFor();
  assert.doesNotMatch(await dialog.innerText(), /Automatic cuts are ready/);
  await retry.press('Enter');
  await page.keyboard.press('Enter');
  await video.getByRole('button', { name: 'Starting…' }).waitFor();
  assert.equal(await page.evaluate(() => window.retries), 1);
  await page.evaluate(() => window.answer());
  await video.getByText(/Couldn’t start/).waitFor();
  await retry.press('Enter');
  await page.evaluate(() => window.answer());
  await video.waitFor({ state: 'hidden' });
  await dialog.getByRole('button', { name: 'Open Agents' }).press('Enter');
  await page.getByText(/Couldn’t load your agents/).waitFor();
  await page.getByRole('button', { name: 'Refresh connections' }).press('Enter');
  await page.getByText('Codex', { exact: true }).first().waitFor();
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Sign in' }).waitFor();
  await dialog.getByRole('button', { name: 'Start editing' }).press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => [window.retries, window.refreshes]), [2, 1]);
}));

test('Captions follows speech setup after Escape and waits for one explicit retry', { timeout: 45_000 }, t => withStudio(async (page, studio) => {
  const root = join(process.env.PROMPTCUT_LIBRARY, 'Captions');
  const src = 'assets/take.wav';
  await mkdir(join(root, 'assets'), { recursive: true });
  const audio = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '4', join(root, src)]);
  if (audio.error?.code === 'ENOENT') return t.skip('Requires FFmpeg');
  assert.equal(audio.status, 0, String(audio.stderr));
  const film = join(root, 'film.html');
  await writeFile(film, '<!doctype html><html><body><section><audio id="voice" src="assets/take.wav"></audio></section></body></html>');
  const project = await openProject(root);
  let downloads = 0, requests = 0;
  let setup = { ready: false, bytes: 874000000 };
  const gate = Promise.withResolvers();
  await page.route(studio.origin + '/api/speech-setup*', route => {
    if (route.request().method() === 'POST') {
      downloads++;
      setup.received = 437000000;
    }
    return route.fulfill({ json: setup });
  });
  await page.route(studio.origin + '/api/**/subtitles/transcribe', async route => {
    requests++;
    if (!setup.ready) return route.fulfill({ status: 409, json: { code: 'no-transcriber' } });
    await gate.promise;
    await writeTranscript(root, src, { lines: [{ text: 'A quiet morning.', startMs: 100, endMs: 2200 }] });
    return route.fulfill({ json: { transcribed: [src], failed: [] } });
  });
  await page.goto(studio.origin + '/projects/' + project.id + '?key=' + studio.key);
  await page.getByRole('button', { name: 'Captions', exact: true }).press('Enter');
  const button = name => page.getByRole('button', { name, exact: true });
  const before = await readFile(film, 'utf8');
  await button('Make captions').press('Enter');
  await button('Set up speech').press('Enter');
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('button', { name: 'Download' }).press('Enter');
  await dialog.getByRole('progressbar').waitFor();
  await page.keyboard.press('Escape');
  await button('View download').waitFor();
  await page.getByText(/437 MB of 874 MB/).waitFor();
  setup = { ready: true };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await button('Make captions').waitFor();
  assert.equal(await button('Make captions').evaluate(el => el === document.activeElement), true);
  assert.equal(await readFile(film, 'utf8'), before);
  assert.deepEqual([requests, downloads], [1, 1]);
  await page.keyboard.press('Enter');
  try {
    await button('Making captions…').waitFor();
    await page.keyboard.press('Enter');
  } finally { gate.resolve(); }
  await page.locator('[data-block-id]').filter({ hasText: 'A quiet morning.' }).first().waitFor();
  assert.deepEqual([requests, downloads], [2, 1]);
  assert.match(await readFile(film, 'utf8'), /<track/);
}));
