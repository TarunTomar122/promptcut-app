import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { library } from 'promptcut/plugin-server';
import { ffmpeg } from '../launch/sheet.mjs';
import { firstCut } from '../first-cut.mjs';
import { splitCutaways } from '../cutaways.mjs';

/* A still photo as a cutaway or a narration picture: the image file itself is a still clip in the film. */

const hasFfmpeg = (() => {
  try { execFileSync('ffmpeg', ['-version']); return true; }
  catch { return false; }
})();

const listen = async () => [];
const EMPTY_FILM = '<!doctype html><html><head><meta name="viewport" content="width=10, height=10"></head><body><section></section></body></html>\n';

const video = (out, color, size, seconds) => ffmpeg(['-f', 'lavfi', '-i', `color=${color}:size=${size}:rate=25:duration=${seconds}`,
  '-f', 'lavfi', '-i', `sine=frequency=220:sample_rate=16000:duration=${seconds}`, '-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-ac', '1',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-t', String(seconds), out]);
const image = (out, color, size, ...more) => ffmpeg(['-f', 'lavfi', '-i', `color=${color}:size=${size}`, '-frames:v', '1', ...more, out]);

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'pc-still-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const a = join(root, 'assets');
  await mkdir(a);
  await video(join(a, 'a.mp4'), 'gray', '64x36', 3);
  await video(join(a, 'tall.mp4'), 'blue', '36x64', 3);
  await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'aac', '-ac', '1', '-ar', '16000', '-t', '2', join(a, 'v.m4a')]);
  await image(join(a, 'still.png'), 'red', '64x36');
  await image(join(a, 'still.jpg'), 'green', '48x48', '-q:v', '5');
  await writeFile(join(root, 'film.html'), EMPTY_FILM);
  return root;
}

test('a photo cutaway or picture is shaped like a video one, with start 0; other pictures are refused by name', () => {
  const sel = (cutaway) => [{ file: 'assets/a.mp4', start: 0, end: 1, cutaway }];
  const no = (selections, re) => assert.throws(() => splitCutaways(selections), (e) => e.status === 400 && re.test(e.message));
  no(sel({ file: 'assets/still.png', start: 0.5, end: 1 }), /photo has no time of its own/);
  no(sel({ file: 'assets/still.svg', start: 0, end: 1 }), /not a video file or a still photo/);
  no(sel({ file: 'assets/still.gif', start: 0, end: 1 }), /not a video file or a still photo/);
  no(sel({ file: '../still.png', start: 0, end: 1 }), /relative to the project/);
  no(sel({ file: 'assets/still.png', start: 0, end: 0.02 }), /at least 0\.04 s/);
  no([{ file: 'assets/v.m4a', start: 0, end: 1, picture: { file: 'assets/still.jpg', start: 1 } }], /start is 0/);
  no([{ file: 'assets/v.m4a', start: 0, end: 1, picture: { file: 'assets/still.svg', start: 0 } }], /still photo/);
  no([{ file: 'assets/v.m4a', start: 0, end: 1, picture: { file: 'assets/still.jpg', start: 0, end: 1 } }], /choose \{ file, start \}/);
  const { selections, cutaways } = splitCutaways([
    { file: 'assets/a.mp4', start: 0, end: 1 },
    { file: 'assets/a.mp4', start: 1, end: 3, cutaway: { file: 'assets/still.PNG', start: 0, end: 2, lead: 0.5 } },
    { file: 'assets/v.m4a', start: 0, end: 1, picture: { file: 'assets/still.jpeg', start: 0 } },
  ]);
  assert.deepEqual(selections.map((s) => Object.keys(s)), [['file', 'start', 'end'], ['file', 'start', 'end'], ['file', 'start', 'end']]);
  assert.deepEqual(cutaways, [
    { selection: 1, file: 'assets/still.PNG', startMs: 0, endMs: 2000, offsetMs: -500 },
    { selection: 2, file: 'assets/still.jpeg', startMs: 0, voice: true, offsetMs: 0 },
  ]);
});

test('a draft with a photo cutaway and a photo narration picture: still clips of the files themselves, in the assembled film', { skip: !hasFfmpeg }, async (t) => {
  const root = await project(t);
  const film = await library('film');
  const selections = [
    { file: 'assets/a.mp4', start: 0, end: 1.5, cutaway: { file: 'assets/still.png', start: 0, end: 0.5, offset: 0.25 } },
    { file: 'assets/v.m4a', start: 0.2, end: 1.4, picture: { file: 'assets/still.jpg', start: 0 } },
  ];
  const result = await firstCut(root, { selections }, { listen });
  assert.equal(result.applied, false);
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), EMPTY_FILM);
  assert.equal(result.warnings.some((w) => ['audio-only', 'no-picture'].includes(w.code)), false, 'the photo covers the voice');
  assert.deepEqual(result.cutaways.map(({ id, ...c }) => c), [
    { selection: 0, file: 'assets/still.png', start: 0.25, end: 0.75, in: 0, out: 0.5, offset: 0.25, cropped: false, track: 'cutaway' },
    { selection: 1, file: 'assets/still.jpg', start: 1.5, end: 2.7, in: 0, out: 1.2, offset: 0, cropped: false, track: 'cutaway', voice: true },
  ]);
  assert.ok(result.warnings.some((w) => w.code === 'cutaway-fitted' && /still\.jpg/.test(w.message)), 'a square photo on a wide stage has bars');

  const draft = JSON.parse(await readFile(join(root, result.draft), 'utf8'));
  const doc = film.readFilmFile(draft.html);
  assert.deepEqual(doc.problems, []);
  const [cutaways, picture, sound] = doc.doc.tracks;
  assert.deepEqual(cutaways.clips.map((c) => [c.id, c.src, film.kindOf(c), c.at, c.time, c.volume, c.speed]), [
    [result.cutaways[0].id, 'assets/still.png', 'still', 0.25, [0, 0.5], undefined, undefined],
    [result.cutaways[1].id, 'assets/still.jpg', 'still', 1.5, [0, 1.2], undefined, undefined],
  ]);
  assert.deepEqual(cutaways.clips.map((c) => film.clipSpan(c, undefined, c.id).length), [0.5, 1.2]);
  assert.match(draft.html, /<img id="still" src="assets\/still\.png#t=0,0\.5" at="0\.25" style="object-fit: contain; background-color: black">/);
  assert.deepEqual(picture.clips.map((c) => c.src), ['assets/a.mp4']);
  assert.deepEqual(sound.clips.map((c) => c.src), ['assets/v.m4a']);
});

test('a wide photo over portrait footage is inset like a wide video', { skip: !hasFfmpeg }, async (t) => {
  const root = await project(t);
  const result = await firstCut(root, { selections: [{ file: 'assets/tall.mp4', start: 0, end: 2, cutaway: { file: 'assets/still.png', start: 0, end: 1 } }] }, { listen });
  assert.equal(result.cutaways[0].inset, true);
  const film = await library('film');
  const clip = film.readFilmFile(JSON.parse(await readFile(join(root, result.draft), 'utf8')).html).doc.tracks[0].clips[0];
  assert.equal(film.kindOf(clip), 'still');
  assert.ok(clip.box && clip.box.w > 0 && clip.box.h > 0, 'boxed below the speaker');
  assert.match(clip.style, /border-radius/);
});

test('photos that are not still raster pictures, are links, are missing or do not fit are refused; nothing is kept', { skip: !hasFfmpeg }, async (t) => {
  const root = await project(t);
  const a = join(root, 'assets');
  const base = (cutaway, file = 'assets/a.mp4') => ({ selections: [{ file, start: 0, end: 1, cutaway }] });
  const refuse = async (input, status, re) => {
    await assert.rejects(firstCut(root, input, { listen }), (e) => e.status === status && re.test(e.message));
    assert.equal(await readFile(join(root, 'film.html'), 'utf8'), EMPTY_FILM);
  };
  await writeFile(join(a, 'text.png'), 'not a picture at all');
  await refuse(base({ file: 'assets/text.png', start: 0, end: 0.5 }), 400, /not a PNG, JPEG, WebP, AVIF or BMP/);
  await writeFile(join(a, 'drawing.png'), '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>');
  await refuse(base({ file: 'assets/drawing.png', start: 0, end: 0.5 }), 400, /not a PNG/);
  await ffmpeg(['-f', 'lavfi', '-i', 'color=red:size=16x16:rate=5:duration=0.6', '-plays', '0', '-f', 'apng', join(a, 'moving.png')]);
  await refuse(base({ file: 'assets/moving.png', start: 0, end: 0.5 }), 400, /moves/);
  await ffmpeg(['-f', 'lavfi', '-i', 'color=red:size=16x16:rate=5:duration=0.6', join(a, 'moving.gif')]);
  await refuse(base({ file: 'assets/moving.gif', start: 0, end: 0.5 }), 400, /not a video file or a still photo/);
  /* a truncated PNG: the right magic, nothing a decoder can read */
  await writeFile(join(a, 'broken.png'), (await readFile(join(a, 'still.png'))).subarray(0, 12));
  await refuse(base({ file: 'assets/broken.png', start: 0, end: 0.5 }), 400, /cannot be read/);
  await refuse(base({ file: 'assets/missing.png', start: 0, end: 0.5 }), 404, /not in the project/);
  await symlink(join(a, 'still.png'), join(a, 'link.png'));
  await refuse(base({ file: 'assets/link.png', start: 0, end: 0.5 }), 400, /is a link/);
  await refuse(base({ file: 'assets/still.png', start: 0, end: 1.2 }), 400, /does not fit/);
  await refuse(base({ file: 'assets/still.png', start: 0, end: 0.5 }, 'assets/v.m4a'), 422, /no picture here/);
  await refuse({ selections: [{ file: 'assets/a.mp4', start: 0, end: 1, picture: { file: 'assets/still.png', start: 0 } }] }, 400, /only with an audio/);
  await refuse({ selections: [{ file: 'assets/a.mp4', start: 0, end: 0.3 }, { file: 'assets/a.mp4', start: 1, end: 2,
    cutaway: { file: 'assets/still.png', start: 0, end: 0.8, lead: 0.5 } }] }, 400, /lead must fit/);
});

test('--apply on a blank film writes the photos as still clips; a lead photo covers the join', { skip: !hasFfmpeg }, async (t) => {
  const root = await project(t);
  const film = await library('film');
  await rm(join(root, 'film.html'));
  const applied = await firstCut(root, { apply: true, selections: [
    { file: 'assets/a.mp4', start: 0, end: 1 },
    { file: 'assets/a.mp4', start: 1.5, end: 2.5, cutaway: { file: 'assets/still.png', start: 0, end: 0.75, lead: 0.25 } },
    { file: 'assets/v.m4a', start: 0, end: 1, picture: { file: 'assets/still.jpg', start: 0 } },
  ] }, { listen });
  assert.equal(applied.applied, true);
  assert.deepEqual(applied.cutaways.map((c) => [c.file, c.start, c.end, c.in, c.out, c.offset]), [
    ['assets/still.png', 0.75, 1.5, 0, 0.75, -0.25], ['assets/still.jpg', 2, 3, 0, 1, 0]]);
  const text = await readFile(join(root, 'film.html'), 'utf8');
  const doc = film.readFilmFile(text);
  assert.deepEqual(doc.problems, []);
  const [cutaways, picture] = doc.doc.tracks;
  assert.deepEqual(cutaways.clips.map((c) => [c.src, film.kindOf(c), c.at, c.time, 'volume' in c]), [
    ['assets/still.png', 'still', 0.75, [0, 0.75], false], ['assets/still.jpg', 'still', 2, [0, 1], false]]);
  assert.match(text, /<img id="still" src="assets\/still\.png#t=0,0\.75"/);
  assert.match(text, /<img id="still-2" src="assets\/still\.jpg#t=0,1"/);
  assert.deepEqual(picture.clips.map((c) => c.src), ['assets/a.mp4', 'assets/a.mp4']);
  assert.equal(new Set(doc.doc.tracks.flatMap((tr) => tr.clips.map((c) => c.id))).size, 5, 'ids are unique');
  /* the source photo is used as it is: no copy or conversion beside it */
  const files = (await import('node:fs/promises')).readdir(join(root, 'assets'));
  assert.deepEqual((await files).sort(), ['a.mp4', 'still.jpg', 'still.png', 'tall.mp4', 'v.m4a']);
});
