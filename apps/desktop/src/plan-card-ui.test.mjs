import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import shellConfig from '../shell/vite.config.ts';

/* PLAN_CARD_SHOTS=<folder>: the card and the menu are photographed there, in both themes */
const SHOTS = process.env.PLAN_CARD_SHOTS;

test('a plan card: its steps, Go ahead sends the message, Change it quotes the plan in the composer; Plan first in the … menu is kept', { timeout: 90_000 }, async (t) => {
  let server, browser;
  try {
    server = await createServer({
      ...shellConfig, configFile: false, root: fileURLToPath(new URL('..', import.meta.url)),
      /* fs: Studio's fonts, wherever the workspace keeps its packages */
      server: { host: '127.0.0.1', port: 0, fs: { strict: false } },
      logLevel: 'error',
      plugins: [...shellConfig.plugins, {
        name: 'plan-card-fixture',
        configureServer(app) {
          app.middlewares.use('/plan-card', (_req, res, next) => {
            res.setHeader('content-type', 'text/html');
            void app.transformIndexHtml('/plan-card', '<!doctype html><html data-theme="light"><body><div id="root"></div><div id="pc-chat" hidden></div><div id="pc-chat-layer" class="pc-chat"></div><script type="module" src="/src/plan-card.fixture.tsx"></script></body></html>')
              .then((html) => res.end(html), next);
          });
        },
      }],
    });
    await server.listen();
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 420, height: 760 }, deviceScaleFactor: 2 });
    page.setDefaultTimeout(10_000);
    /* the app's preload, stubbed: anything asked of it answers nothing, the chat's record answers as a project with no
       Plan first kept, and what is written to it is noted */
    await page.addInitScript(() => {
      window.savedSessions = [];
      const chat = {
        load: async () => ({ sessions: [{ id: 's1', title: 'Launch video', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', turns: 2 }], last: 's1', turns: [] }),
        saveSessions: async (project, sessions, last, planFirst) => { window.savedSessions.push({ project, last, planFirst }); return { ok: true }; },
      };
      const deep = (name) => new Proxy(function () {}, {
        get: (_t, key) => (key === 'then' || typeof key === 'symbol' ? undefined : deep(String(key))),
        apply: () => (/^on[A-Z]|subscribe/.test(name) ? () => {} : Promise.resolve(null)),
      });
      const rest = deep('native');
      const hello = async () => ({ flavor: 'promptcut', version: '0.5.1', ffmpeg: true, update: null, chatOpen: false, chatWidth: 400, chatMin: 320, studioMin: 600, fullScreen: false });
      const own = { platform: 'darwin', chat, hello };
      window.promptcutNative = new Proxy({}, { get: (_t, key) => (key in own ? own[key] : rest[key]) });
    });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/plan-card`, { timeout: 60_000 });

    const card = page.locator('[data-plan-card="t2"]');
    await card.waitFor();
    await t.test('the steps on the card, the block not in the reply\'s words, also while it streams in', async () => {
      assert.deepEqual(await card.locator('li').allInnerTexts(), [
        'Cut the long pause at 0:42 and the retake at 1:10', 'Music under the intro, 0:00 to 0:18, low under the voice',
        'B-roll of the app over 1:05 to 1:20', 'Bigger captions, two lines at most',
      ]);
      assert.equal(await card.getByRole('heading').innerText(), 'Plan');
      const words = await page.locator('[data-turn="t2"] > div').first().innerText();
      assert.equal(words.trim(), 'This touches most of the video, so here is what I will change first:');
      /* still being written: its intro, then a line saying a plan is on its way, no half steps */
      assert.equal((await page.locator('[data-streaming]').innerText()).trim(), 'Here is the plan:\n\nWriting a plan…');
      assert.equal(await page.locator('[data-streaming] [data-plan-writing]').getAttribute('role'), 'status');
      assert.equal(await card.getByText('Nothing changes yet.').count(), 1);
      assert.ok(!(await page.locator('body').innerText()).includes('[['), 'no marker shows anywhere');
      /* an earlier turn's plan stays, without its buttons */
      assert.equal(await page.locator('[data-plan-card="t1"] button').count(), 0);
      assert.deepEqual(await page.locator('[data-plan-card="t1"] li').allInnerTexts(), ['Trim the intro to 0:08']);
      assert.equal(await page.locator('[data-plan-card="t1"] [data-plan-applied]').count(), 0);
      /* a turn that changed files anyway: no buttons, and it says so */
      assert.equal(await page.locator('[data-plan-card="t0"] button').count(), 0);
      assert.equal(await page.locator('[data-plan-card="t0"] [data-plan-applied]').innerText(), 'Already applied');
    });
    if (SHOTS) {
      await page.locator('.pc-chat').first().screenshot({ path: join(SHOTS, 'plan-card-light.png') });
      await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
      await page.waitForTimeout(400); /* the buttons' colours ease in */
      await page.locator('.pc-chat').first().screenshot({ path: join(SHOTS, 'plan-card-dark.png') });
      await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    }

    await t.test('Change it: the plan quoted in the composer, the composer focused, nothing sent', async () => {
      await card.getByRole('button', { name: 'Change it', exact: true }).click();
      const editor = page.locator('[data-composer] [contenteditable="true"]');
      await page.waitForFunction(() => document.querySelector('[data-composer] [contenteditable="true"]')?.textContent.includes('> 1. Cut the long pause'));
      const text = await editor.innerText();
      assert.match(text, /^> 1\. Cut the long pause at 0:42 and the retake at 1:10\n> 2\. Music under the intro/);
      assert.match(text, /> 4\. Bigger captions, two lines at most/);
      assert.ok(await editor.evaluate((el) => el.contains(document.activeElement) || el === document.activeElement), 'focused');
      assert.deepEqual(await page.evaluate(() => window.sent), []);
      if (SHOTS) await page.locator('.pc-chat').first().screenshot({ path: join(SHOTS, 'plan-card-change.png') });
    });

    await t.test('Go ahead: "Go ahead with the plan." sent as a message, once; the card keeps its steps, its buttons go', async () => {
      await card.getByRole('button', { name: 'Go ahead', exact: true }).click();
      assert.deepEqual(await page.evaluate(() => window.sent), ['Go ahead with the plan.']);
      await page.locator('[data-sent]').waitFor();
      assert.equal(await card.locator('button').count(), 0);
      assert.equal(await card.locator('li').count(), 4);
    });

    await t.test('Plan first in the … menu: Big changes by default, Always picked is written with the project\'s conversations', async () => {
      await page.locator('[data-conversation-more]').click();
      const group = page.getByRole('group', { name: 'Plan first' });
      await group.waitFor();
      assert.deepEqual(await group.getByRole('menuitemradio').allInnerTexts(), ['Big changes', 'Always', 'Never']);
      assert.equal(await group.locator('[data-plan-first-note]').innerText(), 'Applies to new chats.');
      assert.equal(await group.getByRole('menuitemradio', { name: 'Big changes' }).getAttribute('aria-checked'), 'true');
      if (SHOTS) await page.screenshot({ path: join(SHOTS, 'plan-first-menu.png') });
      await group.getByRole('menuitemradio', { name: 'Always' }).click();
      await page.waitForFunction(() => window.savedSessions.some((s) => s.planFirst === 'always'));
      const saved = await page.evaluate(() => window.savedSessions.at(-1));
      assert.deepEqual(saved, { project: '/fixture/project', last: 's1', planFirst: 'always' });
      await page.locator('[data-conversation-more]').click();
      assert.equal(await page.getByRole('menuitemradio', { name: 'Always' }).getAttribute('aria-checked'), 'true');
      await page.getByRole('menuitemradio', { name: 'Big changes' }).click();
      await page.waitForFunction(() => window.savedSessions.at(-1)?.planFirst === 'big');
    });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server?.close();
  }
});
