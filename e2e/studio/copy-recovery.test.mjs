/** Exercise the real Auto panel and its keyboard handlers with a local, delayed Studio transport. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

async function autoPanel(t) {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PROMPTCUT_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 520 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(3500);
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<style>body{font:14px system-ui;--bg:#fff;--text:#222;--accent:#1260ab;--on-accent:white}</style>' }));
  await page.goto('http://localhost/');
  const source = await readFile(new URL('../../plugins/autocut/ui.js', import.meta.url), 'utf8');
  return { page, errors, source };
}

test('Copy Style recovery retries just the interrupted request, never a generic edit', async (t) => {
  const { page, errors, source } = await autoPanel(t);
  const mock = `
    const chat = {}, open = () => {}, openSettings = section => { window.openedSection = section; }, toast = () => {};
    const projectEvents = () => () => {};
    window.imports = [];
    const project = (id) => ({
      subscribe: () => () => {},
      importFiles: ([file], options) => {
        window.imports.push([id, file.name, options.into]);
        options.onProgress(0, 0.4);
        return new Promise((resolve) => { window.finishImport = resolve; });
      },
    });
    const modules = { cuts: {}, mirror: {}, look: {}, captions: {}, broll: {} };
    const pluginApi = () => ({
      events: () => () => {},
      get: async (route) => route === 'recipes' ? {recipes:{'x-edit': {modules}}}
        : route.endsWith('/like-video') ? window.likeVideo
        : route.endsWith('/modules') ? window.reply : {none:true},
      post: (route, payload) => {
        window.posts.push({route, payload});
        return new Promise((_, reject) => { window.refuse = reject; });
      },
    });
    window.posts = [];
    customElements.define('test-auto-panel', PromptcutModules);
  `;
  await page.addScriptTag({ type: 'module', content: source.replace(/^import .* from 'promptcut\/studio';/m, '') + mock });
  const show = async (name, operation, status, saved, applied = false) => {
    await page.evaluate(({ name, operation, status, saved, applied }) => {
      window.reply = { problem: applied ? null : 'empty', applied, report: applied ? {} : null,
        lastRun: { operation, requestId: 'original', status, error: 'Reference could not be read.' } };
      if (saved) localStorage.setItem('promptcut.reel.' + name, JSON.stringify(saved));
      const panel = document.querySelector('test-auto-panel') ?? document.createElement('test-auto-panel');
      panel.setAttribute('project-id', name);
      if (!panel.isConnected) document.body.append(panel);
    }, { name, operation, status, saved, applied });
    await page.getByRole('status').waitFor();
    assert.equal(await page.locator('[data-go], [data-replace]').count(), 0);
  };
  const retry = page.getByRole('button', { name: 'Retry style copy' });
  const saved = { requestId: 'original', reference: 'assets/inspiration/intro.mp4', replace: true };
  await show('a', 'like-video', 'failed', { ...saved, operation: 'like-video' });
  await retry.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  const posts = () => page.evaluate(() => window.posts);
  const [first] = await posts();
  assert.equal((await posts()).length, 1);
  assert.equal(first.route, 'projects/a/like-video');
  assert.notEqual(first.payload.requestId, saved.requestId);
  assert.deepEqual(first.payload, { requestId: first.payload.requestId, reference: saved.reference });
  await page.evaluate(() => window.refuse(new Error('Another edit is running.')));
  await page.getByText('Another edit is running.').waitFor();
  await retry.waitFor();
  await page.evaluate(() => document.querySelector('test-auto-panel').load());
  await page.getByText('Reference could not be read.').waitFor();
  await retry.waitFor();
  // A legacy reel request has no operation field. It may have switched to speech analysis mid-run.
  await show('b', 'like-video', 'stopped', { ...saved, brief: 'Show the process', length: 30 });
  await retry.click();
  const second = (await posts())[1];
  assert.equal(second.route, 'projects/b/reel');
  assert.deepEqual(second.payload, { requestId: second.payload.requestId, reference: saved.reference, brief: 'Show the process', length: 30 });
  await show('c', 'like-video', 'failed', { ...saved, requestId: 'older' });
  await page.evaluate(() => window.refuse(new Error('Late reply from b')));
  assert.equal(await retry.count(), 0);
  assert.equal(await page.getByText('Late reply from b').count(), 0);
  await show('d', 'reel', 'failed', saved, true);
  assert.equal(await retry.count(), 0);
  assert.equal(await page.locator('[data-choose-reference]').count(), 0);
  await page.evaluate(async () => {
    window.likeVideo = { source: 'take.mp4', recipeBy: 'rules', reelOptions: { length: 15, brief: 'Show <the process>' } };
    window.reply = { source: 'take.mp4', report: { duration_before: 16.5, duration_after: 16.5 }, applied: true,
      lastRun: { status: 'done', requestId: 'original', operation: 'like-video' } };
    await document.querySelector('test-auto-panel').load();
  });
  await page.locator('[data-copy-defaults]').waitFor();
  const preview = page.getByRole('button', { name: 'Play first cut' });
  await page.setViewportSize({ width: 560, height: 190 });
  assert.ok(await preview.evaluate((button) => {
    const r = button.getBoundingClientRect();
    return button.contains(button.getRootNode().elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }), 'review the first cut without scrolling in a short panel');
  await page.setViewportSize({ width: 360, height: 520 });
  const settings = page.locator('[data-copy-summary]');
  await settings.focus();
  await page.keyboard.press('Enter');
  await page.evaluate(() => document.querySelector('test-auto-panel').draw());
  await page.getByText('15 s · Show <the process>').waitFor();
  assert.ok(await settings.evaluate((el) => el.matches(':focus')));
  assert.equal(await page.evaluate(() => localStorage.getItem('promptcut.reel.d')), null);
  await preview.press('Enter');
  // Until the viewer accepts playback, keep the review action available.
  await preview.waitFor();
  await page.evaluate(() => window.addEventListener('promptcut:preview-cut', event => {
    window.reviewProject = event.detail.projectId;
    event.preventDefault();
  }, { once: true }));
  await preview.press('Enter');
  assert.equal(await page.evaluate(() => window.reviewProject), 'd');
  assert.equal(await preview.count(), 0);
  assert.equal((await posts()).length, 2);

  const link = { ...saved, reference: 'https://example.invalid/private', brief: 'Save the reveal', length: 15 };
  const pick = page.locator('[data-reference-file]');
  const choose = () => pick.setInputFiles({ name: 'new.mp4', mimeType: 'video/mp4', buffer: Buffer.from('fake video') });
  const confirm = page.getByRole('button', { name: 'Copy style from this file' });
  await show('e', 'reel', 'failed', link);
  await pick.setInputFiles({ name: 'empty.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(0) });
  await page.getByRole('alert').waitFor();
  await choose();
  await page.locator('[data-clear-reference]').click();
  assert.equal(await confirm.count(), 0);
  await choose();
  assert.deepEqual(await page.evaluate(() => window.imports), []);
  await confirm.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.getByText('Importing reference · 40%').waitFor();
  assert.deepEqual(await page.evaluate(() => window.imports), [['e', 'new.mp4', 'assets/inspiration']]);
  for (const soundtrack of ['none', 'original', 'match']) {
    await show('with-music', 'reel', 'failed', { ...link, musicOnly: true, soundtrack });
    assert.equal(await page.evaluate(() => document.querySelector('test-auto-panel').reelRequest()?.body.soundtrack), soundtrack);
  }
  await show('f', 'reel', 'failed', { ...link, musicOnly: true });
  await page.evaluate(async () => {
    window.reply.lastRun.error = 'This reference needs a music track.';
    await document.querySelector('test-auto-panel').load();
  });
  await page.getByText('Choose a music reference').waitFor();
  await page.evaluate(() => window.finishImport(['assets/inspiration/e.mp4']));
  assert.equal((await posts()).length, 2);
  await choose();
  await confirm.click();
  await page.evaluate(() => window.finishImport(['assets/inspiration/f.mp4']));
  const third = (await posts())[2];
  assert.equal(third.route, 'projects/f/reel');
  assert.deepEqual(third.payload, { reference: 'assets/inspiration/f.mp4', musicOnly: true, brief: link.brief, length: 15, requestId: third.payload.requestId });
  assert.equal((await posts()).length, 3);
  await show('g', 'like-video', 'failed', link);
  await page.evaluate(async () => {
    window.reply.lastRun.error = 'No speech track found. Add a video with your voice and try again.';
    await document.querySelector('test-auto-panel').load();
  });
  await page.getByRole('button', { name: 'Choose speaking clip' }).waitFor();
  await choose();
  await page.getByRole('button', { name: 'Add clip and retry' }).press('Enter');
  await page.evaluate(() => window.finishImport(['assets/new.mp4']));
  assert.deepEqual(await page.evaluate(() => window.imports.at(-1)), ['g', 'new.mp4', 'assets']);
  assert.equal((await posts())[3].payload.reference, link.reference);
  await show('need-speech', 'like-video', 'failed', { ...saved, operation: 'like-video' });
  await page.evaluate(async () => {
    window.reply.lastRun.error = 'Speech isn’t set up.';
    await document.querySelector('test-auto-panel').load();
  });
  const setup = page.getByRole('button', { name: 'Set up speech', exact: true });
  const closeSetup = (ready) => page.evaluate(value => window.dispatchEvent(new CustomEvent(
    'promptcut:speech-setup', { detail: { ready: value, returning: true } },
  )), ready);
  const previous = (await posts()).length;
  await setup.press('Enter');
  assert.equal(await page.evaluate(() => window.openedSection), 'speech');
  await closeSetup(false);
  assert.equal(await setup.count(), 1);
  await setup.press('Enter');
  const progress = (message) => page.evaluate(text => window.dispatchEvent(new CustomEvent(
    'promptcut:speech-setup', { detail: { running: true, message: text } },
  )), message);
  await progress('Downloading · 30%');
  await page.getByText('Downloading · 30%', { exact: true }).waitFor();
  await progress('Downloading · 70%');
  await page.getByText('Downloading · 70%', { exact: true }).waitFor();
  assert.equal(await retry.count(), 0);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('promptcut:speech-setup', {
    detail: { failed: true, message: 'Your Mac ran out of space. Free some up, then Retry.' },
  })));
  await page.getByRole('alert').filter({ hasText: 'ran out of space' }).waitFor();
  assert.equal(await retry.count(), 0);
  assert.equal((await posts()).length, previous);
  await page.getByRole('button', { name: 'Review setup' }).press('Enter');
  await progress('Downloading · 80%');
  await page.getByRole('button', { name: 'View download' }).focus();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('promptcut:speech-setup', {
    detail: { ready: true, returning: false },
  })));
  await page.getByText('Speech recognition is ready').waitFor();
  await page.waitForFunction(() => document.querySelector('test-auto-panel').shadowRoot.activeElement?.hasAttribute('data-reel-again'));
  assert.equal((await posts()).length, previous);
  assert.equal(await setup.count(), 0);
  assert.equal(await page.locator('[data-go]').count(), 0);

  await show('h', 'like-video', 'stopped', link, true);
  await page.evaluate(async () => {
    Object.assign(window.reply.lastRun, { keptCut: true, stoppedAt: 'voice' });
    await document.querySelector('test-auto-panel').load();
  });
  await page.getByText(/Voice cleanup stopped/).waitFor();
  assert.equal(await retry.count(), 0);
  // Stop must stay pending across progress redraws. A missed reply leaves a
  // keyboard retry for the exact same run, never a second edit.
  await page.evaluate(() => {
    const panel = document.querySelector('test-auto-panel');
    panel.follow('running', Date.now(), 'like-video');
    panel.draw();
  });
  const stop = page.getByRole('button', { name: 'Stop', exact: true });
  await stop.press('Enter');
  await page.evaluate(() => document.querySelector('test-auto-panel').onEvent({
    type: 'progress', operation: 'like-video', requestId: 'running', step: 'reference', status: 'running',
  }));
  await page.getByRole('button', { name: 'Stopping…' }).waitFor();
  await page.keyboard.press('Enter');
  const attempts = async () => (await posts()).filter(p => p.route.endsWith('/stop'));
  assert.equal((await attempts()).length, 1);
  await page.evaluate(() => window.refuse(new Error('Offline')));
  await page.getByText('No reply to Stop').waitFor();
  const again = page.getByRole('button', { name: 'Retry stop' });
  assert.equal(await again.evaluate(b => b.matches(':focus')), true);
  await page.keyboard.press('Enter');
  assert.deepEqual((await attempts()).map(p => p.payload), [{ requestId: 'running' }, { requestId: 'running' }]);
  assert.deepEqual(errors, []);
});

test('Look panel keeps keyboard edits separate from an explicit recut', async (t) => {
  const { page, errors, source } = await autoPanel(t);
  const mock = `
    const chat = {}, open = () => {}, openSettings = () => {}, toast = () => {};
    const project = () => ({subscribe: () => () => {}}), projectEvents = () => () => {};
    const modules = { cuts: {}, mirror: {}, captions: {}, broll: {}, sound: {}, sfx: {},
      look: { on: true, path: 'looks/luts/promptcut-moody-night-12345678.cube', strength: 80 } };
    window.posts = [];
    window.keys = [];
    window.addEventListener('keydown', e => window.keys.push(e.key));
    const pluginApi = () => ({
      events: () => () => {},
      get: async route => route === 'recipes' ? { looks: ['moody-night'], lookNames: { 'moody-night': 'Moody night' } }
        : route.endsWith('/modules') ? { applied: true, clipId: 'host', modules, report: {} }
        : route.endsWith('/clips') ? { clips: [{id:'host', src:'source.mp4', at:0}] } : { none: true },
      post: async (route, payload) => {
        if (!route.endsWith('/apply')) throw Error(route);
        window.posts.push(payload);
        if (window.posts.length === 1) throw Error('Interrupted');
        Object.assign(modules.look, payload.modules.look);
        return {clipId: 'host', modules};
      },
    });
    customElements.define('test-auto-panel', PromptcutModules);
    const panel = document.createElement('test-auto-panel');
    panel.setAttribute('project-id', 'grade');
    document.body.append(panel);
  `;
  await page.addScriptTag({ type: 'module', content: source.replace(/^import .* from 'promptcut\/studio';/m, '') + mock });
  const row = page.locator('[data-open-row=look]');
  await row.press('Enter');
  await page.locator('[data-look=moody-night][aria-pressed=true]').press('Enter');
  const toggle = page.locator('[data-sw=look]');
  await toggle.press('Space');
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  await toggle.press('Space');
  await page.locator('[data-look-done]').waitFor();
  const posts = () => page.evaluate(() => window.posts);
  assert.deepEqual(await posts(), []);

  const slider = page.getByRole('slider', { name: 'Look strength' });
  await slider.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
  await page.getByRole('button', { name: 'Try again' }).press('Enter');
  await page.locator('[data-look-done]').waitFor();
  assert.equal(await slider.inputValue(), '55');
  assert.deepEqual(await page.evaluate(() => window.keys.filter(key => key === 'ArrowLeft' || key === ' ')), []);
  const writes = await posts();
  assert.equal(writes.length, 2);
  for (const write of writes) {
    assert.equal(write.updateOnly, true);
    assert.deepEqual(write.modules, { look: { strength: 55 } });
  }
  await slider.press('Escape');
  assert.equal(await row.evaluate(el => el.matches(':focus')), true);
  await page.getByRole('button', { name: 'Cut again' }).press('Enter');
  await page.waitForFunction(() => window.posts.length === 3);
  assert.equal((await posts())[2].updateOnly, undefined);
  assert.deepEqual(errors, []);
});

test('Auto clip selection distinguishes repeated footage and waits for its settings without editing', async (t) => {
  const { page, source, errors } = await autoPanel(t);
  const mock = `
    const chat = {}, open = () => {}, openSettings = () => {}, toast = () => {};
    const project = () => ({subscribe: () => () => {}}), projectEvents = () => () => {};
    const clips = window.clips = [0, 3.125, 3.125, 6].map((at, i) => ({ id: 'take-' + i, src: 'assets/clock.mp4', at }));
    const modules = { cuts: {}, mirror: {}, look: {}, captions: {}, broll: {} };
    window.posts = [];
    const pluginApi = () => ({
      events: () => () => {},
      get: async route => {
        if (route === 'recipes') return { recipes: { 'x-edit': { modules } } };
        if (route.endsWith('/modules')) return { problem: 'ambiguous', clips };
        if (route.includes('/modules?')) return new Promise((resolve, reject) => {
          window.failSelection = () => reject(Error('Offline'));
          window.loadSelection = () => resolve({ clipId: route.split('clipId=')[1], modules, applied: false });
        });
        return route.endsWith('/clips') ? { clips } : { none: true };
      },
      post: async route => window.posts.push(route),
    });
    customElements.define('test-auto-panel', PromptcutModules);
    const panel = document.createElement('test-auto-panel');
    panel.setAttribute('project-id', 'multi');
    document.body.append(panel);
  `;
  await page.addScriptTag({ type: 'module', content: source.replace(/^import .* from 'promptcut\/studio';/m, '') + mock });
  const choices = page.locator('[data-pick-clip]');
  await choices.first().waitFor();
  assert.deepEqual(await choices.locator('time').allTextContents(), ['0:00', '0:03.125 · #2', '0:03.125 · #3', '0:06']);
  assert.equal(await page.locator('[data-go]').count(), 0);
  await choices.nth(2).press('Enter');
  await page.getByText('Loading clip settings…').waitFor();
  await page.evaluate(() => window.loadSelection());
  const selected = page.getByRole('combobox', { name: 'Clip to cut' });
  assert.equal(await selected.inputValue(), 'take-2');
  assert.equal(await selected.evaluate(el => el.matches(':focus')), true);
  await selected.selectOption('take-1');
  await page.getByText('Loading clip settings…').waitFor();
  assert.equal(await page.locator('[data-go]').count(), 0);
  await page.evaluate(() => window.failSelection());
  const retry = page.getByRole('button', { name: 'Retry loading settings' });
  await retry.waitFor();
  assert.equal(await page.locator('[data-go]').count(), 0);
  await retry.press('Enter');
  await page.getByText('Loading clip settings…').waitFor();
  await page.evaluate(() => window.loadSelection());
  assert.equal(await selected.inputValue(), 'take-1');
  // The next project has enough clips to require paging. Search must include even
  // the last clip, and a redraw must not lose the query or the keyboard focus.
  await page.evaluate(() => {
    window.clips.splice(0, window.clips.length, ...Array.from({ length: 105 }, (_, i) => ({
      id: 'v' + i, src: i === 99 ? 'assets/Last & only.mp4' : 'assets/clock.mp4', at: i * 3,
    })));
  });
  await selected.selectOption('');
  const search = page.getByRole('searchbox');
  await search.waitFor();
  assert.equal(await choices.count(), 40);
  await page.getByRole('button', { name: 'Show 40 more' }).press('Enter');
  assert.equal(await choices.count(), 80);
  assert.equal(await choices.nth(40).evaluate(el => el.matches(':focus')), true);
  await search.fill('ONLY');
  assert.deepEqual(await choices.locator('b').allTextContents(), ['Last & only.mp4']);
  await search.fill('absent');
  await page.getByText('No matches.', { exact: false }).waitFor();
  await search.press('Escape');
  assert.equal(await choices.count(), 40);
  await search.pressSequentially('5:12');
  await page.evaluate(() => document.querySelector('test-auto-panel').draw());
  assert.equal(await search.inputValue(), '5:12');
  assert.equal(await search.evaluate(el => el.matches(':focus')), true);
  assert.deepEqual(await choices.locator('time').allTextContents(), ['5:12']);
  await search.press('Enter');
  await page.getByText('Loading clip settings…').waitFor();
  await page.evaluate(() => window.loadSelection());
  assert.equal(await selected.inputValue(), 'v104');
  assert.deepEqual(await page.evaluate(() => window.posts), []);
  assert.deepEqual(errors, []);
});
