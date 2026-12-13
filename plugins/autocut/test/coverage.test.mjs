import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ffmpeg } from '../launch/sheet.mjs';
import { firstCut } from '../first-cut.mjs';
import { coverageOf, parseInventory } from '../coverage.mjs';

const hasFfmpeg = (() => {
  try { execFileSync('ffmpeg', ['-version']); return true; }
  catch { return false; }
})();

const EMPTY_FILM = '<!doctype html><html><head><meta name="viewport" content="width=10, height=10"></head><body><section></section></body></html>\n';
const reviewPath = (root) => join(root, '.promptcut/cache/recordings/assembly-review/latest.json');
const listen = async () => [];

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'pc-coverage-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  const video = (name, color) => ffmpeg(['-f', 'lavfi', '-i', `color=${color}:size=64x36:rate=25:duration=4`, '-f', 'lavfi', '-i', 'sine=frequency=220:duration=4',
    '-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-ac', '1', '-ar', '16000', '-c:v', 'libx264', '-preset', 'ultrafast',
    '-pix_fmt', 'yuv420p', '-t', '4', join(root, 'assets', name)]);
  await video('a.mp4', 'gray');
  await video('b.mp4', 'blue');
  await video('spare.mp4', 'red');
  await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'aac', '-ac', '1', '-ar', '16000', '-t', '2', join(root, 'assets', 'v.m4a')]);
  await ffmpeg(['-f', 'lavfi', '-i', 'color=green:size=32x32', '-frames:v', '1', join(root, 'assets', 'photo.png')]);
  await writeFile(join(root, 'film.html'), EMPTY_FILM);
  return root;
}

test('inventory shapes: optional, plain, unique, short reasons; 400 otherwise', () => {
  assert.equal(parseInventory(undefined), undefined);
  assert.deepEqual(parseInventory([{ file: 'assets/a.mp4' }, { file: 'p/x.JPG', reason: '  too dark  ' }, { file: 'v.m4a' }]),
    [{ file: 'assets/a.mp4' }, { file: 'p/x.JPG', reason: 'too dark' }, { file: 'v.m4a' }]);
  const refuse = (value, pattern) => assert.throws(() => parseInventory(value), (e) => e.status === 400 && pattern.test(e.message));
  refuse('assets/a.mp4', /list of up to 200/);
  refuse(Array.from({ length: 201 }, (_, i) => ({ file: `a${i}.mp4` })), /list of up to 200/);
  refuse(['assets/a.mp4'], /inventory\[0\] is \{ file, reason\? \}/);
  refuse([{ file: 'a.mp4', why: 'x' }], /unknown fields: why/);
  for (const file of ['../a.mp4', 'assets/../../a.mp4', '/etc/a.mp4', 'C:/a.mp4', 'a\\b.mp4', 'assets//a.mp4', './a.mp4', '', 7, 'a\u0000.mp4'])
    refuse([{ file }], /path relative to the project/);
  refuse([{ file: '.promptcut/cache/recordings/x/a.mp4' }], /internal file/);
  refuse([{ file: 'node_modules/x/a.mp4' }], /internal file/);
  refuse([{ file: 'film.html' }], /not a video, audio or photo/);
  refuse([{ file: 'notes.txt' }], /not a video, audio or photo/);
  refuse([{ file: 'a.mp4' }, { file: 'a.mp4', reason: 'again' }], /listed twice/);
  refuse([{ file: 'a.mp4', reason: 'x'.repeat(241) }], /1 to 240 characters/);
  refuse([{ file: 'a.mp4', reason: 'line\nbreak' }], /1 to 240 characters/);
  refuse([{ file: 'a.mp4', reason: '   ' }], /1 to 240 characters/);
  refuse([{ file: 'a.mp4', reason: 3 }], /1 to 240 characters/);
});

test('coverage counts main, cutaway and narration picture ms, repeats included; reasons only on unused', () => {
  const lines = [
    { file: 'a.mp4', start: 0, end: 1000, cutaway: { file: 'b.mp4', start: 0, end: 400, offset: 100 } },
    { file: 'v.m4a', start: 0, end: 1500, cutaway: { file: 'a.mp4', start: 2000, end: 3500, offset: 0, voice: true } },
    { file: 'a.mp4', start: 3000, end: 3900 },
  ];
  assert.deepEqual(coverageOf(lines, [{ file: 'spare.mp4', reason: 'blurry' }, { file: 'a.mp4', reason: 'ignored when used' }, { file: 'x.png' }]), [
    { file: 'spare.mp4', usedMs: 0, reason: 'blurry' },
    { file: 'a.mp4', usedMs: 1000 + 1500 + 900 },
    { file: 'x.png', usedMs: 0 },
    { file: 'b.mp4', usedMs: 400 },
    { file: 'v.m4a', usedMs: 1500 },
  ]);
  assert.deepEqual(coverageOf(lines, []).map((c) => c.file), ['a.mp4', 'b.mp4', 'v.m4a']);
});

test('inventory files are checked on disk before any work: missing 404, folder 400', { skip: !hasFfmpeg }, async (t) => {
  const root = await project(t);
  await mkdir(join(root, 'assets', 'dir.mp4'));
  const selections = [{ file: 'assets/a.mp4', start: 0, end: 1 }];
  await assert.rejects(firstCut(root, { selections, inventory: [{ file: 'assets/gone.mp4' }] }, { listen }), (e) => e.status === 404 && /gone\.mp4 is not in the project/.test(e.message));
  await assert.rejects(firstCut(root, { selections, inventory: [{ file: 'assets/dir.mp4' }] }, { listen }), (e) => e.status === 400 && /is not a file/.test(e.message));
  await assert.rejects(firstCut(root, { selections, inventory: [{ file: 'a.mp4' }, { file: 'a.mp4' }] }, { listen }), { status: 400 });
  await assert.rejects(readFile(reviewPath(root)), { code: 'ENOENT' }, 'nothing is kept');
});

test('a first cut returns source coverage and reasons for unused files', { skip: !hasFfmpeg }, async (t) => {
  const root = await project(t);
  const selections = [
    { file: 'assets/a.mp4', start: 0, end: 1, cutaway: { file: 'assets/b.mp4', start: 0, end: 0.4, offset: 0.1 } },
    { file: 'assets/v.m4a', start: 0, end: 1.5, picture: { file: 'assets/a.mp4', start: 2 } },
    { file: 'assets/a.mp4', start: 3, end: 3.9 },
  ];
  const inventory = [{ file: 'assets/spare.mp4', reason: 'Too shaky to use.' }, { file: 'assets/a.mp4', reason: 'kept anyway' },
    { file: 'assets/photo.png' }, { file: 'assets/v.m4a' }];
  const expected = [
    { file: 'assets/spare.mp4', usedMs: 0, reason: 'Too shaky to use.' },
    { file: 'assets/a.mp4', usedMs: 1000 + 1500 + 900 },
    { file: 'assets/photo.png', usedMs: 0 },
    { file: 'assets/v.m4a', usedMs: 1500 },
    { file: 'assets/b.mp4', usedMs: 400 },
  ];
  const result = await firstCut(root, { selections, inventory }, { listen });
  assert.equal(result.applied, false);
  assert.deepEqual(result.coverage, expected);
});

test('coverage is omitted when no inventory is requested', { skip: !hasFfmpeg }, async (t) => {
  const root = await project(t);
  const result = await firstCut(root, { selections: [{ file: 'assets/a.mp4', start: 0, end: 1 }] }, { listen });
  assert.equal('coverage' in result, false);
});

test('--apply with an inventory answers coverage too', { skip: !hasFfmpeg }, async (t) => {
  const root = await project(t);
  await rm(join(root, 'film.html'));
  const result = await firstCut(root, { apply: true, selections: [{ file: 'assets/a.mp4', start: 0, end: 1 }],
    inventory: [{ file: 'assets/spare.mp4', reason: 'Same shot as a.mp4.' }] }, { listen });
  assert.equal(result.applied, true);
  assert.deepEqual(result.coverage, [{ file: 'assets/spare.mp4', usedMs: 0, reason: 'Same shot as a.mp4.' }, { file: 'assets/a.mp4', usedMs: 1000 }]);
});
