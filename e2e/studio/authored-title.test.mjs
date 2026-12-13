import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { filmHtml } from '../../plugins/film/lib/film-doc.mjs';
import { openProject } from '../../packages/promptcut/studio/server/projects.mjs';
import { startStudio } from '../../packages/promptcut/studio/server/server.mjs';

test('a new authored title arrives on the timeline and its words survive undo, redo and reopening', { timeout: 45000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'pc-title-'));
  const saved = new Map();
  let studio, browser;
  try {
    for (const name of ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR', 'SKILLS']) {
      const key = 'PROMPTCUT_' + name;
      saved.set(key, process.env[key]);
      process.env[key] = join(scratch, name);
      await mkdir(process.env[key]);
    }
    const root = join(process.env.PROMPTCUT_LIBRARY, 'Outside edit');
    await mkdir(root);
    const { id } = await openProject(root);
    studio = await startStudio({ port: 0, openBrowser() {}, editorDir: process.env.PROMPTCUT_TEST_EDITOR_DIR });
    browser = await chromium.launch({ headless: true, executablePath: process.env.PROMPTCUT_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
    const page = await browser.newPage({ reducedMotion: 'reduce', serviceWorkers: 'block' });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => [studio.origin, studio.pluginOrigin, studio.pagesOrigin].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    // Make the first source read stale deterministically. An edit arriving
    // between navigation and the raw read must not parse the 409 notice as a film.
    const raw = url => url.pathname.endsWith('/film.html') && url.searchParams.get('film-host') === '0' && url.searchParams.has('film-rev');
    const firstRead = page.waitForRequest(request => raw(new URL(request.url())));
    const written = Promise.withResolvers();
    await page.route(raw, async route => {
      await written.promise;
      await route.fallback();
    }, { times: 1 });
    await page.goto(studio.origin + '/projects/' + encodeURIComponent(id) + '?key=' + studio.key, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-project-player]').first().waitFor();
    await firstRead;
    const stale = page.waitForResponse(response => raw(new URL(response.url())) && response.status() === 409);
    const film = join(root, 'film.html');
    const title = '<!doctype html><style>:root{--accent:#aabbcc;--fade-time:350ms;--edge:1px solid red}h1{color:var(--accent)}</style><body><h1 id="headline">An idea</h1><span id="subtitle">Part one</span></body>';
    await writeFile(join(root, 'opening.html'), title);
    await writeFile(film + '.tmp', filmHtml({ stage: { w: 720, h: 1280 }, tracks: [{ clips: [{ id: 'opening', src: 'opening.html', time: [0, 4] }] }] }));
    await rename(film + '.tmp', film);
    written.resolve();
    await stale;
    const field = page.getByRole('textbox', { name: 'Headline', exact: true });
    async function select() {
      await page.locator('[data-block-id*="opening"]').first().click();
      await field.waitFor();
      assert.equal(await page.locator('[data-section="properties"]').count(), 1);
      assert.equal(await page.getByRole('textbox', { name: 'Subtitle', exact: true }).inputValue(), 'Part one');
    }
    async function checkWrite(changed) {
      for (let i = 0; i < 80; i++) {
        if ((await readFile(film, 'utf8')).includes('New words') === changed) return;
        await delay(50);
      }
      assert.fail('Expected the title override to be ' + (changed ? 'written' : 'removed'));
    }
    await select();
    assert.equal(await field.inputValue(), 'An idea');
    await field.fill('Discard this');
    await field.press('Escape');
    assert.equal(await field.inputValue(), 'An idea');
    await field.fill('New words');
    await field.press('Enter');
    await checkWrite(true);
    await page.getByRole('button', { name: /^Undo/ }).first().click();
    await checkWrite(false);
    await page.getByRole('button', { name: /^Redo/ }).first().click();
    await checkWrite(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await select();
    assert.equal(await field.inputValue(), 'New words');
    assert.equal(await readFile(join(root, 'opening.html'), 'utf8'), title);
    // A second turn revises the source and later repaints just its artwork.
    // Keep the inspector open throughout. Only the manually edited field is pinned.
    await mkdir(join(root, 'assets'), { recursive: true });
    const tile = join(root, 'assets', 'title tile.svg');
    const svg = color => `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="${color}"/></svg>`;
    await writeFile(tile, svg('red'));
    const revision = title.replace('Part one', 'Revised').replace('</body>',
      '<div id="credit">From the lab</div><img src="assets/title%20tile.svg"></body>');
    await writeFile(join(root, 'opening.html'), revision);
    assert.equal(await page.getByRole('textbox', { name: 'Credit', exact: true }).inputValue(), 'From the lab');
    assert.equal(await page.getByRole('textbox', { name: 'Subtitle', exact: true }).inputValue(), 'Revised');
    assert.equal(await field.inputValue(), 'New words');
    const opening = () => page.frames().find(f => f.url().includes('/opening.html'));
    async function checkArt(color) {
      for (let i = 0; i < 80; i++) {
        const sample = await opening()?.evaluate(() => {
          const img = document.querySelector('img');
          if (!img?.naturalWidth) return null;
          const ctx = document.createElement('canvas').getContext('2d');
          ctx.drawImage(img, 0, 0);
          return [document.querySelector('h1').textContent, ...ctx.getImageData(5, 5, 1, 1).data];
        }).catch(() => null); // The previous frame can detach during the swap.
        if (sample?.[color] === 255) {
          assert.equal(sample[0], 'New words');
          return;
        }
        await delay(50);
      }
      assert.fail('Artwork did not update in the current preview');
    }
    await checkArt(1);
    await writeFile(tile, svg('blue'));
    await checkArt(3);
    const props = page.locator('[data-section="properties"]');
    const timing = props.getByRole('textbox', { name: 'Fade time' });
    assert.equal(await timing.inputValue(), '350');
    await timing.fill('250');
    await timing.press('Enter');
    await props.getByRole('button', { name: /Add a property/ }).click();
    await page.getByText('Edge', { exact: true }).last().click();
    assert.equal(await props.getByRole('textbox', { name: 'Edge' }).inputValue(), '1px solid red');
    assert.equal(await timing.inputValue(), '250');
    assert.equal(await field.inputValue(), 'New words');
    assert.match(await readFile(film, 'utf8'), /250ms/);
    assert.equal(await readFile(join(root, 'opening.html'), 'utf8'), revision);
    const current = opening();
    await writeFile(join(root, 'assets', 'other.svg'), svg('red'));
    await delay(700);
    assert.equal(opening() === current, true, 'an unrelated import reloaded the page');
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
