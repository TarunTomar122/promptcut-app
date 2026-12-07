import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { filmHtml } from '@promptcut/film';
import { adjustOf, ownLayer, withAdjust } from 'promptcut/color';
import { openProject } from 'promptcut/kernel/server/projects';
import { startStudio } from 'promptcut/server';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const film = filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [
  { id: 'a', src: 'take.mp4', at: 0, time: [0, 1] },
  { id: 'b', src: 'take.mp4', at: 1, time: [1, 2] },
  { id: 'c', src: 'take.mp4', at: 2, time: [0, 1] },
] }] });
const PAGE = /\/api\/projects\/[^/]+\/page/;

test('color files written safely: a change that fails is taken back or left to undo, an undo half done is finished by the next, an agent\'s change is never written over', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 300_000 }, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'pc-color-safety-'));
  const names = ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR', 'SKILLS_INDEX'];
  const saved = new Map(names.map((n) => [`PROMPTCUT_${n}`, process.env[`PROMPTCUT_${n}`]]));
  for (const n of names) process.env[`PROMPTCUT_${n}`] = join(scratch, n.toLowerCase());
  await writeFile(process.env.PROMPTCUT_SKILLS_INDEX, '{"version":1,"skills":[]}');
  await mkdir(process.env.PROMPTCUT_TRASH_DIR, { recursive: true });
  const root = join(process.env.PROMPTCUT_LIBRARY, 'Safety');
  await mkdir(root, { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(root, 'take.mp4')]);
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
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, locale: 'en-US', reducedMotion: 'reduce' });
  page.setDefaultTimeout(60_000);
  /* the project's events, passed on as they are; the folder's word of a change said here at once when the test needs it
     (its watcher tells a while after, longer on a busy machine) */
  let events = null;
  await page.routeWebSocket(/\/api\/projects\/[^/]+\/events/, (ws) => { ws.connectToServer(); events = ws; });
  await page.goto(`${studio.origin}/projects/${project.id}?key=${studio.key}`);
  const blocks = page.locator('[data-block-kind="video"]');
  await blocks.nth(2).waitFor();
  await blocks.nth(0).click();
  await blocks.nth(1).click({ modifiers: ['Shift'] });
  await blocks.nth(2).click({ modifiers: ['Shift'] });
  await page.locator('[data-inspector-workspace]').getByRole('tab', { name: 'Color', exact: true }).click();
  const slider = (name) => page.locator('[data-inspector-workspace]').getByRole('slider', { name, exact: true });
  await page.waitForFunction(() => !document.querySelector('[data-inspector-workspace] input[type="range"][aria-label="Temp"]')?.disabled);
  const drag = async (name, dx) => {
    const box = await slider(name).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    for (let k = 1; k <= 4; k++) await page.mouse.move(box.x + box.width / 2 + k * dx, box.y + box.height / 2);
    await page.mouse.up();
  };
  const applying = page.locator('[data-inspector-workspace] [data-color-applying]');
  const settled = async () => { await page.waitForTimeout(100); while (await applying.count()) await page.waitForTimeout(50); };
  const A = ownLayer('a'), B = ownLayer('b'), C = ownLayer('c');
  const disk = (path) => readFile(join(root, path), 'utf8').catch(() => null);
  const until = async (ok, what) => {
    const end = Date.now() + 30_000;
    for (;;) {
      const got = { a: await disk(A), b: await disk(B), c: await disk(C) };
      if (ok(got)) return got;
      if (Date.now() > end) assert.fail(`${what}: ${JSON.stringify({ a: adjustOf(got.a), b: adjustOf(got.b), there: [got.a, got.b, got.c].map((x) => x != null) })}`);
      await page.waitForTimeout(200);
    }
  };
  const undo = async () => { await blocks.nth(0).focus(); await page.keyboard.press('ControlOrMeta+z'); };
  const redo = async () => { await blocks.nth(0).focus(); await page.keyboard.press('ControlOrMeta+Shift+z'); };
  const warn = page.locator('[data-inspector-workspace] p.text-\\[var\\(--warn\\)\\]');
  const put = (path, undoing) => (route) => {
    const body = route.request().method() === 'PUT' ? route.request().postDataJSON() : null;
    return body?.path === path && Boolean(body.undo) === undoing
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"The disk is full."}' }) : route.fallback();
  };

  /* 1. a change written to two clips and refused for the third, and one of the two not taken back either: said, and
     left as a step to undo that one alone, so nothing changed on disk is past undoing */
  const failB = put(B, false), keepA = put(A, true);
  await page.route(PAGE, failB);
  await page.route(PAGE, keepA);
  await drag('Temp', 10);
  await settled();
  await warn.filter({ hasText: 'The disk is full.' }).first().waitFor();
  assert.ok(adjustOf(await disk(A)).temperature > 0, 'a: written, and not taken back');
  assert.equal(await disk(B), null, 'b: refused');
  assert.equal(await disk(C), null, 'c: written and taken back');
  await page.unroute(PAGE, failB);
  await page.unroute(PAGE, keepA);
  /* the undo, when the file cannot be read: not taken for one not there; the step kept, and taken again */
  const failRead = (route) => (route.request().method() === 'GET' && new URL(route.request().url()).searchParams.get('path') === A
    ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"The disk is busy."}' }) : route.fallback());
  await page.route(PAGE, failRead);
  const refusedRead = page.waitForResponse((r) => r.status() === 500 && new URL(r.url()).searchParams.get('path') === A);
  await undo();
  await refusedRead;
  await page.waitForTimeout(500);
  await page.unroute(PAGE, failRead);
  assert.ok(adjustOf(await disk(A)).temperature > 0, 'a: still there');
  await undo();
  await until((f) => f.a == null && f.b == null && f.c == null, 'Undo takes back the clip left changed');
  /* and its redo puts back that one alone, not the one that was taken back at once */
  await redo();
  await until((f) => adjustOf(f.a).temperature > 0, 'redo');
  await page.waitForTimeout(500);
  assert.equal(await disk(C), null, 'c: not written by the redo');
  await undo();
  await until((f) => f.a == null, 'undone again');

  /* 2. an undo refused for one file of the two: the next undo finishes it, the other not written over again */
  await drag('Temp', 10);
  await settled();
  await until((f) => adjustOf(f.a).temperature > 0 && adjustOf(f.b).temperature > 0, 'both written');
  await drag('Tint', 10);
  await settled();
  await until((f) => adjustOf(f.a).tint > 0 && adjustOf(f.b).tint > 0, 'the tint written');
  const failUndoB = put(B, true);
  await page.route(PAGE, failUndoB);
  await undo();
  await until((f) => adjustOf(f.a).tint === 0 && adjustOf(f.a).temperature > 0 && adjustOf(f.b).tint > 0, 'a taken back, b refused');
  await page.unroute(PAGE, failUndoB);
  await undo();
  await until((f) => [f.a, f.b].every((x) => adjustOf(x).tint === 0 && adjustOf(x).temperature > 0), 'the second undo finishes it');
  /* and the history goes on from there: the next undo is the step before it (the temperature), not this one again */
  await undo();
  await until((f) => f.a == null && f.b == null, 'the next undo takes back the step before');

  /* 3. an agent changes a clip's file while the inspector reads it again: a slider moved meanwhile keeps the agent's
     change (made again from the file as it is), never writes it over */
  await drag('Exposure', 10);
  await settled();
  const written = await until((f) => adjustOf(f.a).exposure > 0 && adjustOf(f.b).exposure > 0, 'the exposure written');
  const exposure = adjustOf(written.a).exposure;
  let held = 0;
  const slowRead = async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'GET' && url.searchParams.get('path') === A) { held++; await new Promise((r) => setTimeout(r, 3000)); }
    return route.fallback();
  };
  await page.route(PAGE, slowRead);
  const reread = page.waitForRequest((r) => r.method() === 'GET' && PAGE.test(r.url()) && new URL(r.url()).searchParams.get('path') === A);
  await writeFile(join(root, A), withAdjust(written.a, { saturation: 40 }, 'shot-a'));
  assert.ok(events);
  events.send(JSON.stringify({ type: 'files', paths: [A] }));
  await reread;
  await drag('Tint', 10);
  await settled();
  await page.unroute(PAGE, slowRead);
  assert.ok(held >= 1);
  const end = await until((f) => adjustOf(f.a).tint > 0 && adjustOf(f.b).tint > 0, 'the tint written');
  assert.deepEqual([adjustOf(end.a).exposure, adjustOf(end.a).saturation], [exposure, 40], 'the agent\'s saturation kept with the person\'s exposure');
  assert.equal(adjustOf(end.b).saturation, 0);
});
