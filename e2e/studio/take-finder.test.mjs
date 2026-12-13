import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rushesSpeech } from '../../plugins/autocut/rushes-speech.mjs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { filmHtml } from '../../plugins/film/lib/film-doc.mjs';
import { openProject } from '../../packages/promptcut/studio/server/projects.mjs';
import { startStudio } from '../../packages/promptcut/studio/server/server.mjs';

test('Build a cut from a local transcript, preview and insert it with one undo', { timeout: 45000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'pc-sequence-'));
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

    const assets = join(root, 'assets');
    await mkdir(assets);
    const names = ['one.mp4','two.mp4','three.mp4'];
    const spoken = ['We recorded the first demo.', 'Our next step was testing.', 'This is the final result.'];
    for (const [i, name] of names.entries()) {
      execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','testsrc2=s=160x90:r=24:d=3','-f','lavfi','-i',
        'sine=frequency=' + (220 + i*110) + ':duration=3','-c:v','libx264','-c:a','aac',join(assets,name)]);
    }
    // Seed the regular speech cache with deterministic words. The browser uses real source clips and server routes.
    let calls = 0;
    await rushesSpeech(root, names.map(n => 'assets/' + n), { listen: async () =>
      spoken[calls++].split(' ').map((text, i) => ({ text, start: .3 + .4*i, end: .6 + .4*i })) });
    assert.equal(calls, 3);
    const film = join(root, 'film.html');
    const initial = filmHtml({ stage: { w: 160, h: 90, fps: 24 }, tracks: [{clips: [
      {id: 'original', src: 'assets/three.mp4', at: 0, time: [0,3]},
    ]}] });
    await writeFile(film, initial);
    const { id } = await openProject(root);
    studio = await startStudio({ port: 0, openBrowser() {}, editorDir: process.env.PROMPTCUT_TEST_EDITOR_DIR });
    browser = await chromium.launch({ headless: true, executablePath: process.env.PROMPTCUT_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
    const page = await browser.newPage({ reducedMotion: 'reduce', serviceWorkers: 'block' });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => [studio.origin, studio.pluginOrigin, studio.pagesOrigin].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());

    await page.goto(studio.origin + '/projects/' + encodeURIComponent(id) + '?key=' + studio.key, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-timeline]').first().waitFor();
    const open = page.locator('[data-find-line]');
    const media = page.getByRole('button', { name: 'Media', exact: true }).first();
    const library = page.getByRole('button', { name: 'Library', exact: true }).first();
    await library.or(open).or(media).first().waitFor();
    if (!await open.isVisible() && !await media.isVisible()) await library.click();
    await open.or(media).first().waitFor();
    if (!await open.isVisible()) await media.click();
    await open.click();
    const d = page.locator('[data-take-finder]');
    await d.getByText('Read recordings').click();
    for (const text of ['testing', 'first demo', 'final result']) {
      await d.getByRole('searchbox').fill(text);
      await d.getByRole('button', { name: /Build a cut|Add line/ }).click();
    }
    await d.getByText(/^Arrange · 3/).click();
    await d.getByLabel('Move line 2 earlier').click();
    await d.getByLabel('Remove line 3').click();
    await page.keyboard.press('Escape');
    await d.getByText('Keep choosing').click();
    await d.getByText('Play all lines').click();
    await d.getByText(/Stop preview · 2/).waitFor();
    await d.getByText('Play all lines').waitFor();
    assert.equal(await readFile(film, 'utf8'), initial);
    await d.getByText('Insert cut at playhead').click();
    await d.waitFor({ state: 'detached' });
    async function written(check) {
      for (let i = 0; i < 80; i++) {
        if (check(await readFile(film, 'utf8'))) return;
        await delay(50);
      }
      assert.fail('Unexpected timeline after insert or undo ' + await readFile(film, 'utf8'));
    }
    await written(text => /one\.mp4#t=[^]*two\.mp4#t=[^]*three\.mp4/.test(text));
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await written(text => text === initial);
    if (!await open.isVisible()) await media.click();
    await open.click();
    await d.getByText('Read recordings').click();
    await d.getByText('Match script', { exact:true }).click();
    const script = 'Our next step was testing.\nWe recorded the second demo.\nI launched a rocket.';
    await d.getByLabel('Your script').fill(script);
    await d.getByText('Match recordings').click();
    await d.getByText('1 chosen · 2 to check').waitFor();
    await d.getByText('Use this take').click();
    await d.getByText('Skip line').click();
    await d.getByText('Edit script').click();
    await d.getByLabel('Your script').fill(script + '\nMissing sentence here.');
    await d.getByText('Match recordings').click();
    await d.getByText('2 chosen · 1 to check · 1 skipped').waitFor();
    await d.getByText('Skip line').click();
    await d.getByText('Arrange (2)').click();
    await d.getByText('2 skipped · 1 with different wording').click();
    await d.getByText('Using “We recorded the first demo.”').waitFor();
    assert.equal(await readFile(film, 'utf8'),initial);
    await d.getByText('Insert cut at playhead').click();
    await d.waitFor({state:'detached'});
    // Previewing the previous insert leaves its end as the playhead. Undo
    // shortens the film to 3s. The next insert must not leave a hole.
    await written(text => /three\.mp4#t=0,3[^]*two\.mp4#t=[^>]*at="3"[^]*one\.mp4#t=/.test(text));
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await written(text => text === initial);
    // Adding multiple excerpts needs no intermediate dialog or reordering.
    await open.click();
    await d.getByText('Read recordings').click();
    for (const text of ['testing', 'first demo']) {
      await d.getByRole('searchbox').fill(text);
      await d.getByRole('button', { name: /Build a cut|Add line/ }).click();
    }
    await d.getByText('Insert 2 lines').click();
    await d.waitFor({state:'detached'});
    await written(text => text.includes('two.mp4#t=') && text.includes('one.mp4#t='));
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await written(text => text === initial);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await studio?.close();
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 6 });
  }
});
