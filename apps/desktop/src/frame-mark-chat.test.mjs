import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
/* the film plugin's own writer of film.html (the app has the plugin as a folder, not as a package) */
import { filmHtml } from '../../../plugins/film/lib/film-doc.mjs';
import { openProject } from 'promptcut/kernel/server/projects';
import { startStudio } from 'promptcut/server';

/* the app's window as built (shell/dist: `vite build --config shell/vite.config.ts`), served by a Studio of the test's own */
const SHELL = fileURLToPath(new URL('../shell/dist/', import.meta.url));
const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
/* screenshots of each step, when asked for (a folder) */
const SHOTS = process.env.PROMPTCUT_TEST_SHOTS || null;

/**
 * The preload's `promptcutNative` (src/preload.cjs), as little as the window needs to show a project and its chat:
 * nothing of the app runs (no agents, no IPC); a pasted file is "kept" (told to the test, window.__kept). Run in the
 * page (its source is put there as it is).
 */
function fakeNative() {
  const stop = () => () => {};
  const conversations = { current: null, sessions: [] };
  /* any part not written out: `on…` listens (and never hears), anything else answers nothing */
  const rest = (path) => new Proxy({}, {
    get(target, key) {
      if (typeof key !== 'string' || key === 'then') return undefined;
      if (key in target) return target[key];
      return () => (key.startsWith('on') ? () => {} : Promise.resolve(undefined));
    },
  });
  const part = (path, own) => Object.assign(rest(path), own);
  const native = {
    platform: 'darwin',
    hello: async () => ({ flavor: 'test', version: '0.0.0', ffmpeg: true, update: null, chatOpen: true, chatWidth: 420, chatMin: 340, studioMin: 640, fullScreen: false }),
    pathForFile: () => '',
    revealPath: async () => {},
    pickFolder: async () => null,
    capture: async () => null,
    conversations: part('conversations', {
      list: async () => conversations, listMany: async (ids) => Object.fromEntries(ids.map((id) => [id, conversations])),
      open: async () => {}, onSelect: stop, edit: async () => true, onEdit: stop, publish: () => {}, onChanged: stop,
    }),
    tabs: part('tabs', { list: async () => [], onChange: stop, onPick: stop, onCovered: stop }),
    agents: part('agents', { list: async () => [], onChange: stop, refreshModels: async () => [] }),
    connectors: part('connectors', { list: async () => [], onChange: stop }),
    localAgents: part('localAgents', { list: async () => [], running: async () => [], onEvent: stop }),
    chat: part('chat', {
      load: async () => null,
      unsaved: async () => [],
      describePaths: async (paths) => paths.map(() => ({ error: 'not here' })),
      /* the composer keeps a pasted file in the project (desktop-attachments `add`) */
      saveAttachment: async (project, name, bytes, options) => {
        await window.__kept({ project, name, size: bytes.byteLength, picture: options?.picture === true });
        return { path: `${project}/.promptcut/attachments/${name}` };
      },
    }),
    skills: part('skills', { list: async () => null, texts: async () => [], changed: async () => {} }),
    learnings: part('learnings', { list: async () => ({ rules: [], proposals: [] }), onChange: stop }),
    prefs: { get: async () => ({}), set: async () => {}, onChange: stop },
    browser: part('browser', { onState: stop, onFocusAddress: stop }),
    saveLayout: () => {}, setTheme: () => {}, setLanguage: () => {},
    onFullScreen: stop, onToggleChat: stop, onOpenSettings: stop, onStudioBrowser: stop, onFfmpeg: stop, onUpdate: stop,
    retryFfmpeg: async () => {}, restartToUpdate: async () => ({ ok: false }), updateState: async () => null, checkForUpdate: async () => null,
  };
  return part('native', native);
}

test('the app\'s window: a paused frame, a box drawn on it, Send → the composer has the frame as a picture, its moment after it', { timeout: 240_000, skip: (!hasFfmpeg && 'no ffmpeg') || (!existsSync(join(SHELL, 'index.html')) && 'the shell is not built') }, async () => {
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
