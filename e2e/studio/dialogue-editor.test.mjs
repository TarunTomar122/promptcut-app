import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { reviewedDialogue, suggestCuts } from '../../plugins/autocut/dialogue-review.mjs';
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

test('Transcript edit spans source clips, ripples timed captions and refuses a stale edit', { timeout: 45000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'pc-dialogue-'));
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
    const vtt = join(assets, 'spoken.vtt');
    const captions = `WEBVTT

first
00:00:00.300 --> 00:00:02.250
<00:00:00.300>We <00:00:00.700>recorded <00:00:01.100>the <00:00:01.500>first <00:00:01.900>demo.

next
00:00:03.300 --> 00:00:05.250
<00:00:03.300>Our <00:00:03.700>next <00:00:04.100>step <00:00:04.500>was <00:00:04.900>testing.
`;
    await writeFile(vtt, captions);
    const initial = filmHtml({ stage: { w: 160, h: 90, fps: 24 }, tracks: [
      {captions:{src:'assets/spoken.vtt'}, clips:[]},
      {clips: [{id:'inset', src:'assets/three.mp4',at:5, time:[0,1],volume:0}]},
      {clips: [
        {id:'one', src:'assets/one.mp4',at:0,time:[0,3]},
        {id:'two', src:'assets/two.mp4',at:3,time:[0,3]},
      ]},
    ] });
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
    const open = page.locator('[data-open-transcript]');
    const d = page.locator('[data-dialogue-editor]');
    const input = d.getByRole('searchbox');
    const words = d.locator('[data-word][aria-pressed=true]');
    const read = async () => {
      await open.click();
      await d.getByText('Read timeline').click();
      await input.waitFor();
    };
    await read();
    await d.locator('[data-word="3"]').click();
    await d.locator('[data-word="6"]').click({modifiers:['Shift']});
    assert.deepEqual(await words.allInnerTexts(), ['first','demo.','Our','next']);
    await d.getByText('Cut selection').click();
    await d.getByText('Cancel').click();
    assert.equal(await readFile(film,'utf8'), initial);
    await input.fill('demo our');
    assert.deepEqual(await words.allInnerTexts(), ['demo.', 'Our']);
    await d.getByText('Cut selection').click();
    await d.getByText('Remove and close gap').click();
    await d.waitFor({state:'detached'});
    async function written(check) {
      for (let i = 0; i < 80; i++) {
        if (check(await readFile(film, 'utf8'))) return;
        await delay(50);
      }
      assert.fail('Unexpected timeline after insert or undo');
    }
    await written(text => text.includes('one.mp4#t=0,1.85') && text.includes('two.mp4#t=0.65,3') && text.includes('at="3.2"'));
    const edited = await readFile(vtt, 'utf8');
    assert.doesNotMatch(edited, /demo|Our/);
    assert.match(edited, /first/);
    assert.match(edited, /<00:00:01.900>next/);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await written(text => text === initial);
    assert.equal(await readFile(vtt, 'utf8'), captions);
    await read();
    await input.fill('demo');
    const changed = initial.replace('id="two"','id="a-new-take"');
    await writeFile(film, changed);
    await d.getByText('Refresh transcript').waitFor();
    await d.getByText('Refresh transcript').click();
    await input.waitFor();
    assert.equal(await words.count(), 0);
    await page.keyboard.press('Escape');
    await d.waitFor({state:'detached'});
    assert.equal(await readFile(film,'utf8'), changed);
    // An agent can suggest word IDs but the film only changes after a review.
    const report = await reviewedDialogue(root);
    const speech = report.lines.flatMap(line => line.words);
    const cuts = [1, 3, 6].map(i => ({
      from: speech[i].id, through: speech[i].id, text: speech[i].text, reason: 'Review take ' + i,
    }));
    await suggestCuts(root, { revision: report.rev, cuts });
    await open.click();
    await d.getByText('Read timeline').click();
    const review = d.locator('[data-suggestions]');
    await review.getByRole('checkbox').nth(1).uncheck();
    await d.getByText('2 of 3 selected').waitFor();
    await d.getByText('Cut selected sections').click();
    await d.getByText('Cancel').click();
    assert.equal(await readFile(film,'utf8'),changed);
    assert.equal(await readFile(vtt,'utf8'),captions);
    await d.getByText('Cut selected sections').click();
    await d.getByText('Apply selected cuts').click();
    await d.waitFor({state:'detached'});
    await written(text => text.includes('one-b') && text.includes('a-new-take-b'));
    const revised = await readFile(vtt,'utf8');
    assert.match(revised,/first/);
    assert.doesNotMatch(revised,/>recorded|>next/);
    assert.equal((await reviewedDialogue(root)).suggestions,undefined);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await written(text => text === changed);
    assert.equal(await readFile(vtt,'utf8'), captions);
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
