import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeNative } from './chat-window.fixture.mjs';
import { chromium } from 'playwright-core';
/* the film plugin's own writer of film.html (the app has the plugin as a folder, not as a package) */
import { writeMarkers } from '../../../plugins/film/markers.mjs';
import { filmHtml } from '../../../plugins/film/lib/film-doc.mjs';
import { openProject } from 'promptcut/kernel/server/projects';
import { startStudio } from 'promptcut/server';

/* the app's window as built (shell/dist: `vite build --config shell/vite.config.ts`), served by a Studio of the test's own */
const SHELL = fileURLToPath(new URL('../shell/dist/', import.meta.url));
const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
/* screenshots of each step, when asked for (a folder) */
const SHOTS = process.env.PROMPTCUT_TEST_SHOTS || null;

test('the app\'s window: a paused frame, a box drawn on it, Send → the composer has the frame as a picture, its moment after it', { timeout: 240_000, skip: (!hasFfmpeg && 'no ffmpeg') || (!existsSync(join(SHELL, 'index.html')) && 'the shell is not built') }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'pc-frame-mark-chat-'));
  const names = ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR'];
  const saved = new Map(names.map((name) => [`PROMPTCUT_${name}`, process.env[`PROMPTCUT_${name}`]]));
  for (const name of names) process.env[`PROMPTCUT_${name}`] = join(scratch, name.toLowerCase());
  let studio, browser;
  try {
    const root = join(process.env.PROMPTCUT_LIBRARY, 'Marked');
    await mkdir(join(root, 'assets'), { recursive: true });
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=960x540:rate=25:duration=4', '-pix_fmt', 'yuv420p', join(root, 'assets', 'clip.mp4')]);
    await writeFile(join(root, 'film.html'), filmHtml({ stage: { w: 960, h: 540 }, tracks: [{ clips: [{ id: 'clip', src: 'assets/clip.mp4', time: [0, 4] }] }] }));
    await writeMarkers(root, [{ id: 'free', name: 'First glimpse', t: 1.1, end: 3.05, color: 'yellow',
      spot: { kind: 'idea', note: 'An optional idea.' } }]);
    const filmBefore = await readFile(join(root, 'film.html'), 'utf8');
    const project = await openProject(root);
    /* another project, for the chat to move to */
    const other = join(process.env.PROMPTCUT_LIBRARY, 'Other');
    await mkdir(other, { recursive: true });
    await writeFile(join(other, 'film.html'), filmHtml({ stage: { w: 960, h: 540 }, tracks: [] }));
    const otherProject = await openProject(other);
    studio = await startStudio({ port: 0, openBrowser: () => {}, editorDir: SHELL });
    browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader'] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 860 }, locale: 'en-US', reducedMotion: 'reduce' });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      return [studio.origin, studio.pagesOrigin, studio.pluginOrigin].includes(url.origin) || ['blob:', 'data:'].includes(url.protocol) ? route.continue() : route.abort();
    });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    if (process.env.PROMPTCUT_TEST_DEBUG) {
      page.on('pageerror', (error) => console.log('pageerror', error.stack));
      page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('console', m.type(), m.text()); });
    }
    const kept = [];
    await page.exposeFunction('__kept', (entry) => { kept.push(entry); });
    await page.addInitScript(`window.promptcutNative = (${fakeNative.toString()})();`);
    /* the pictures the composer shows from a marked frame's bytes (object URLs), until they are let go */
    await page.addInitScript(() => {
      window.frameUrls = new Set();
      const make = URL.createObjectURL.bind(URL);
      const letGo = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = (thing) => { const url = make(thing); if (thing instanceof File && thing.name.startsWith('frame-')) window.frameUrls.add(url); return url; };
      URL.revokeObjectURL = (url) => { window.frameUrls.delete(url); letGo(url); };
    });
    await page.goto(`${studio.origin}/projects/${project.id}?key=${studio.key}`);
    const shot = async (name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) }); };

    /* the chat's composer is there, beside Studio */
    const composer = page.locator('#pc-chat [data-prompt-editor]');
    await composer.waitFor({ state: 'visible', timeout: 60_000 }).catch(async (error) => { await shot('chat-0-no-composer'); throw error; });
    /* paused, the film drawn: the pen is on the picture */
    const start = page.locator('[data-frame-mark-start]');
    await start.waitFor({ state: 'visible', timeout: 60_000 });
    await shot('chat-1-paused');
    await start.click();
    const layer = page.locator('[data-frame-mark]');
    await layer.waitFor({ state: 'visible' });
    const r = await layer.boundingBox();
    const at = (fx, fy) => ({ x: r.x + r.width * fx, y: r.y + r.height * fy });
    await page.mouse.move(at(0.3, 0.3).x, at(0.3, 0.3).y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i += 1) await page.mouse.move(at(0.3 + 0.04 * i, 0.3 + 0.04 * i).x, at(0.3 + 0.04 * i, 0.3 + 0.04 * i).y);
    await page.mouse.up();
    assert.equal(await layer.locator('[data-frame-marks] path').count(), 1);
    await shot('chat-2-box');
    await page.locator('[data-frame-mark-send]').click();
    await layer.waitFor({ state: 'detached', timeout: 60_000 });

    /* the composer: the frame's pill (ready once kept in the project), the moment after it, the caret in it */
    await page.waitForFunction(() => /at 0:00/.test(document.querySelector('#pc-chat [data-prompt-editor]')?.textContent ?? ''), null, { timeout: 30_000 });
    const words = await composer.textContent();
    assert.match(words, /frame-0m0s\.png/);
    assert.match(words, /at 0:00/);
    await page.waitForFunction(() => document.activeElement?.closest?.('#pc-chat [data-prompt-editor]') != null, null, { timeout: 10_000 });
    await shot('chat-3-composer');
    assert.equal(kept.length, 1, 'kept in the project, as a pasted file is');
    assert.equal(kept[0].name, 'frame-0m0s.png');
    assert.equal(await realpath(kept[0].project), await realpath(root), 'this project\'s');
    assert.ok(kept[0].size > 1000);
    assert.equal(await readFile(join(root, 'film.html'), 'utf8'), filmBefore, 'nothing written in the film');
    assert.equal(kept[0].picture, true, 'kept as a picture Studio handed over (checked again where it is kept)');
    await t.test('B-roll waits for explicit retry and sends its own range while the frame and draft stay put', async () => {
      await page.locator('[data-idea=broll]').press('Enter');
      await page.waitForFunction(() => /Add B-roll/.test(document.querySelector('[data-prompt-editor]')?.textContent));
      const draft = await composer.textContent();
      assert.match(draft, /frame-0m0s.png/);
      assert.match(draft, /at 0:00/);
      assert.ok(await page.locator('[data-composer-action]').isDisabled(), 'no connected agent');
      await composer.press('Enter');
      await page.locator('[data-marker=free]').press('Enter');
      const direction = page.locator('#spot-direction');
      await direction.fill('Show the moon.', { timeout: 5000 });
      await shot('chat-4-direction');
      await page.locator('[data-chat-side-tab=chat]').press('Enter');
      const settings = page.locator('[data-chat-side-pill]');
      assert.equal(await settings.innerText(), 'B-roll');
      await settings.press('Enter');
      assert.equal(await direction.inputValue(), 'Show the moon.');
      await page.locator('[data-spot-make]').press('Enter');
      const pending = page.locator('[data-unsent-request]');
      await pending.waitFor({ timeout: 5000 });
      await shot('chat-5-pending');
      assert.match(await pending.innerText(), /1.1–3.05 s/);
      assert.equal(await composer.textContent(), draft);
      await page.evaluate(() => window.connectTestAgent());
      const send = page.getByRole('button', { name: 'Send request', exact: true });
      await send.waitFor({ timeout: 5000 });
      await shot('chat-6-retry');
      assert.deepEqual(await page.evaluate(() => window.sent), [], 'reconnecting does not submit');
      await send.press('Enter');
      await pending.waitFor({ state: 'hidden' });
      await page.waitForFunction(() => window.sent.length);
      const sent = await page.evaluate(() => window.sent);
      await shot('chat-7-sent');
      assert.equal(sent.length, 1);
      assert.equal(sent[0].pictures, 0);
      assert.match(sent[0].text, /Show the moon/);
      assert.match(sent[0].text, /GIFs/);
      assert.match(sent[0].text, /film.html#t=1.1,3.05/);
      assert.match(sent[0].text, /1.100–3.050 s, keep edits inside this section/);
      assert.doesNotMatch(sent[0].text, /frame-0m|at 0:00|Add B-roll|optional idea/);
      assert.equal(await composer.textContent(), draft);
      assert.equal(await readFile(join(root, 'film.html'), 'utf8'), filmBefore);
    });
    await t.test('offline requests stay distinct and repeating one after reconnect retires just that notice', async () => {
      const draft = await composer.textContent();
      const online = (value) => page.evaluate((connected) => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => connected });
        window.dispatchEvent(new Event(connected ? 'online' : 'offline'));
      }, value);
      const ask = async (words) => {
        await page.locator('[data-marker=free]').press('Enter');
        await page.locator('#spot-direction').fill(words, { timeout: 5000 });
        await page.locator('[data-spot-make]').press('Enter');
      };
      const pending = page.locator('[data-unsent-request]');
      const send = page.getByRole('button', { name: 'Send request', exact: true });
      await online(false);
      await ask('Start in monochrome.');
      await pending.waitFor({ timeout: 5000 });
      assert.ok(await send.isDisabled());
      await ask('Start in monochrome.');
      await ask('Then reveal the colour photo.');
      await page.getByText('2 unsent requests', { exact: true }).waitFor({ timeout: 5000 });
      assert.match(await pending.innerText(), /Start in monochrome/);
      await online(true);
      await page.waitForFunction(() => document.querySelector('[data-composer-action]:enabled'), null, { timeout: 5000 });
      assert.equal(await page.evaluate(() => window.sent.length), 1, 'only the earlier connected request was sent');
      await ask('Start in monochrome.');
      await pending.filter({ hasText: 'Then reveal' }).waitFor({ timeout: 5000 });
      await page.waitForFunction(() => window.sent.length === 2, null, { timeout: 5000 });
      await send.press('Enter');
      await pending.waitFor({ state: 'hidden', timeout: 5000 });
      await page.waitForFunction(() => window.sent.length === 3, null, { timeout: 5000 });
      const sent = await page.evaluate(() => window.sent.slice(1));
      assert.match(sent[0].text, /Start in monochrome/);
      assert.match(sent[1].text, /Then reveal/);
      assert.equal(await composer.textContent(), draft);
      assert.equal(await readFile(join(root, 'film.html'), 'utf8'), filmBefore);
    });
    /* the chat moves to another project: the frame's preview is let go */
    assert.equal(await page.evaluate(() => window.frameUrls.size), 1, 'shown from its bytes while in the composer');
    await page.evaluate((path) => history.pushState(null, '', path), `/projects/${otherProject.id}?key=${studio.key}`);
    await page.waitForFunction(() => window.frameUrls.size === 0, null, { timeout: 15_000 });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await studio?.close();
    for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await rm(scratch, { recursive: true, force: true });
  }
});
