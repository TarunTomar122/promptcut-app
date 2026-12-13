import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { filmHtml } from '../../plugins/film/lib/film-doc.mjs';
import { editOwnPack } from '../../packages/promptcut/studio/server/own-packs.mjs';
import { openProject } from '../../packages/promptcut/studio/server/projects.mjs';
import { startStudio } from '../../packages/promptcut/studio/server/server.mjs';

test('the library drawer: the media’s side is Import, Favorites, Library, Projects, then local packs, with expandable sections; deleting a pack sends it to the system trash', { timeout: (process.env.PROMPTCUT_BROWSER_TIMEOUT_MS ? 180_000 : 90_000) }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'pc-library-folders-'));
  const names = ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR'];
  const before = new Map(names.map(name => [`PROMPTCUT_${name}`, process.env[`PROMPTCUT_${name}`]]));
  for (const name of names) process.env[`PROMPTCUT_${name}`] = join(scratch, name.toLowerCase());
  let studio, browser;
  try {
    await mkdir(process.env.PROMPTCUT_SAVED, { recursive: true });
    const svg = (color) => `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="${color}"/></svg>`;
    /* the person's files: one at the library's top, a folder of their own */
    await writeFile(join(process.env.PROMPTCUT_SAVED, 'Brand.svg'), svg('#cc7755'));
    await mkdir(join(process.env.PROMPTCUT_SAVED, 'Sounds'));
    await writeFile(join(process.env.PROMPTCUT_SAVED, 'Sounds', 'tick.wav'), Buffer.alloc(64));
    await writeFile(join(process.env.PROMPTCUT_SAVED, 'Sounds', 'cover.svg'), svg('#245954'));
    /* a pack of the person's own, of media, with a part (its folder) */
    const logos = await editOwnPack({ op: 'create', name: 'Logos', kind: 'media' });
    const logosDir = join(process.env.PROMPTCUT_SAVED, logos.path.slice('saved/'.length));
    await writeFile(join(logosDir, 'mark.svg'), svg('#333366'));
    await mkdir(join(logosDir, 'Dark'));
    await writeFile(join(logosDir, 'Dark', 'night.svg'), svg('#111111'));
    /* another project, with a file of its own */
    const otherRoot = join(process.env.PROMPTCUT_LIBRARY, 'Autumn campaign');
    await mkdir(join(otherRoot, 'assets'), { recursive: true });
    await writeFile(join(otherRoot, 'film.html'), filmHtml({ stage: { w: 1280, h: 720 }, tracks: [] }));
    await writeFile(join(otherRoot, 'assets', 'leaf.svg'), svg('#aa8822'));
    const other = await openProject(otherRoot);
    const root = join(process.env.PROMPTCUT_LIBRARY, 'Spring campaign');
    await mkdir(root, { recursive: true });
    await writeFile(join(root, 'film.html'), filmHtml({ stage: { w: 1280, h: 720 }, tracks: [] }));
    const project = await openProject(root);
    studio = await startStudio({ port: 0, openBrowser: () => {} });
    browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--use-angle=swiftshader'] });
    // Exercise the expanded rail. Narrow drawers collapse folders into a menu.
    const page = await browser.newPage({ viewport: { width: 1780, height: 960 }, locale: 'en-US', reducedMotion: 'reduce' });
    page.setDefaultTimeout(Number(process.env.PROMPTCUT_BROWSER_TIMEOUT_MS) || 8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      if (!localStorage.getItem('promptcut.language')) localStorage.setItem('promptcut.language', 'en');
      localStorage.setItem('promptcut.workspace.page.v1', JSON.stringify({ assets: true, chat: true, libraryDock: 'chat', chatSide: 'left', assetsWidth: 560, libraryHeight: 280, chatWidth: 580 }));
    });
    await page.route('**/api/providers', route => route.fulfill({ json: {
      providers: [{ id: 'fixture', name: 'Fixture', source: 'file', verbs: ['image'],
        models: { image: [{ id: 'fast', name: 'Fast' }, { id: 'quality', name: 'Quality' }] } }],
      model: { image: 'fast' }, use: { image: 'fixture' }, custom: [],
    } }));
    await page.goto(`${studio.origin}/projects/${project.id}?key=${studio.key}`);
    const drawer = page.locator('[data-studio-library]');
    const line = key => drawer.locator(`[data-rail-line="${key}"]`);
    const lines = () => drawer.locator('[data-rail-line]').evaluateAll(rows => rows.map(r => r.getAttribute('data-rail-line')));
    const rail = () => drawer.locator('[data-rail-packs] > *').evaluateAll(rows => rows.map(row => (
      (row.matches('button') ? row : row.querySelector('button'))?.textContent ?? ''
    ).trim()));
    const section = key => drawer.locator(`[data-rail-section="${key}"] > button[aria-expanded]`);
    const shows = path => drawer.locator(`[data-media-path="${path}"]`).first().waitFor();
    const pack = `library:ownpack:${logos.id}`;
    const part = `${pack}/Dark`;

    /* the media's side: this film's (Import), the starred, the Library's files, the other projects (folded), then the
       packs; the person's folders are not lines of it (the Library line reaches them) */
    await line('project').waitFor();
    await section(pack).waitFor();
    /* the other projects come with the projects' list, which may answer after the packs */
    await section('other-projects').waitFor();
    assert.deepEqual(await rail(), ['Import', 'Favorites', 'Library', 'Projects', 'Logos']);
    assert.deepEqual(await lines(), ['project', 'library:all', part]);
    assert.equal((await lines()).filter((key) => key.startsWith('saved/')).length, 0, 'no folder of the person’s is a line');
    assert.equal(await line('project').getAttribute('aria-pressed'), 'true', 'the drawer opens on this film’s media');
    await line('library:all').click();
    assert.equal(await line('library:all').getAttribute('aria-pressed'), 'true');
    await shows('saved/Sounds/cover.svg');

    /* a section without a whole of its own (Projects): its line opens and folds it */
    assert.equal(await section('other-projects').getAttribute('aria-expanded'), 'false');
    await section('other-projects').click();
    assert.equal(await section('other-projects').getAttribute('aria-expanded'), 'true');
    assert.equal((await line(`other:${other.id}`).innerText()).trim(), 'Autumn campaign');
    await line(`other:${other.id}`).click();
    assert.equal(await line(`other:${other.id}`).getAttribute('aria-pressed'), 'true');
    await shows('assets/leaf.svg');
    await section('other-projects').click();
    await line(`other:${other.id}`).waitFor({ state: 'detached' });
    assert.equal(await section('other-projects').getAttribute('aria-expanded'), 'false');

    /* a pack with parts: a click on its line shows it, a click on it shown folds it; folded, a click opens and shows it */
    assert.equal(await section(pack).getAttribute('aria-expanded'), 'true');
    assert.equal(await section(pack).getAttribute('aria-pressed'), 'false');
    await section(pack).click();
    assert.equal(await section(pack).getAttribute('aria-pressed'), 'true', 'a pack not shown is shown');
    assert.equal(await section(pack).getAttribute('aria-expanded'), 'true', 'and stays open');
    await shows(`saved/Promptcut Packs/${logos.id}/mark.svg`);
    await section(pack).click();
    await line(part).waitFor({ state: 'detached' });
    assert.equal(await section(pack).getAttribute('aria-expanded'), 'false', 'the pack shown folds');
    assert.equal(await section(pack).getAttribute('aria-pressed'), 'true', 'and stays shown');
    await line('library:all').click();
    assert.equal(await section(pack).getAttribute('aria-pressed'), 'false');
    await section(pack).click();
    await line(part).waitFor();
    assert.equal(await section(pack).getAttribute('aria-pressed'), 'true', 'folded, it opens and is shown');
    await line(part).click();
    assert.equal(await line(part).getAttribute('aria-pressed'), 'true');
    assert.equal(await section(pack).getAttribute('aria-pressed'), 'false', 'a part shown, not the whole');
    await shows(`saved/Promptcut Packs/${logos.id}/Dark/night.svg`);
    await section(pack).click();
    assert.equal(await section(pack).getAttribute('aria-pressed'), 'true', 'its line shows the whole again');
    assert.equal(await section(pack).getAttribute('aria-expanded'), 'true', 'without folding');

    /* the kinds: no captions among them (the timeline's Captions makes them); no generation even with a model connected */
    assert.equal(await drawer.getByRole('button', { name: 'Captions', exact: true }).count(), 0, 'captions are not a kind of the drawer');
    const generation = drawer.getByRole('button', { name: 'AI generation', exact: true });
    assert.equal(await generation.count(), 0, 'generation is hidden from the media library even with a model connected');
    for (const name of ['Record', 'Music', 'Transitions']) {
      const category = drawer.getByRole('button', { name, exact: true });
      await category.click();
      assert.equal(await category.getAttribute('aria-pressed'), 'true');
      assert.equal(await generation.count(), 0, `generation is hidden from ${name}`);
    }

    /* A deleted pack goes to the system trash, represented by the test trash directory. */
    await drawer.getByRole('button', { name: 'Media', exact: true }).click();
    await section(pack).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete pack (to the system trash)', exact: true }).click();
    await section(pack).waitFor({ state: 'detached' });
    assert.equal(await readFile(join(process.env.PROMPTCUT_TRASH_DIR, logos.id, 'Dark', 'night.svg'), 'utf8'), svg('#111111'));
    await assert.rejects(readFile(join(logosDir, 'Dark', 'night.svg')), { code: 'ENOENT' });
    await page.getByRole('button', { name: 'Switch video', exact: true }).click();
    await page.getByRole('button', { name: /All videos/ }).click();
    await page.locator('[data-open-recycle-bin]').click();
    const bin = page.locator('[data-recycle-bin]');
    await bin.getByText('The Recycle Bin is empty', { exact: true }).waitFor();
    await bin.getByRole('button', { name: 'Back', exact: true }).click();
    await page.locator('[data-open-recycle-bin]').waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await studio?.close();
    for (const [key, value] of before) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
