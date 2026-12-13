import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { library } from 'promptcut/plugin-server';
import { changeBroll, planShots } from '../broll.mjs';

const film = await library('film');
const offline = { preview: async (_root, _film, times) => ({ sampleTimes: times }) };
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);

// Main footage with no audio stream at all, and one long take (no audio) to revisit.
async function silentProject(t) {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-silent-reuse-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15', '-t', '12', '-an', '-c:v', 'libx264', '-preset', 'ultrafast', join(root, 'assets/main.mp4'));
  ffmpeg('-f', 'lavfi', '-i', 'mandelbrot=size=160x90:rate=15', '-t', '90', '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '1', join(root, 'assets/long.mp4'));
  await writeFile(join(root, 'film.html'), '<!doctype html><meta name="viewport" content="width=1920,height=1080"><section><video id="main" src="assets/main.mp4#t=0,12"></video></section>');
  return root;
}

const clipsOf = async (root) => (await film.readProjectFilm(root)).value.tracks.flatMap((track) => track.clips);

test('silent main footage takes precisely timed excerpts of one long take without word timings', async (t) => {
  const root = await silentProject(t);
  const long = 'assets/long.mp4';
  const receipt = await changeBroll(root, { from: 1.25, to: 9, shots: [
    { start: 1.25, end: 2.5, assets: [long], sourceStart: 10 },
    { start: 4.333, end: 5, assets: [long], sourceStart: 60, fit: 'cover' },
    { start: 7, assets: [long], sourceStart: 80 },
  ] }, 'add', offline);
  assert.deepEqual(receipt.added.map((c) => [c.from, c.to, c.sourceStart, c.sourceEnd]),
    [[1.25, 2.5, 10, 11.25], [4.333, 5, 60, 60.667], [7, 9, 80, 82]]);
  const placed = (await clipsOf(root)).filter((c) => c.src === long);
  assert.equal(placed.length, 3);
  assert.ok(placed.every((c) => c.volume === 0));
  assert.deepEqual((await clipsOf(root)).find((c) => c.id === 'main').time, [0, 12]);
});

test('reuse of one take works across separate edits, and a source overlap is refused without writing', async (t) => {
  const root = await silentProject(t);
  const long = 'assets/long.mp4';
  const add = (from, to, shot) => changeBroll(root, { from, to, shots: [{ assets: [long], ...shot }] }, 'add', offline);
  const first = await add(0, 1, { sourceStart: 30 });
  await assert.rejects(add(2, 3, {}), /sourceStart/);
  await assert.rejects(add(2, 3, { sourceStart: 30.5 }), /already appears/);
  assert.equal((await film.readProjectFilm(root)).rev, first.revision);
  await assert.rejects(changeBroll(root, { from: 2, to: 5, shots: [
    { start: 2, end: 3, assets: [long], sourceStart: 5 }, { start: 3, end: 5, assets: [long], sourceStart: 5.5 },
  ] }, 'add', offline), /already appears/);
  assert.equal((await film.readProjectFilm(root)).rev, first.revision);
  // Touching but not overlapping intervals are distinct excerpts.
  const second = await add(2, 3, { sourceStart: 31 });
  assert.deepEqual([second.added[0].sourceStart, second.added[0].sourceEnd], [31, 32]);
  await assert.rejects(add(.5, 1.5, { sourceStart: 50 }), /B-roll here already/);
  await assert.rejects(add(11, 13, { sourceStart: 50 }), /existing video/);
  await assert.rejects(add(5, 6, { sourceStart: 89.5 }), /source ends/);
  assert.equal((await film.readProjectFilm(root)).rev, second.revision);
});

test('a source in/out selection sets the shot length and must agree with a given end', async (t) => {
  assert.deepEqual(planShots([{ start: 1, assets: ['x.mp4'], sourceStart: 20, sourceEnd: 21.5 }, { start: 4, sourceStart: 0 }], 0, 6, [])
    .map(({ start, end, length }) => [start, end, length]), [[1, 2.5, 1.5], [4, 6, 2]]);
  assert.throws(() => planShots([{ start: 1, sourceStart: 2, sourceEnd: 2 }], 0, 6, []), /after sourceStart/);
  assert.throws(() => planShots([{ start: 1, sourceEnd: 2 }], 0, 6, []), /sourceStart/);
  assert.throws(() => planShots([{ start: 1, end: 2, sourceStart: 2, sourceEnd: 4 }], 0, 6, []), /match/);
  assert.throws(() => planShots([{ start: 1, sourceStart: 0, sourceEnd: 9 }], 0, 6, []), /inside its range/);
  assert.throws(() => planShots([{ start: 1, template: 'stat', sourceEnd: 3 }], 0, 6, []), /sourceStart/);
  const root = await silentProject(t);
  const receipt = await changeBroll(root, { from: 0, to: 12, shots: [
    { start: 3, assets: ['assets/long.mp4'], sourceStart: 40, sourceEnd: 40.5 },
    { start: 6, assets: ['assets/main.mp4'], sourceStart: 9, sourceEnd: 11, placement: 'pip' },
  ] }, 'add', offline);
  assert.deepEqual(receipt.added.map((c) => [c.from, c.to, c.src, c.sourceStart, c.sourceEnd]),
    [[3, 3.5, 'assets/long.mp4', 40, 40.5], [6, 8, 'assets/main.mp4', 9, 11]]);
});

test('a spoken cue over silent footage explains how to place the shot by time', async (t) => {
  const root = await silentProject(t);
  await assert.rejects(changeBroll(root, { from: 0, to: 4, transcribe: false, shots: [{ cue: 'hello', assets: ['assets/long.mp4'], sourceStart: 1 }] }, 'add', offline),
    /no spoken words.*start/i);
  assert.throws(() => planShots([{ cue: 'hello' }], 0, 4, []), /no spoken words.*start/i);
  assert.throws(() => planShots([{ cue: 'bye' }], 0, 4, [{ text: 'hello', start: 1 }]), /Could not find/);
});

test('replace, remove and history keep other excerpts and restore the exact film', async (t) => {
  const root = await silentProject(t);
  const original = await readFile(join(root, 'film.html'), 'utf8');
  const long = 'assets/long.mp4';
  const history = [];
  const onHistory = (step) => history.push(step);
  const a = await changeBroll(root, { from: 0, to: 4, shots: [
    { start: 0, end: 1, assets: [long], sourceStart: 1 }, { start: 2, end: 4, assets: [long], sourceStart: 2 },
  ] }, 'add', { ...offline, onHistory });
  assert.equal(history.length, 1);
  assert.equal(history[0].before.text, original);
  // The freed source interval can be reused by the replacement itself.
  const r = await changeBroll(root, { from: 2, to: 4, shots: [{ start: 2.5, end: 3.5, assets: [long], sourceStart: 2 }] }, 'replace', { ...offline, onHistory });
  assert.deepEqual(r.removed, [a.added[1].id]);
  assert.deepEqual((await clipsOf(root)).filter((c) => c.src === long).map((c) => c.time), [[1, 2], [2, 3]]);
  await changeBroll(root, { from: 0, to: 4 }, 'remove', { ...offline, onHistory });
  assert.equal(history.length, 3);
  assert.deepEqual((await film.readProjectFilm(root)).value, film.readFilmFile(original).value);
  // Undo of the add (writing back its "before") returns the untouched film.
  await film.changeProjectFilm(root, () => ({ value: film.readFilmFile(history[2].before.text).value }));
  assert.equal((await clipsOf(root)).filter((c) => c.src === long).length, 2);
  await film.changeProjectFilm(root, () => ({ value: film.readFilmFile(history[0].before.text).value }));
  assert.deepEqual((await film.readProjectFilm(root)).value, film.readFilmFile(original).value);
});

test('the contact sheet renders excerpts of one take over silent footage', async (t) => {
  const root = await silentProject(t);
  const receipt = await changeBroll(root, { from: 2, to: 6, shots: [
    { start: 2, end: 3, assets: ['assets/long.mp4'], sourceStart: 5 },
    { start: 4, assets: ['assets/long.mp4'], sourceStart: 70, sourceEnd: 71, placement: 'pip' },
  ] }, 'add');
  assert.equal(receipt.reviewError, undefined, receipt.reviewError);
  assert.match(receipt.contactSheet, /\.png$/);
  assert.ok(receipt.sampleTimes.every((time) => (time >= 2 && time < 3) || (time >= 4 && time < 5)));
  if (process.env.KEEP_SHEET) await (await import('node:fs/promises')).copyFile(receipt.contactSheet, process.env.KEEP_SHEET);
});
