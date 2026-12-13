import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { filmHtml, readFilmFile } from '@promptcut/film';
import { openProject } from 'promptcut/kernel/server/projects';
import { startStudio } from 'promptcut/server';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

test('Linked Auto Cut footage has video controls and retimes together with its sound', { timeout: 120_000, skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'pc-linked-inspector-'));
  const names = ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS'];
  const saved = new Map(names.map((name) => [`PROMPTCUT_${name}`, process.env[`PROMPTCUT_${name}`]]));
  for (const name of names) process.env[`PROMPTCUT_${name}`] = join(scratch, name.toLowerCase());
  let studio, browser;
  try {
    const root = join(process.env.PROMPTCUT_LIBRARY, 'Linked');
    await mkdir(join(root, 'assets'), { recursive: true });
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25:duration=4', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=4', '-shortest', '-pix_fmt', 'yuv420p', join(root, 'assets', 'one.mp4')]);
    await writeFile(join(root, 'film.html'), filmHtml({
      stage: { w: 320, h: 180 },
      tracks: [
        { clips: [{ id: 'one', src: 'assets/one.mp4', time: [0, 4], volume: 0 }] },
        { clips: [{ id: 'voice', src: 'assets/one.mp4', time: [0, 4], sound: true }] },
      ],
    }));
    const project = await openProject(root);
    studio = await startStudio({ port: 0, openBrowser: () => {} });
    browser = await chromium.launch({ headless: true, args: ['--disable-background-networking', '--no-first-run'] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US', reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${studio.origin}/projects/${project.id}?key=${studio.key}`, { waitUntil: 'domcontentloaded' });
    const until = async (check, what) => {
      for (let i = 0; i < 80; i += 1) { if (await check()) return; await page.waitForTimeout(100); }
      assert.fail(what);
    };
    const clips = async () => readFilmFile(await readFile(join(root, 'film.html'), 'utf8')).doc.tracks.flatMap((tr) => tr.clips);

    page.setDefaultTimeout(25000);
    await page.locator('[data-block-id][data-block-kind="video"]').first().click({ position: { x: 32, y: 15 } });
    const panel = page.locator('[data-film-inspector]');
    await panel.locator('[data-quick-zoom]').waitFor();
    await panel.locator('[data-speed-many]').waitFor();
    const setField = async (name, value) => {
      const input = panel.getByRole('textbox', { name, exact: true });
      await input.fill(value);
      await input.press('Enter');
    };
    await setField('Zoom', '125');
    await until(async () => (await clips()).find(c => c.id === 'one').box, 'Zoom applies to the picture');
    const zoomed = await clips();
    const picture = zoomed.find(c => c.id === 'one');
    assert.equal(picture.box.w, 400);
    assert.equal(picture.box.x, -40);
    assert.equal(picture.volume, 0);
    assert.equal(zoomed.find(c => c.sound).box, undefined);
    assert.equal(await panel.getByRole('textbox', { name: 'Speed', exact: true }).count(), 1);
    await setField('Speed', '2');
    await until(async () => (await clips()).every(c => c.speed === 2), 'Speed applies to both linked clips');
    const retimed = await clips();
    assert.equal(retimed.length, 2);
    for (const c of retimed) assert.deepEqual(c.time, [0, 4]);
    assert.deepEqual(retimed.find(c => !c.sound).box, picture.box);
    await panel.getByText('Sound', { exact: true }).filter({ visible: true }).first().click();
    await panel.locator('[data-sound-mute]').click();
    await until(async () => (await clips()).every(c => c.volume === 0), 'Mute reaches the detached sound');
    await panel.locator('[data-sound-mute]').click();
    await until(async () => (await clips()).some(c => c.sound && c.volume !== 0), 'Unmute restores the detached sound');
    assert.equal((await clips()).find(c => c.id === 'one').volume, 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await studio?.close();
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(scratch, { recursive: true, force: true });
  }
});
