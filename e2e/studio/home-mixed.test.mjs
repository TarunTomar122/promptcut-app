/** Home takes photos and audio for an AI brief: labelled, previewed, handed off in order, and a failed import resumes in the same project. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { projectById } from '../../packages/promptcut/studio/server/projects.mjs';
import { startStudio } from '../../packages/promptcut/studio/server/server.mjs';

test('Home sends photos and a voiceover to the AI in order, and a failed import resumes in the same project', { timeout: 45000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'promptcut-home-mixed-'));
  const saved = new Map();
  let studio, browser;
  try {
    for (const key of ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR', 'SKILLS']) {
      const env = 'PROMPTCUT_' + key;
      saved.set(env, process.env[env]);
      process.env[env] = join(scratch, key);
      await mkdir(process.env[env]);
    }
    const photo = join(scratch, 'cover.png'), second = join(scratch, 'screen.png');
    const voice = join(scratch, 'voiceover.wav'), clip = join(scratch, 'take.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180', '-frames:v', '1', photo]);
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=180x320', '-frames:v', '1', second]);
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
    const home = page.locator('[data-home-start]');
    const chooser = page.waitForEvent('filechooser');
    await home.getByRole('button', { name: 'Add footage', exact: true }).press('Enter');
    await (await chooser).setFiles([photo, voice, second]);

    /* every kind is kept and labelled; photos are real stills, audio a mark, no video invented */
    await home.locator('[data-home-files] [data-kind]').nth(2).waitFor();
    assert.deepEqual(await home.locator('[data-home-files] > [data-kind]').evaluateAll(els => els.map(el => el.getAttribute('data-kind'))), ['picture', 'sound', 'picture']);
    await page.waitForFunction(() => document.querySelectorAll('[data-kind="picture"][data-poster="ready"]').length === 2);
    assert.match(await home.locator('[data-home-files]').innerText(), /Photo[\s\S]*Audio[\s\S]*Photo/);
    assert.equal(await home.locator('[data-home-files] video').count(), 0);
    assert.match(await home.locator('[role="status"]').first().innerText(), /2 photos, 1 audio file/);
    assert.ok(await home.getByRole('button', { name: 'Start' }).isDisabled(), 'no video: a brief is asked for');
    assert.equal(await home.getByRole('button', { name: 'Auto cut one clip' }).count(), 0);

    /* audio plays in its preview */
    await home.getByRole('button', { name: 'Preview voiceover.wav' }).press('Enter');
    await page.waitForFunction(() => document.querySelector('dialog audio')?.readyState >= 1);
    await page.keyboard.press('Escape');
    await page.locator('dialog audio').waitFor({ state: 'detached' });

    /* the voiceover fails: the project stays with the photo, and says what to do */
    await home.locator('textarea').fill('A product teaser over my voiceover');
    await home.getByRole('button', { name: 'Start' }).click();
    await home.getByText(/1 of 3 files is saved in the project/).waitFor();
    assert.ok(await home.getByRole('button', { name: 'Open project' }).isVisible());
    assert.equal(made.length, 1);
    assert.deepEqual(await page.evaluate(() => window.requests), []);

    /* Start again: the same project, the rest brought in, nothing twice */
    await home.getByRole('button', { name: 'Start' }).click();
    await page.waitForFunction(() => window.requests.length === 1);
    assert.equal(made.length, 1, 'no second project on retry');
    const [{ id, message }] = await page.evaluate(() => window.requests);
    assert.match(message, /^A product teaser over my voiceover/);
    assert.match(message, /My files, in this order: "assets\/cover\.png" \(photo\), "assets\/voiceover\.wav" \(audio\), "assets\/screen\.png" \(photo\)/);
    const project = await projectById(id);
    assert.deepEqual((await readdir(join(project.path, 'assets'))).sort(), ['cover.png', 'screen.png', 'voiceover.wav']);
    await home.locator('[data-home-files]').waitFor({ state: 'detached' });

    /* a video with a photo: Make first cut takes both; Auto cut stays video-only */
    const again = page.waitForEvent('filechooser');
    await home.getByRole('button', { name: 'Add footage', exact: true }).press('Enter');
    await (await again).setFiles([clip, photo]);
    await home.getByRole('button', { name: 'Make first cut' }).waitFor();
    await home.getByLabel('Video format').selectOption('vertical 9:16');
    await home.getByLabel('Target length').selectOption('30 seconds');
    const autoCut = home.getByRole('button', { name: 'Auto cut one clip' });
    if (await autoCut.count()) assert.ok(await autoCut.isDisabled());
    await home.getByRole('button', { name: 'Make first cut' }).click();
    await page.waitForFunction(() => window.requests.length === 2);
    const group = await page.evaluate(() => window.requests[1]);
    assert.match(group.message, /first cut directly on my blank timeline/);
    assert.doesNotMatch(group.message, /review cut|before inserting/i);
    assert.match(group.message, /vertical 9:16.+30 seconds/);
    assert.doesNotMatch(message, /directly on my blank timeline/);
    assert.match(group.message, /"assets\/take\.mp4" \(video\), "assets\/cover\.png" \(photo\)/);
    assert.equal(made.length, 2);
    assert.deepEqual(starts, [], 'no Auto cut started for mixed media');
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
