import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { filmHtml } from '@promptcut/film';
import { adjustOf, ownLayer } from 'promptcut/color';
import { openProject } from 'promptcut/kernel/server/projects';
import { startStudio } from 'promptcut/server';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

/* a cut of many pieces, as Auto Cut makes one: each its own clip of the same footage */
const COUNT = 40;
const ids = Array.from({ length: COUNT }, (_, i) => `piece-${i}`);
const film = filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: ids.map((id, i) => ({ id, src: 'take.mp4', at: i * 0.5, time: [i * 0.05, i * 0.05 + 0.5] })) }] });

test('the Color sliders moved one after another on many clips each keep their value, on every clip', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 180_000 }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'pc-color-many-'));
  const names = ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR', 'SKILLS_INDEX'];
  const saved = new Map(names.map((n) => [`PROMPTCUT_${n}`, process.env[`PROMPTCUT_${n}`]]));
  for (const n of names) process.env[`PROMPTCUT_${n}`] = join(scratch, n.toLowerCase());
  await writeFile(process.env.PROMPTCUT_SKILLS_INDEX, '{"version":1,"skills":[]}');
  await mkdir(process.env.PROMPTCUT_TRASH_DIR, { recursive: true });
  const root = join(process.env.PROMPTCUT_LIBRARY, 'Many');
  await mkdir(root, { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(root, 'take.mp4')]);
  await writeFile(join(root, 'film.html'), film);
  const project = await openProject(root);
  const studio = await startStudio({ port: 0, openBrowser: () => {}, editorDir: process.env.PROMPTCUT_TEST_EDITOR_DIR });
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader'] });
  t.after(async () => {
    await browser.close();
    await studio.close();
    for (const [n, v] of saved) { if (v === undefined) delete process.env[n]; else process.env[n] = v; }
    await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, locale: 'en-US', reducedMotion: 'reduce' });
  await page.goto(`${studio.origin}/projects/${project.id}?key=${studio.key}`);
  const blocks = page.locator('[data-block-kind="video"]');
  await blocks.nth(COUNT - 1).waitFor();
  /* every piece in hand */
  for (let i = 0; i < COUNT; i++) await blocks.nth(i).click({ modifiers: i ? ['Shift'] : [] });
  await page.locator('[data-inspector-workspace]').getByRole('tab', { name: 'Color', exact: true }).click();
  const slider = (name) => page.locator('[data-inspector-workspace]').getByRole('slider', { name, exact: true });
  await page.waitForFunction(() => !document.querySelector('[data-inspector-workspace] input[type="range"][aria-label="Temp"]')?.disabled);
  const drag = async (name, dx = 12) => {
    const box = await slider(name).boundingBox();
    assert.ok(box, name);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    for (let k = 1; k <= 4; k++) await page.mouse.move(box.x + box.width / 2 + k * dx, box.y + box.height / 2);
    await page.mouse.up();
    return Number(await slider(name).inputValue());
  };
  /* a slow disk (as many clips on a busy machine are): each file takes a while to be written */
  const slow = (route) => (route.request().method() === 'PUT' ? new Promise((r) => setTimeout(r, 400)).then(() => route.fallback()) : route.fallback());
  await page.route(/\/api\/projects\/[^/]+\/page/, slow);
  const applying = page.locator('[data-inspector-workspace] [data-color-applying]');
  /* let go of: where it was put from that moment, the whole time it is written, with a quiet sign that it is */
  const temp = await drag('Temp');
  assert.ok(temp > 0, `Temp stays where it was let go of while it is written, not back at 0: ${temp}`);
  assert.equal(await applying.count(), 1, 'a sign that it is being applied');
  const held = [];
  while (await applying.count()) { held.push(Number(await slider('Temp').inputValue())); await page.waitForTimeout(50); }
  assert.ok(held.length > 3, `the write took a while (${held.length} looks)`);
  assert.deepEqual([...new Set(held)], [temp], 'never back to where it was meanwhile');
  assert.equal(adjustOf(await readFile(join(root, ownLayer(ids.at(-1))), 'utf8')).temperature, temp, 'written once the sign goes');
  /* a number typed: the same */
  const typed = page.locator('[data-inspector-workspace] input[aria-label="Vibrance"]:not([type="range"])');
  await typed.fill('37');
  await typed.press('Enter');
  assert.equal(await applying.count(), 1);
  const kept = [];
  while (await applying.count()) { kept.push(`${await typed.inputValue()} ${await slider('Vibrance').inputValue()}`); await page.waitForTimeout(50); }
  assert.ok(kept.length > 3);
  assert.deepEqual([...new Set(kept)], ['37 37'], 'the number typed stays while it is written');
  await page.unroute(/\/api\/projects\/[^/]+\/page/, slow);

  /* one after another, the next before the last is written (each is a file per clip): none waits for the other */
  const tint = await drag('Tint');
  const saturation = await drag('Saturation');
  const exposure = await drag('Exposure');
  assert.ok(tint > 0 && saturation > 0 && exposure > 0, JSON.stringify({ tint, saturation, exposure }));

  /* once written: every clip has all four, and the sliders still say so */
  const want = { temperature: temp, tint, saturation, exposure };
  const end = Date.now() + 60_000;
  let last = null;
  for (;;) {
    const files = await Promise.all(ids.map((id) => readFile(join(root, ownLayer(id)), 'utf8').catch(() => null)));
    const got = files.map((text) => { const a = adjustOf(text); return { temperature: a.temperature, tint: a.tint, saturation: a.saturation, exposure: a.exposure }; });
    const shown = { temperature: Number(await slider('Temp').inputValue()), tint: Number(await slider('Tint').inputValue()),
      saturation: Number(await slider('Saturation').inputValue()), exposure: Number(await slider('Exposure').inputValue()) };
    const html = await readFile(join(root, 'film.html'), 'utf8');
    const chained = ids.filter((id) => html.includes(`url(${ownLayer(id)})`)).length;
    last = { wrong: got.map((g, i) => [ids[i], g]).filter(([, g]) => JSON.stringify(g) !== JSON.stringify(want)).slice(0, 4), shown, chained };
    if (!last.wrong.length && JSON.stringify(shown) === JSON.stringify(want) && chained === COUNT) break;
    if (Date.now() > end) assert.fail(`not every clip kept every slider (${JSON.stringify(want)}): ${JSON.stringify(last)}`);
    await new Promise((r) => setTimeout(r, 250));
  }
  /* and it stays so, as the folder tells of each file written (a moment later) and they are read again */
  const after = [];
  for (const end2 = Date.now() + 12_000; Date.now() < end2;) {
    after.push(`${await slider('Temp').inputValue()} ${await slider('Saturation').inputValue()}`);
    await page.waitForTimeout(100);
  }
  assert.deepEqual([...new Set(after)], [`${temp} ${saturation}`], 'never back to 0 while the files are read again');

  /* a write that fails: the slider goes back to what the clips have, and says why */
  await page.route(/\/api\/projects\/[^/]+\/page/, (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"The disk is full."}' }) : route.fallback()));
  const tried = await drag('Temp', -12);
  assert.notEqual(tried, temp);
  await page.locator('[data-inspector-workspace]').getByText('The disk is full.').waitFor();
  await page.waitForFunction((v) => document.querySelector('[data-inspector-workspace] input[type="range"][aria-label="Temp"]')?.value === v, String(temp));
  assert.equal(await applying.count(), 0);
  assert.equal(adjustOf(await readFile(join(root, ownLayer(ids[0])), 'utf8')).temperature, temp, 'nothing written');
});
