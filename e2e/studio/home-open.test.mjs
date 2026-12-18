/** Home's "Just open it": the footage in a new project, whole on the timeline, with nothing cut and no agent asked. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { projectById } from '../../packages/promptcut/studio/server/projects.mjs';
import { startStudio } from '../../packages/promptcut/studio/server/server.mjs';

test('Just open it puts the clip on the timeline uncut, runs nothing, and leaves the other clips in Media', { timeout: 60000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'promptcut-home-open-'));
  const saved = new Map();
  let studio, browser;
  try {
    for (const key of ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR', 'SKILLS']) {
      const env = 'PROMPTCUT_' + key;
      saved.set(env, process.env[env]);
      process.env[env] = join(scratch, key);
      await mkdir(process.env[env]);
    }
    const files = ['first.mp4', 'second.mp4'].map(name => join(scratch, name));
    /* upright, so the stage it is given can be told from the default one */
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=90x160:r=10:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', files[0]]);
    await copyFile(files[0], files[1]);
    studio = await startStudio({ port: 0, openBrowser: () => {}, editorDir: process.env.PROMPTCUT_TEST_EDITOR_DIR });
    browser = await chromium.launch({ headless: true, executablePath: process.env.PROMPTCUT_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
    const page = await browser.newPage({ viewport: { width: 920, height: 610 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    const errors = [], starts = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (![studio.origin, studio.pagesOrigin, studio.pluginOrigin].includes(url.origin)) return route.abort();
      /* the real start route answers: only what it was sent is noted */
      if (req.method() === 'POST' && url.pathname.endsWith('/start')) starts.push(req.postDataJSON());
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
        conversations: { startEdit: async (id, message) => { window.requests.push({ id, message }); return true; }, get: () => null, subscribe,
          list: async () => ({ current: null, sessions: [] }), open: noop, setTitleSlot: noop, setManagerSlot: noop },
        settings: { onOpen: subscribe },
        tabs: { list: async () => ({ self: null, tabs: [] }), onChange: subscribe, onPick: subscribe, report: noop,
          open: id => window.opened.push(id), openRequest: noop, show: noop, move: noop, close: noop },
      };
    });
    await page.goto(studio.origin + '/?key=' + studio.key, { waitUntil: 'domcontentloaded' });
    const home = page.locator('[data-home-start]');
    const plain = home.locator('[data-open-plain]');
    const attach = async (list) => {
      const chooser = page.waitForEvent('filechooser');
      await home.getByRole('button', { name: 'Add footage', exact: true }).press('Enter');
      await (await chooser).setFiles(list);
    };
    /* nothing attached: nothing to open */
    assert.equal(await plain.count(), 0);

    /* one clip: beside Auto cut; words for the agent take it away, and clearing them brings it back */
    await attach(files.slice(0, 1));
    await home.getByRole('button', { name: 'Auto cut', exact: true }).waitFor();
    await plain.waitFor();
    assert.equal(await plain.textContent(), 'Just open it');
    const box = home.getByRole('textbox', { name: 'Describe your video' });
    await box.fill('make it punchy');
    assert.equal(await plain.count(), 0);
    await box.fill('');
    await plain.click();
    await page.waitForFunction(() => window.opened.length === 1);
    assert.equal(starts.length, 1);
    assert.deepEqual(Object.keys(starts[0]).sort(), ['place', 'source']);
    assert.equal(starts[0].place, true);
    assert.equal(await page.evaluate(() => window.requests.length), 0, 'no agent was asked');
    const one = await projectById(await page.evaluate(() => window.opened[0]));
    assert.deepEqual(await readdir(join(one.path, 'assets')), ['first.mp4']);
    const film = await readFile(join(one.path, 'film.html'), 'utf8');
    const clips = film.match(/<video\b[^>]*>/g) ?? [];
    assert.equal(clips.length, 1, 'one clip on the timeline');
    assert.match(clips[0], /src="assets\/first\.mp4"/, 'the whole file: no part of it picked');
    assert.match(film, /name="viewport" content="width=90, height=160"/, 'the stage is the clip\'s own shape');
    assert.ok(!/<(audio|iframe)\b/.test(film) && !/data-caption|captions/.test(film), 'nothing added: no captions, music or pages');
    const modules = await page.evaluate(async (id) => (await fetch(`/api/plugins/autocut/projects/${encodeURIComponent(id)}/modules`)).json(), one.id);
    assert.ok(!modules.running, 'no cut is running');

    /* two clips: the first on the timeline, the other in Media */
    await page.goto(studio.origin + '/?key=' + studio.key, { waitUntil: 'domcontentloaded' });
    await attach(files);
    await plain.waitFor();
    await plain.click();
    await page.waitForFunction(() => window.opened.length === 1);
    const two = await projectById(await page.evaluate(() => window.opened[0]));
    assert.notEqual(two.id, one.id);
    assert.deepEqual((await readdir(join(two.path, 'assets'))).sort(), ['first.mp4', 'second.mp4']);
    const second = (await readFile(join(two.path, 'film.html'), 'utf8')).match(/<video\b[^>]*>/g) ?? [];
    assert.equal(second.length, 1);
    assert.match(second[0], /src="assets\/first\.mp4"/);
    assert.equal(starts.length, 2);
    assert.equal(await page.evaluate(() => window.requests.length), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close().catch(() => {});
    await studio?.close?.().catch(() => {});
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(scratch, { recursive: true, force: true });
  }
});
