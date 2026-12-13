/** Real Studio page: docks, persisted mode profiles, portable layouts and media on the canvas. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { filmHtml } from '../../plugins/film/lib/film-doc.mjs';
import { openProject } from '../../packages/promptcut/studio/server/projects.mjs';
import { startStudio } from '../../packages/promptcut/studio/server/server.mjs';
import { showWorkbench } from '../../packages/promptcut/studio/show-workbench.mjs';

// Outer inset shared by Studio's workspaceGeometry and the desktop chat shell.
const paneGap = 6;
const output = process.env.PROMPTCUT_WORKSPACE_SCREENSHOTS;
/* `plugins`: the person's choices of plugins before Studio starts (prefs.json), Screening got for one */
async function withWorkspace(run, {hasChat=true, clips=[], captions=null, plugins=null, launcher=false, promptcutLayout=false}={}) {
  const scratch = await mkdtemp(join(tmpdir(), 'pc-workspaces-'));
  const names = ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR'];
  const saved = new Map(names.map(name => [`PROMPTCUT_${name}`, process.env[`PROMPTCUT_${name}`]]));
  for (const name of names) process.env[`PROMPTCUT_${name}`] = join(scratch, name.toLowerCase());
  let studio, browser;
  try {
    const root = join(process.env.PROMPTCUT_LIBRARY, 'Workspace');
    await mkdir(join(root, '.promptcut'), { recursive: true });
    await mkdir(join(root, 'assets'), { recursive: true });
    const tracks = clips.length ? [{ clips }] : [];
    if (captions) {
      await writeFile(join(root, 'assets', 'words.vtt'), captions);
      tracks.unshift({ clips: [], captions: { src: 'assets/words.vtt', kind: 'captions' } });
    }
    await writeFile(join(root, 'film.html'), filmHtml({ stage: { w: 1280, h: 720 }, tracks }));
    await writeFile(join(root, 'assets', 'sample.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#13b9b2"/></svg>');
    await writeFile(join(root, '.promptcut', 'canvas.json'), JSON.stringify({ nodes: [{ id: 'note', x: 0, y: 0, w: 350, h: 200, text: 'Keep this canvas' }], edges: [] }));
    await mkdir(process.env.PROMPTCUT_SAVED, { recursive: true });
    await writeFile(join(process.env.PROMPTCUT_SAVED, 'saved.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>');
    if (plugins) { await mkdir(process.env.PROMPTCUT_SHARED_HOME, { recursive: true }); await writeFile(join(process.env.PROMPTCUT_SHARED_HOME, 'prefs.json'), JSON.stringify({ plugins })); }
    const project = await openProject(root);
    studio = await startStudio({ port: 0, openBrowser: () => {} });
    browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader'] });
    const page = await browser.newPage({ viewport: { width: 1800, height: 1100 }, locale: 'en-US', reducedMotion: 'reduce' });
    await page.route('**/*', route => {
      const { origin } = new URL(route.request().url());
      return [studio.origin, studio.pagesOrigin, studio.pluginOrigin].includes(origin) ? route.continue() : route.abort();
    });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/library', route => route.fulfill({ json: { items: [], groups: {} } }));
    /* these tests are of how panels move and are kept, from Promptcut's page layout (library over the chat, chat on the
       left); Promptcut's own first layout is its own test below */
    if (!promptcutLayout) await page.addInitScript(() => {
      try { if (!localStorage.getItem('promptcut.workspace.page.v1')) localStorage.setItem('promptcut.workspace.page.v1', JSON.stringify({ assets: false, chat: true, libraryDock: 'chat', chatSide: 'left', assetsWidth: 320, libraryHeight: 280, chatWidth: 420 })); } catch { /* none */ }
    });
    if(hasChat)await page.addInitScript((launcher) => {
      if (window.top !== window) return;
      const state = { bounds: null, open: true, preferredWidth: 420, side: 'left', libraryDock: 'left', assetsTop: 0, assets: { open: false, bottom: 120 } };
      const listeners = new Set();
      const width = () => state.open && state.bounds ? state.bounds.width : state.open ? Math.max(340, Math.min(state.preferredWidth, innerWidth - 640)) : 0;
      const snapshot = () => ({ ...state, width: width(), assets: { ...state.assets } });
      const place = () => {
        let column = document.getElementById('test-chat');
        if (!column && document.body) { column = document.createElement('aside'); column.id = 'test-chat'; column.dataset.studioHostPanel = ''; column.textContent = 'Conversation stays visible'; document.body.append(column); }
        if (column) { column.hidden = !state.open; column.style.cssText = `position:fixed;${state.bounds ? `left:${state.bounds.left}px;top:${state.bounds.top}px;height:${state.bounds.height}px` : `top:${32 + (state.libraryDock === 'top' && state.assets.open ? state.assetsTop : 0)}px;bottom:0;${state.side}:0`};width:${width()}px;background:#1c2024;color:#ddd;z-index:40;padding:20px;box-sizing:border-box`; }
        // The desktop host leaves only its composer over the open library.
        if (column && state.assets.open && state.libraryDock === 'chat') {
          Object.assign(column.style, { background: 'transparent', pointerEvents: 'none', color: 'transparent' });
        }
        for (const listener of listeners) listener(snapshot());
      };
      window.promptcutHost = { version: 1, name: 'Test', panel: {
        label: 'Chat', get open() { return state.open; }, get width() { return width(); }, get preferredWidth() { return state.preferredWidth; }, get side() { return state.side; }, get libraryDock() { return state.libraryDock; }, get assets() { return state.assets; },
        setOpen: open => { state.open = open; place(); }, setAssetsOpen: open => { state.assets = { ...state.assets, open }; place(); },
        setBounds: bounds => { state.bounds=bounds;place(); }, setAssetsTop: height => { state.assetsTop = height; place(); },
        setWidth: width => { state.preferredWidth = width; place(); }, setPlacement: next => { Object.assign(state,next); place(); },
        onChange: listener => { listeners.add(listener); return () => listeners.delete(listener); },
      } };
      if (launcher) {
        // The full Studio launcher is available in a conversations host
        // without the simplified Promptcut desktop panel.
        if (launcher === 'studio') delete window.promptcutHost.panel;
        window.testOpenedUrls = [];
        window.promptcutHost.conversations = {
          get: () => null, subscribe: () => () => {}, list: async () => ({ current: null, sessions: [] }),
          open: async () => {}, setTitleSlot: () => {}, setManagerSlot: () => {},
        };
        window.promptcutHost.browser = {
          address: (text) => text === 'example.test' ? 'https://example.test/' : null,
          open: async (url) => { window.testOpenedUrls.push(url); return 'web-tab'; },
        };
      }
      if (launcher !== 'studio') { addEventListener('DOMContentLoaded', place); addEventListener('resize', place); }
    }, launcher);
    await page.goto(`${studio.origin}/projects/${project.id}?key=${studio.key}`);
    if (launcher === true) await page.locator('[data-workbench-tab="cut"][aria-selected="true"]').waitFor({ state: 'attached' });
    else await page.locator(launcher ? '[data-workbench-tab="cut"][aria-selected="true"]' : '[data-work-mode="cut"]').waitFor();
    await waitForEditDock(page);
    try { await run(page); assert.deepEqual(errors, []); }
    catch (error) {
      console.error('Workspace failure:', await page.evaluate(() => ({ text: document.body.innerText.slice(-2200), profile: localStorage.getItem('promptcut.workspace.current.v3') })), errors);
      if (output) await page.screenshot({ path: join(output, 'workspace-failure.png') });
      throw error;
    }
  } finally {
    await browser?.close(); await studio?.close();
    for (const [name,value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
const library = page => page.locator('[data-workspace-library]');
const menu = page => page.locator('[data-layout-menu]');
async function waitForEditDock(page) {
  /* The shell and viewer mount before the first film frame makes the timeline available. */
  await page.waitForFunction(() => {
    const view = document.querySelector('[data-viewer-pane]')?.getBoundingClientRect();
    const timeline = document.querySelector('[data-workspace-timeline]')?.getBoundingClientRect();
    return view && timeline && timeline.height > 0 && view.bottom <= timeline.top;
  });
}
async function openLayout(page) {
  const layout = menu(page);
  if (!await layout.count()) await page.getByRole('button', { name: 'Layout', exact: true }).click();
  await layout.waitFor();
  return layout;
}
async function closeLayout(page) {
  const layout = menu(page);
  if (await layout.count()) {
    await page.keyboard.press('Escape');
    await layout.waitFor({ state: 'detached' });
  }
}
async function rect(locator) { const value = await locator.boundingBox(); assert.ok(value); return value; }
async function profile(page, mode = 'cut', { hasTree } = {}) {
  await page.waitForFunction(({ mode, hasTree }) => {
    const value = JSON.parse(localStorage.getItem('promptcut.workspace.current.v3') ?? 'null')?.arrangements?.[mode];
    return value && (hasTree === undefined || Boolean(value.tree) === hasTree);
  }, { mode, hasTree });
  return page.evaluate(mode => JSON.parse(localStorage.getItem('promptcut.workspace.current.v3')).arrangements[mode], mode);
}
/* the page's own fields (the chat's column, the library), kept once for every workbench */
const pageLayout = page => page.evaluate(() => JSON.parse(localStorage.getItem('promptcut.workspace.page.v1') ?? 'null'));
/* the chat's … menu: the column's side and the library in it or beside it, through the app's panel */
const place = (page, side, libraryDock) => page.evaluate(placement => window.promptcutHost.panel.setPlacement(placement), { side, libraryDock });
async function shot(page, name) { if (output) await page.screenshot({ path: join(output,name) }); }

const editor = page => page.locator('[data-workspace-editor]');
test("Promptcut's first layout: the library docked on the left, the picture in the middle, the chat on the right", { timeout: 45_000 }, async () => {
  await withWorkspace(async page => {
    /* the desktop's own panel starts there (apps/desktop/shell/bridge.ts layout); this page's stand-in is told so */
    await place(page, 'right', 'left');
    await page.evaluate(() => window.promptcutHost.panel.setAssetsOpen(true));
    await library(page).waitFor();
    await page.waitForFunction(() => { const c = document.getElementById('test-chat'); return c && !c.hidden && c.getBoundingClientRect().left > innerWidth / 2; });
    const lib = await rect(library(page)), viewer = await rect(page.locator('[data-viewer-pane]')), chat = await rect(page.locator('#test-chat'));
    assert.ok(lib.x + lib.width <= viewer.x + 2, `library ${JSON.stringify(lib)} left of the picture ${JSON.stringify(viewer)}`);
    assert.ok(viewer.x + viewer.width <= chat.x + 2, `picture ${JSON.stringify(viewer)} left of the chat ${JSON.stringify(chat)}`);
    assert.ok(viewer.width >= 480, `the picture keeps room: ${viewer.width}px`);
  }, { promptcutLayout: true });
});

test('the clip inspector scrolls within its pane while its tabs stay in place', { timeout: 45_000 }, async () => {
  await withWorkspace(async page => {
    await page.setViewportSize({ width: 1440, height: 620 });
    await page.locator('[data-block-id]').first().click({ position: { x: 20, y: 10 } });
    const inspector = page.locator('[data-workspace-inspector]');
    const tabs = inspector.getByRole('tablist');
    const properties = inspector.getByRole('tabpanel');
    await properties.locator('[data-section="crop"]').waitFor();
    const height = await inspector.evaluate(pane => {
      const body = pane.querySelector('[role="tabpanel"]');
      return { pane: pane.clientHeight, body: body.clientHeight, content: body.scrollHeight };
    });
    assert.ok(height.body < height.pane, `the tabs and scrollable body fit inside the pane: ${JSON.stringify(height)}`);
    assert.ok(height.content > height.body, 'the clip has properties below the visible area');
    const tabBounds = await rect(tabs);
    const bodyBounds = await rect(properties);
    await page.mouse.move(bodyBounds.x + bodyBounds.width / 2, bodyBounds.y + 30);
    await page.mouse.wheel(0, 440);
    await page.waitForFunction(() => document.querySelector('[data-workspace-inspector] [role="tabpanel"]').scrollTop > 50);
    assert.deepEqual(await rect(tabs), tabBounds);
    await page.mouse.wheel(0, -440);
    await page.waitForFunction(() => document.querySelector('[data-workspace-inspector] [role="tabpanel"]').scrollTop === 0);
  }, { hasChat: false, clips: [{ id: 'shot', src: 'assets/sample.svg', time: [0, 4] }] });
});

test('the desktop launcher opens editors and URLs, and keeps the startup editor and card order', { timeout: 60_000 }, async () => {
  await withWorkspace(async (page) => {
    const add = page.locator('[data-add-workbench]');
    const launcher = page.locator('[data-new-workbench-page]');
    const search = launcher.getByRole('searchbox');
    const options = launcher.locator('[data-mode-option]');
    const modes = () => options.evaluateAll(rows => rows.map(row => row.getAttribute('data-mode-option')));
    const selectedTab = (mode) => page.locator(`[data-workbench-tab="${mode}"][aria-selected="true"]`);
    const history = page.getByRole('button', { name: 'History', exact: true });
    await history.waitFor();

    await add.click();
    await launcher.waitFor();
    assert.equal(await history.count(), 0);
    assert.deepEqual(await modes(), ['cut', 'canvas', 'browser']);
    await search.fill('can');
    assert.deepEqual(await modes(), ['canvas']);
    await search.press('Enter');
    await selectedTab('canvas').waitFor();
    assert.equal(await history.count(), 0);

    await add.click();
    await search.fill('example.test');
    await launcher.getByRole('button', { name: /Open in Browser/ }).waitFor();
    await search.press('Enter');
    await selectedTab('browser').waitFor();
    assert.deepEqual(await page.evaluate(() => window.testOpenedUrls), ['https://example.test/']);
    assert.equal(await history.count(), 0);

    await add.click();
    await launcher.locator('[data-new-workbench-more]').click();
    const prefs = page.getByRole('dialog', { name: 'Editor preferences' });
    const start = prefs.getByLabel('Default startup editor');
    const startSaved = page.waitForResponse((res) => res.url().endsWith('/api/plugin-start'));
    await start.selectOption('canvas');
    assert.ok((await startSaved).ok());
    const orderSaved = page.waitForResponse((res) => res.url().endsWith('/api/plugin-order'));
    await prefs.getByRole('button', { name: 'Reorder Canvas' }).press('ArrowUp');
    assert.ok((await orderSaved).ok());
    assert.deepEqual(await modes(), ['canvas', 'cut', 'browser']);
    await page.keyboard.press('Escape');
    await launcher.waitFor();

    const id = await page.evaluate(async () => {
      const response = await fetch('/api/projects', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Fresh startup' }),
      });
      return (await response.json()).project.id;
    });
    const destination = new URL(page.url());
    destination.pathname = `/projects/${id}`;
    await page.goto(destination.href);
    await selectedTab('canvas').waitFor();
    assert.equal(await page.locator('[data-workbench-tab]').count(), 1);
    await add.click();
    await launcher.waitFor();
    assert.deepEqual(await modes(), ['canvas', 'cut', 'browser']);
    await launcher.locator('[data-mode-option="cut"]').click();
    await history.waitFor();
  }, { launcher: 'studio' });
});

test('the embedded editor has a compact single workspace and keeps Export accessible', async () => {
  await withWorkspace(async page => {
    assert.equal(await page.locator('html').getAttribute('data-promptcut'), 'app');
    assert.equal(await page.locator('[data-workbench-tab="cut"]').isVisible(), false);
    assert.equal(await page.locator('[data-add-workbench]').isVisible(), false);
    await page.setViewportSize({ width: 920, height: 610 });
    await page.getByRole('button', { name: 'Export', exact: true }).first().press('Enter');
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
  }, { launcher: true, clips: [{ id: 'shot', src: 'assets/sample.svg', time: [0, 4] }] });
});

test('dragging the chat edge with its library open keeps the library and active workspace aligned, the chat as wide in every workbench', { timeout: 45_000 }, async () => {
  await withWorkspace(async page => {
    let width = 0;
    for (const [mode, panel, delta] of [['cut', '[data-viewer-pane]', 120], ['canvas', '[data-studio-canvas]', 160]]) {
      if (mode === 'canvas') await showWorkbench(page, 'canvas');
      await page.evaluate(() => window.promptcutHost.panel.setAssetsOpen(true));
      await library(page).waitFor();
      await page.waitForFunction(() => JSON.parse(localStorage.getItem('promptcut.workspace.page.v1'))?.assets);
      const chat = page.locator('#test-chat');
      const start = await rect(chat);
      const seam = await rect(page.getByRole('separator', { name: 'Chat', exact: true }));
      const y = seam.y + 20;
      const x = seam.x + seam.width - 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + delta, y, { steps: 6 });
      const aligned = () => page.waitForFunction(({ width, panel, gap }) => {
        const edge = document.querySelector('#test-chat').getBoundingClientRect().right;
        return Math.abs(edge - width) <= 1
          && Math.abs(document.querySelector('[data-workspace-library]').getBoundingClientRect().right - edge) <= 1
          && Math.abs(document.querySelector(panel).getBoundingClientRect().left - edge - gap) <= 1;
      }, { width: start.width + delta, panel, gap: paneGap }, { timeout: 3500 });
      await aligned();
      await page.mouse.up();
      await aligned();
      width = start.width + delta;
      await page.waitForFunction(width => JSON.parse(localStorage.getItem('promptcut.workspace.page.v1'))?.chatWidth === width, width);
    }
    await showWorkbench(page, 'cut');
    await page.waitForFunction(({width, gap}) => document.querySelector('#test-chat').getBoundingClientRect().width === width
      && document.querySelector('[data-workspace-library]').getBoundingClientRect().width === width - gap, {width, gap: paneGap});
  });
});

async function beginEdit(page) { await openLayout(page); await menu(page).getByRole('button',{name:'Edit layout',exact:true}).click(); await editor(page).waitFor(); }
test('Cut keeps its docked panels with an older custom layout saved', { timeout: 60_000 }, async () => {
  await withWorkspace(async (page) => {
    const cut = await profile(page);
    await page.addInitScript((cut) => {
      const key = 'promptcut.workspace.current.v3';
      cut.blocks.timeline.edge = 'left';
      cut.tree = { axis: 'x', ratio: 0.5, first: { panel: 'timeline' }, second: { panel: 'viewer' } };
      localStorage.setItem(key, JSON.stringify({ version: 3, arrangements: { cut } }));
    }, cut);
    await page.reload();
    await waitForEditDock(page);
    assert.equal(await editor(page).count(), 0);
    assert.equal(await page.locator('[data-titlebar] [data-layout-trigger]').count(), 0);
    assert.equal(await page.locator('[data-workspace-seam]').count(), 0);
  });
});

test('Cut playback statistics are configured in Developer and visible only while playing', { timeout: 60_000 }, async () => {
  await withWorkspace(async (page) => {
    await page.locator('[data-plugin-settings="cut"]').click();
    const settings = page.getByRole('dialog', { name: 'Cut settings' });
    const nav = settings.getByRole('navigation');
    const search = nav.getByRole('textbox', { name: 'Search' });
    const general = nav.getByRole('button', { name: 'General', exact: true });
    const developer = nav.getByRole('button', { name: 'Developer', exact: true });
    const stats = settings.getByRole('switch', { name: 'Show playback stats' });
    await nav.getByText('Settings', { exact: true }).locator('..').getByRole('button', { name: 'Keyboard shortcuts' }).waitFor();
    await nav.getByText('Help', { exact: true }).locator('..').getByRole('button', { name: 'Developer' }).waitFor();
    await nav.locator('input:focus').waitFor();
    assert.equal(await nav.getByRole('button', { name: 'Layout', exact: true }).count(), 0);
    assert.equal(await stats.count(), 0);
    await search.fill('Smooth out slow parts');
    await general.waitFor();
    assert.equal(await developer.count(), 0);
    await search.fill('no-such-setting');
    await nav.getByText('No settings match', { exact: true }).waitFor();
    assert.equal(await nav.getByRole('button').count(), 0);
    await search.fill('show playback stats');
    await settings.getByRole('heading', { name: 'Developer', exact: true }).waitFor();
    assert.equal(await general.count(), 0);
    await developer.click();
    await search.clear();
    assert.equal(await developer.getAttribute('aria-current'), 'page');
    assert.equal(await stats.getAttribute('aria-checked'), 'false');
    await stats.click();
    assert.equal(await stats.getAttribute('aria-checked'), 'true');
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'detached' });

    const viewer = page.locator('[data-viewer-pane]');
    const overlay = viewer.locator('[data-playback-stats]');
    assert.equal(await overlay.count(), 0);
    await viewer.getByRole('button', { name: 'Play', exact: true }).click();
    await overlay.waitFor();
    assert.match(await overlay.innerText(), /^[1-9]\d* frames\/s · \d+ missed refreshes\/s · Live playback$/);
    await viewer.getByRole('button', { name: 'Pause', exact: true }).click();
    await overlay.waitFor({ state: 'detached' });
  }, { clips: [{ id: 'preview', src: 'assets/sample.svg', time: [0, 6] }] });
});

test('auto-save is set from version history and persists when it is reopened', { timeout: 60_000 }, async () => {
  await withWorkspace(async (page) => {
    const button = page.getByRole('button', { name: 'History', exact: true }).first();
    const history = page.getByRole('dialog', { name: 'Version history', exact: true });
    const autoSave = history.getByRole('switch', { name: 'Auto-save versions' });
    const ready = () => history.locator('button[role="switch"]:not(:disabled)').waitFor();
    await button.click();
    await ready();
    assert.equal(await autoSave.getAttribute('aria-checked'), 'false');
    await autoSave.click();
    await history.locator('button[role="switch"][aria-checked="true"]:not(:disabled)').waitFor();
    await page.keyboard.press('Escape');
    await history.waitFor({ state: 'detached' });
    await button.click();
    await ready();
    assert.equal(await autoSave.getAttribute('aria-checked'), 'true');
    await autoSave.click();
    await history.locator('button[role="switch"][aria-checked="false"]:not(:disabled)').waitFor();
  });
});

test('word effects keep existing timing and recover a missed save without making two undo steps', { timeout: 30000 }, async () => {
  const captions = 'WEBVTT\n\na\n00:00:00.000 --> 00:00:02.000\n<00:00:00.125>First <00:00:01.315>line\n\nb\n00:00:02.000 --> 00:00:04.000\n<i>Next words</i>\n';
  await withWorkspace(async page => {
    const cues = page.locator('[data-block-id]');
    await cues.filter({ hasText: 'First line' }).first().click();
    await page.getByText('Animation', { exact: true }).filter({ visible: true }).first().click();
    const effects = page.locator('[data-word-effects]');
    const pop = effects.locator('[data-word-effect="pop"]');
    const requests = [];
    const hold = Promise.withResolvers();
    await page.route('**/api/plugins/film/projects/*/caption-tracks/file', async route => {
      if (route.request().method() !== 'PUT') return route.continue();
      requests.push(route.request().postDataJSON());
      if (requests.length === 1) {
        await hold.promise;
        return route.fulfill({ status: 503, json: { error: 'Could not save the captions.' } });
      }
      if (requests.length === 2) {
        await route.fetch();
        return route.abort();
      }
      return route.continue();
    });
    await effects.locator('[data-word-time]').waitFor();
    await effects.locator('[data-word-effect="none"]').press('Enter');
    await pop.press('Enter');
    await effects.getByText('Saving…', { exact: true }).waitFor();
    await page.keyboard.press('Enter');
    hold.resolve();
    await effects.getByRole('alert').waitFor();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].expect, captions);
    assert.match(requests[0].text, /<00:00:00.125>First <00:00:01.315>line/);
    assert.match(requests[0].text, /<i><00:00:02.000>Next /);
    await pop.press('Enter');
    await effects.locator('[data-word-effect="pop"][aria-pressed="true"]').waitFor();
    await page.waitForFunction(() => document.querySelector('[data-word-effects]')?.getAttribute('aria-busy') === 'false');
    assert.equal(await effects.getByRole('alert').count(), 0);
    await page.keyboard.press('ControlOrMeta+z');
    await effects.locator('[data-word-time]').waitFor();
    assert.equal(requests.length, 3);
    assert.equal(requests[2].text, captions);
  }, { hasChat: false, captions, clips: [{ id: 'shot', src: 'assets/sample.svg', time: [0, 4] }] });
});

test('Custom brings advanced export settings into keyboard reach in a short window', { timeout: 30_000 }, async () => {
  await withWorkspace(async page => {
    await page.setViewportSize({ width: 920, height: 610 });
    const open = page.getByRole('button', { name: 'Export', exact: true }).first();
    await open.press('Enter');
    const advanced = page.locator('[data-export-advanced] > button');
    const visible = () => advanced.evaluate(button => {
      const box = button.getBoundingClientRect();
      return [box.top + 2, box.bottom - 2].every(y => button.contains(document.elementFromPoint(box.x + box.width / 2, y)));
    });
    await advanced.waitFor();
    assert.ok(await visible(), 'The footer must leave the Advanced button visible');
    await page.locator('[data-export-presets] button').filter({ hasText: 'Custom' }).first().press('Enter');
    await page.locator('[data-export-advanced] > button[aria-expanded=true]:focus').waitFor();
    assert.ok(await visible());
    await page.keyboard.press('Tab');
    assert.ok(await page.locator('[data-export-advanced] button:focus').count());
    assert.equal(await advanced.evaluate(el => document.activeElement === el), false);
    await page.keyboard.press('Escape');
    await advanced.waitFor({ state: 'hidden' });
    assert.ok(await open.evaluate(el => document.activeElement === el));
  }, { hasChat: false, clips: [{ id: 'shot', src: 'assets/sample.svg', time: [0, 4] }] });
});

test('a short window shows both range fields beside the preview when Part of it opens', { timeout: 30_000 }, async () => {
  await withWorkspace(async page => {
    await page.setViewportSize({ width: 920, height: 610 });
    await page.getByRole('button', { name: 'Export', exact: true }).first().press('Enter');
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Part of it', { exact: true }).press('Enter');
    for (const name of ['From', 'To']) {
      const field = dialog.getByRole('textbox', { name, exact: true });
      await field.waitFor();
      assert.ok(await field.evaluate(input => {
        const r = input.getBoundingClientRect();
        return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === input;
      }), name + ' must be visible without scrolling');
    }
    const start = dialog.getByRole('textbox', { name: 'From', exact: true });
    const handle = dialog.getByRole('slider', { name: 'Drag start' });
    await handle.press('ArrowRight');
    assert.equal(await start.inputValue(), await handle.getAttribute('aria-valuetext'));
    await handle.press('ArrowLeft');
    assert.equal(await start.inputValue(), '0');
    await start.fill('4');
    const submit = dialog.getByRole('button', { name: 'Export', exact: true });
    assert.ok(await submit.isDisabled());
    await start.fill('1.5');
    assert.ok(await submit.isEnabled());
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  }, { hasChat: false, clips: [{ id: 'shot', src: 'assets/sample.svg', time: [0, 4] }] });
});

test('image export replaces a failed preview with Retry and redraws only missing frames', { timeout: 30_000 }, async () => {
  await withWorkspace(async page => {
    const pending = Promise.withResolvers();
    let first, attempts = 0;
    const counts = new Map();
    await page.route('**/api/projects/*/media?what=frame*', async route => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('path') !== 'film.html') return route.continue();
      const ms = url.searchParams.get('ms');
      first ??= ms;
      counts.set(ms, (counts.get(ms) ?? 0) + 1);
      if (ms === first && ++attempts === 1) {
        await pending.promise;
        return route.fulfill({ status: 503 });
      }
      return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="18"><rect width="32" height="18" fill="blue"/></svg>' });
    });
    const dialog = page.getByRole('dialog');
    try {
      await page.getByRole('button', { name: 'Export', exact: true }).first().press('Enter');
      await dialog.getByText('Images', { exact: true }).first().click();
      await dialog.getByText('Loading preview…', { exact: true }).waitFor();
      await dialog.locator('[data-filmstrip][aria-busy=true]').waitFor();
    } finally {
      pending.resolve();
    }
    const retry = dialog.getByRole('button', { name: 'Retry preview' });
    await retry.waitFor();
    await dialog.locator('[data-filmstrip][aria-busy=false]').waitFor();
    assert.equal(attempts, 1);
    await retry.press('Enter');
    await dialog.getByText('Couldn’t load this frame.').waitFor({ state: 'hidden' });
    await dialog.locator('[data-frame-loading]').waitFor({ state: 'hidden' });
    assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)), 'Retry should keep the keyboard in the picker');
    assert.equal(attempts, 2);
    assert.ok(counts.size > 1);
    for (const [ms, count] of counts) if (ms !== first) assert.equal(count, 1);
    assert.equal(await dialog.getByRole('button', { name: 'Retry preview' }).count(), 0);
  }, { hasChat: false, clips: [{ id: 'shot', src: 'assets/sample.svg', time: [0, 4] }] });
});

test('a mistyped file size or bitrate cannot silently export with an older target', { timeout: 30_000 }, async () => {
  await withWorkspace(async page => {
    await page.getByRole('button', { name: 'Export', exact: true }).first().press('Enter');
    const dialog = page.getByRole('dialog');
    const submit = dialog.getByRole('button', { name: 'Export', exact: true });
    await dialog.getByText('File size', { exact: true }).click();
    const size = dialog.getByRole('textbox', { name: 'File size (MB)' });
    await size.fill('3');
    assert.ok(await submit.isEnabled());
    for (const value of ['', '0', '-2', '1.5.2', '0.001']) {
      await size.fill(value);
      await size.press('Tab');
      assert.equal(await size.inputValue(), value);
      assert.equal(await size.getAttribute('aria-invalid'), 'true');
      assert.ok(await submit.isDisabled());
    }
    await size.fill('2.5');
    assert.equal(await size.getAttribute('aria-invalid'), 'false');
    assert.ok(await submit.isEnabled());
    await dialog.getByText('Bitrate', { exact: true }).click();
    const rate = dialog.getByRole('textbox', { name: 'Bitrate (Mb/s)' });
    await rate.fill('201');
    assert.ok(await submit.isDisabled());
    await rate.fill('invalid');
    assert.ok(await submit.isDisabled());
    await dialog.getByText('High', { exact: true }).click();
    assert.ok(await submit.isEnabled());
    await dialog.getByText('File size', { exact: true }).click();
    assert.equal(await size.inputValue(), '2.5');
    assert.ok(await submit.isEnabled());
  }, { hasChat: false, clips: [{ id: 'shot', src: 'assets/sample.svg', time: [0, 4] }] });
});

test('export keeps keyboard focus, recovers a lost receipt, and reports a failed cancellation before retrying', { timeout: 40_000 }, async () => {
  await withWorkspace(async page => {
    const dialog = page.getByRole('dialog');
    const tray = page.locator('[data-export-queue]');
    let job, starts = 0, stops = 0, retries = 0;
    await page.route('**/api/plugins/film/projects/*/exports**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const project = url.pathname.split('/')[5];
      if (request.method() === 'GET' && url.searchParams.get('view') === 'queue') {
        return route.fulfill({ json: { exports: job ? [job] : [] } });
      }
      if (request.method() === 'DELETE') {
        if (++stops === 1) return route.fulfill({ status: 503, json: { error: 'busy' } });
        job = { ...job, status: 'cancelled', version: 2 };
        return route.fulfill({ json: {} });
      }
      if (request.method() !== 'POST') return route.continue();
      if (url.pathname.endsWith('/retry')) {
        retries++;
        job = { ...job, retryOf: job.id, id: 'two', version: 0, status: 'running', at: Date.now() };
        return route.fulfill({ json: { export: job } });
      }
      starts++;
      const { submission, filmRev, jobs } = request.postDataJSON();
      assert.ok(submission, 'Each export submission needs a receipt');
      assert.ok(filmRev, 'The dialog must wait for the saved edit before exporting');
      job = { project, filmRev, submission, ask: jobs[0], id: 'one', kind: 'video', version: 1, name: 'Workspace',
        at: Date.now(), phase: 'rendering', status: 'running', progress: 0.3, framesDone: 7, framesTotal: 24, outputs: [] };
      return route.abort();
    });
    await page.getByRole('button', { name: 'Export', exact: true }).first().press('Enter');
    const submit = dialog.getByRole('button', { name: 'Export', exact: true });
    await submit.press('Tab');
    assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)));
    await submit.press('Enter');
    await tray.getByText('7 of 24 frames').waitFor();
    assert.equal(await dialog.count(), 0);
    const cancel = tray.getByRole('button', { name: 'Cancel' });
    await cancel.press('Enter');
    await tray.getByRole('alert').waitFor();
    await cancel.press('Enter');
    await tray.getByRole('button', { name: 'Retry' }).press('Enter');
    await tray.getByRole('progressbar').waitFor();
    assert.equal(await tray.locator('li').count(), 1);
    assert.deepEqual([starts, stops, retries], [1, 2, 1]);
  }, { hasChat: false, clips: [{ id: 'shot', src: 'assets/sample.svg', time: [0, 4] }] });
});

test('export progress stays in the title bar as the workspace changes', { timeout: 60_000 }, async () => {
  await withWorkspace(async page => {
    await page.route('**/api/plugins/film/projects/*/exports?view=queue', route => route.fulfill({ json: { exports: [{
      id: 'active', label: 'Wide export', kind: 'video', status: 'running', phase: 'rendering',
      progress: 0.42, phaseProgress: 0.42, framesDone: 42, framesTotal: 100, rate: 30, etaMs: 2000, encoder: 'h264', outputs: [],
    }] } }));
    await page.reload();
    const badge = page.locator('[data-titlebar] [data-export-queue-trigger]');
    const queue = page.locator('[data-export-queue]');
    await badge.waitFor();
    assert.match(await badge.innerText(), /42%/);
    assert.equal(await queue.count(), 0, 'progress does not open an overlay by itself');

    await place(page, 'right', 'chat');
    for (const mode of ['cut', 'canvas']) {
      await page.locator(`[data-work-mode="${mode}"]`).waitFor();
      await badge.click();
      await queue.getByText('Wide export').waitFor();
      const card = await rect(queue), anchor = await rect(badge);
      assert.ok(card.y >= anchor.y + anchor.height && card.y < 60);
      assert.ok(card.x >= 12 && card.x + card.width <= page.viewportSize().width - 12);
      assert.equal(await queue.getByRole('button', { name: 'Cancel' }).evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }), true, 'the chat pane cannot cover the export actions');
      await page.keyboard.press('Escape');
      await queue.waitFor({ state: 'detached' });
      if (mode === 'cut') {
        await page.setViewportSize({ width: 900, height: 640 });
        await showWorkbench(page, 'canvas');
      }
    }
  });
});

test('Canvas hides layout and version history while keeping saved layouts', { timeout: 60_000 }, async () => {
  await withWorkspace(async (page) => {
    const toolbar = page.locator('[data-titlebar]');
    const history = toolbar.getByRole('button', { name: 'History', exact: true });
    await history.waitFor();
    await showWorkbench(page, 'canvas');
    const canvas = { ...await profile(page, 'canvas'), tree: { panel: 'canvas' } };
    await page.addInitScript(layout => {
      if (window.top !== window) return;
      const key = 'promptcut.workspace.current.v3';
      const stored = JSON.parse(localStorage.getItem(key));
      stored.arrangements.canvas = layout;
      localStorage.setItem(key, JSON.stringify(stored));
    }, canvas);
    await page.reload();
    await page.locator('[data-work-mode="canvas"]').waitFor();
    await page.locator('[data-studio-canvas][data-canvas-ready="1"]').waitFor();
    assert.equal(await toolbar.locator('[data-layout-trigger], [data-plugin-settings="canvas"]').count(), 0);
    assert.equal(await history.count(), 0);
    assert.deepEqual(await profile(page, 'canvas'), canvas);
    await showWorkbench(page, 'cut');
    await waitForEditDock(page);
    assert.deepEqual(await profile(page, 'canvas'), canvas);
    await history.waitFor();
  });
});

test('named layouts keep split trees through updates, rename, undo deletion, import and export', { timeout:60_000 },async()=>{
  await withWorkspace(async page=>{
    await page.route('**/api/plugins', async route => {
      const response = await route.fetch();
      const body = await response.json();
      const plugins = body.plugins.map(plugin => plugin.id === 'cut' ? { ...plugin, fixedLayout: false } : plugin);
      await route.fulfill({ response, json: { ...body, plugins } });
    });
    await page.reload();
    await beginEdit(page);
    await editor(page).getByRole('button',{name:'Done',exact:true}).click();
    const layout=await openLayout(page);
    await layout.getByRole('button',{name:'Save current layout',exact:true}).click();
    await layout.getByRole('textbox',{name:'Layout name'}).fill('My edit');await layout.getByRole('button',{name:'Save',exact:true}).click();
    assert.equal(await layout.getByRole('button',{name:'My edit',exact:true}).getAttribute('aria-pressed'),'true');
    await layout.getByRole('button',{name:'Options for My edit'}).click();await layout.getByRole('button',{name:'Rename',exact:true}).click();
    await layout.getByRole('textbox',{name:'Layout name'}).fill('Cutting');await layout.getByRole('button',{name:'Save',exact:true}).click();
    const download=page.waitForEvent('download');await layout.getByRole('button',{name:'Export',exact:true}).click();const exported=await download;
    await layout.getByRole('button',{name:'Options for Cutting'}).click();await layout.getByRole('button',{name:'Delete',exact:true}).click();
    await layout.getByRole('button',{name:'Undo delete',exact:true}).click();
    await layout.getByRole('button',{name:'Restore default layout',exact:true}).click();await layout.getByRole('button',{name:'Cutting',exact:true}).click();
    assert.equal(await layout.getByRole('button',{name:'Cutting',exact:true}).getAttribute('aria-pressed'),'true');
    await layout.locator('input[type=file]').setInputFiles(await exported.path());
    assert.equal(await layout.getByRole('button',{name:'Cutting',exact:true}).count(),1);
    await shot(page,'workspace-menu-redesign.png');
    await closeLayout(page);
    assert.ok((await profile(page, 'cut', { hasTree: true })).tree);
  });
});

test('the library\'s place is the app\'s: over the chat or above it, set from the chat\'s menu, the same in every workbench, kept', {timeout:60_000},async()=>{
  await withWorkspace(async page=>{
    await page.evaluate(()=>window.promptcutHost.panel.setAssetsOpen(true));
    await library(page).waitFor();
    const chat=await rect(page.locator('#test-chat'));
    const over=await rect(library(page));
    assert.ok(Math.abs(over.x-chat.x-paneGap)<=1&&Math.abs(over.width-chat.width+paneGap)<=1,'in the chat: over its column');
    assert.ok(await library(page).evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }), 'the library receives clicks above the chat');
    await place(page,'left','top');
    const split=()=>page.waitForFunction(gap=>{const chat=document.querySelector('#test-chat').getBoundingClientRect(),lib=document.querySelector('[data-workspace-library]')?.getBoundingClientRect(),view=document.querySelector('[data-viewer-pane],[data-studio-canvas]')?.getBoundingClientRect();
      return lib&&lib.width>0&&Math.abs(lib.left-chat.left-gap)<=1&&Math.abs(lib.width-chat.width+gap)<=1&&Math.abs(lib.bottom-chat.top)<=4&&chat.bottom===innerHeight&&view&&view.left>=chat.right-1;},paneGap);
    await split();
    const above=await rect(library(page));
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('promptcut.workspace.page.v1')??'null')?.libraryDock==='top');
    /* sized from its foot: the chat below follows */
    const seam=library(page).getByRole('separator',{name:'Resize library',exact:true});
    await seam.focus();await page.keyboard.press('ArrowDown');
    await page.waitForFunction(height=>document.querySelector('[data-workspace-library]').getBoundingClientRect().height>height,above.height);
    await split();
    const taller=await rect(library(page));
    await showWorkbench(page,'canvas');
    await page.waitForFunction(()=>document.querySelector('[data-studio-canvas]')?.dataset.canvasReady==='1');
    assert.deepEqual(await rect(library(page)),taller,'every workbench has it in the same place');
    for(let i=0;i<2;i++){
      await page.evaluate(()=>window.promptcutHost.panel.setAssetsOpen(false));
      await library(page).waitFor({state:'hidden'});
      await page.waitForFunction(()=>document.querySelector('#test-chat').getBoundingClientRect().top<=33,null,{timeout:3500});
      await page.evaluate(()=>window.promptcutHost.panel.setAssetsOpen(true));
      await split();
      assert.deepEqual(await rect(library(page)),taller,'opening it again never moves it');
    }
    await page.reload();await page.locator('[data-work-mode]').first().waitFor();
    assert.equal((await pageLayout(page)).libraryDock,'top','kept');
    assert.equal(await page.evaluate(()=>window.promptcutHost.panel.libraryDock),'top','told to the app as it starts');
    /* The current desktop also supports an independent left dock. */
    await place(page,'left','left');
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('promptcut.workspace.page.v1')??'null')?.libraryDock==='left');
    await place(page,'left','chat');
    await page.evaluate(()=>window.promptcutHost.panel.setAssetsOpen(true));
    await page.waitForFunction(gap=>{const chat=document.querySelector('#test-chat').getBoundingClientRect(),lib=document.querySelector('[data-workspace-library]')?.getBoundingClientRect();return lib&&Math.abs(lib.left-chat.left-gap)<=1&&Math.abs(lib.width-chat.width+gap)<=1&&lib.height>chat.height-40;},paneGap);
  });
});

test('Media keeps import progress across tabs and retries only the failed file by keyboard', { timeout: 35_000 }, async () => {
  await withWorkspace(async page => {
    const names = ['one.svg', 'two.svg', 'three.svg'];
    const paths = names.map(name => join(process.env.PROMPTCUT_HOME, name));
    await mkdir(process.env.PROMPTCUT_HOME, { recursive: true });
    for (const path of paths) await writeFile(path, '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><circle r="6" /></svg>');
    const sent = [];
    let release;
    const pause = new Promise(resolve => { release = resolve; });
    await page.route('**/api/pick-files', route => route.fulfill({ json: { paths } }));
    await page.route('**/files/bring', async route => {
      const [file] = route.request().postDataJSON().paths;
      sent.push(file);
      if (sent.length === 1) await pause;
      if (sent.length === 2) return route.fulfill({ status: 503, json: { error: 'Drive disconnected' } });
      return route.fallback();
    });
    const media = page.getByRole('button', { name: 'Media', exact: true }).first();
    try {
      await media.click();
      await page.getByRole('button', { name: 'Add files', exact: true }).press('Enter');
      await page.getByText('Import files…', { exact: true }).click();
      const progress = page.locator('[data-import-progress]');
      await progress.waitFor();
      assert.match(await progress.innerText(), /2 queued/);
      await page.getByRole('button', { name: 'Auto', exact: true }).first().click();
      await progress.waitFor({ state: 'hidden' });
      await media.click();
      await progress.waitFor();
      assert.equal(await page.locator('[data-media-upload]').count(), 3);
    } finally { release(); }
    const retry = page.getByRole('button', { name: 'Retry two.svg' });
    await page.locator('[data-media-path="assets/three.svg"]').waitFor();
    await retry.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.locator('[data-media-path="assets/two.svg"]').waitFor();
    await page.locator('[data-media-upload]').first().waitFor({ state: 'hidden' });
    assert.deepEqual(sent, [...paths, paths[1]]);
    assert.equal(await page.locator('[data-import-failed]').count(), 0);
    assert.equal(await page.locator('[data-browser-toolbar]:focus').count(), 1);
  }, { promptcutLayout: true, clips: [{ id: 'shot', src: 'assets/sample.svg', time: [0, 4] }] });
});

test('the narrow transition inspector opens by keyboard, previews without writing and undoes a removal', { timeout: 30_000 }, async () => {
  await withWorkspace(async page => {
    const disk = () => readFile(join(process.env.PROMPTCUT_LIBRARY, 'Workspace', 'film.html'), 'utf8');
    const initial = await disk();
    await page.setViewportSize({ width: 920, height: 610 });
    const transition = page.locator('[data-transition="dip-black"]');
    await transition.press('Enter');
    const length = page.getByRole('textbox', { name: 'Length', exact: true });
    assert.equal(await length.inputValue(), '0.5');
    const replay = page.getByRole('button', { name: 'Preview transition', exact: true });
    await replay.press('Enter');
    await page.getByRole('button', { name: 'Pause playback', exact: true }).waitFor();
    await replay.waitFor();
    assert.equal(await replay.evaluate(el => el.matches(':focus')), true);
    assert.equal(await disk(), initial);
    await length.fill('0.8');
    await length.press('Enter');
    await page.locator('[data-transition][title*="0.80"]').waitFor();
    await page.locator('[data-transition-remove]').press('Enter');
    await transition.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: /^Undo/ }).first().click();
    await page.locator('[data-transition][title*="0.80"]').waitFor();
    await transition.press('Space');
    assert.equal(await length.inputValue(), '0.8');
  }, { promptcutLayout: true, hasChat: false, clips: [
    { id: 'first', src: 'assets/sample.svg', time: [0, 3], overrides: [{ fade: [0, 0.25] }] },
    { id: 'second', src: 'assets/sample.svg', time: [0, 3], at: 3, overrides: [{ fade: [0.25, 0] }] },
  ] });
});

test('export waits for both files of a timeline undo and stops on a refused write', { timeout: 30_000 }, async () => {
  const captions = 'WEBVTT\n\na\n00:00:00.000 --> 00:00:02.000\nFirst line\n\nb\n00:00:02.000 --> 00:00:04.000\nNext line\n';
  await withWorkspace(async page => {
    const root = join(process.env.PROMPTCUT_LIBRARY, 'Workspace');
    const files = () => Promise.all(['film.html', 'assets/words.vtt'].map(name => readFile(join(root, name), 'utf8')));
    const initial = await files();
    const shot = page.locator('[data-block-id]:not([data-block-kind=caption])').nth(1);
    const line = page.locator('[data-block-id]').filter({ hasText: 'Next line' }).first();
    await line.waitFor();
    await shot.click();
    await line.click({ modifiers: ['Shift'] });
    await page.keyboard.press('Backspace');
    await shot.waitFor({ state: 'detached' });
    await line.waitFor({ state: 'detached' });
    await page.locator('[data-save-state=saved]').waitFor();
    const edited = await files();
    assert.notEqual(edited[0], initial[0]);
    assert.notEqual(edited[1], initial[1]);

    const submissions = [];
    const ranges = [];
    await page.route('**/api/plugins/film/projects/*/exports', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      submissions.push(await files());
      ranges.push(route.request().postDataJSON().jobs[0].range);
      return route.fulfill({ status: 409, json: { error: 'Reached export boundary.' } });
    });
    for (const refuse of [true, false]) {
      const captionsWritten = Promise.withResolvers();
      const resume = Promise.withResolvers();
      await page.route('**/api/plugins/film/projects/*/caption-tracks/file', async route => {
        const response = await route.fetch();
        captionsWritten.resolve();
        await resume.promise;
        return route.fulfill({ response });
      }, { times: 1 });
      if (refuse) await page.route('**/api/plugins/film/projects/*/edit', route =>
        route.fulfill({ status: 503, json: { error: 'Save refused.' } }), { times: 1 });
      await page.keyboard.press('ControlOrMeta+z');
      try {
        await captionsWritten.promise;
        await page.locator('[data-save-state=saving]').waitFor();
        assert.deepEqual(await files(), [edited[0], initial[1]]);
        await page.getByRole('button', { name: 'Export', exact: true }).first().press('Enter');
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('button', { name: 'Export', exact: true }).press('Enter');
        const waiting = dialog.getByText('Finishing edits…', { exact: true }).first();
        await waiting.waitFor();
        if (!refuse) {
          // Dismissing and reopening during the same save must not submit
          // the cancelled request or clear the second one's progress.
          await dialog.getByRole('button', { name: 'Cancel', exact: true }).press('Enter');
          await dialog.waitFor({ state: 'hidden' });
          await page.getByRole('button', { name: 'Export', exact: true }).first().press('Enter');
          await dialog.getByRole('button', { name: 'Export', exact: true }).press('Enter');
          await waiting.waitFor();
        }
        assert.equal(submissions.length, 0);
      } finally {
        resume.resolve();
      }
      if (refuse) {
        await page.getByRole('dialog').getByText(/timeline could not be restored/).waitFor();
        assert.deepEqual(await files(), edited);
        assert.equal(submissions.length, 0);
        await page.keyboard.press('Escape');
      } else {
        await page.getByRole('dialog').getByText('Reached export boundary.').waitFor();
        assert.deepEqual(submissions, [initial]);
      }
    }

    // Redo removes the last two seconds. A partial export confirmed while
    // the subtitles are saving must not silently end at the new boundary.
    await page.keyboard.press('Escape');
    const written = Promise.withResolvers();
    const release = Promise.withResolvers();
    await page.route('**/api/plugins/film/projects/*/caption-tracks/file', async route => {
      const response = await route.fetch();
      written.resolve();
      await release.promise;
      return route.fulfill({ response });
    }, { times: 1 });
    const dialog = page.getByRole('dialog');
    const submit = dialog.getByRole('button', { name: 'Export', exact: true });
    const to = dialog.getByLabel('To', { exact: true });
    try {
      await page.keyboard.press('ControlOrMeta+Shift+z');
      await written.promise;
      await page.getByRole('button', { name: 'Export', exact: true }).first().press('Enter');
      await dialog.getByText('Part of it', { exact: true }).press('Enter');
      await dialog.getByLabel('From', { exact: true }).fill('1');
      await to.fill('4');
      await submit.press('Enter');
      await dialog.getByText('Updating duration…', { exact: true }).waitFor();
      assert.equal(submissions.length, 1);
    } finally {
      release.resolve();
    }
    await dialog.getByText(/The timeline changed/).waitFor();
    await dialog.locator('[data-export-reason]').waitFor();
    assert.ok(await submit.isDisabled());
    assert.equal(submissions.length, 1);
    await to.fill('2');
    await submit.press('Enter');
    await dialog.getByText('Reached export boundary.').waitFor();
    assert.deepEqual(ranges, [undefined, [1, 2]]);
    assert.deepEqual(submissions, [initial, edited]);
  }, { promptcutLayout: true, hasChat: false, captions, clips: [
    { id: 'first', src: 'assets/sample.svg', time: [0, 2] },
    { id: 'second', src: 'assets/sample.svg', time: [0, 2], at: 2 },
  ] });
});
