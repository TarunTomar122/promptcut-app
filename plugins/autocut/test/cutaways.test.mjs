import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { library } from 'promptcut/plugin-server';
import { ffmpeg } from '../launch/sheet.mjs';
import { firstCut } from '../first-cut.mjs';
import { splitCutaways } from '../cutaways.mjs';

const hasFfmpeg = (() => {
  try { execFileSync('ffmpeg', ['-version']); return true; }
  catch { return false; }
})();

const TONE = 'sin(2*PI*220*t)*between(mod(t\\,1)\\,0.1\\,0.7)';
const words = (...list) => list.map(([text, start, end]) => ({ text, start, end }));
const spoken = { 4: words(['One.', 0.15, 0.65], ['two', 1.15, 1.4], ['three.', 1.45, 1.65], ['four', 2.15, 2.65], ['five.', 3.15, 3.65]) };
const listen = async (pcm) => spoken[Math.round(pcm.length / 16_000)] ?? [];
const EMPTY_FILM = '<!doctype html><html><head><meta name="viewport" content="width=10, height=10"></head><body><section></section></body></html>\n';

const video = (out, color, size, seconds) => ffmpeg(['-f', 'lavfi', '-i', `color=${color}:size=${size}:rate=25:duration=${seconds}`,
  '-f', 'lavfi', '-i', `aevalsrc=${TONE}:s=16000:d=${seconds}`, '-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-ac', '1', '-ar', '16000',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-t', String(seconds), out]);

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'pc-cutaway-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  await video(join(root, 'assets', 'a.mp4'), 'gray', '64x36', 4);
  await video(join(root, 'assets', 'b.mp4'), 'red', '64x36', 3);
  await video(join(root, 'assets', 'tall.mp4'), 'blue', '36x64', 2);
  await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'aac', '-ac', '1', '-ar', '16000', '-t', '2', join(root, 'assets', 'v.m4a')]);
  await writeFile(join(root, 'film.html'), EMPTY_FILM);
  return root;
}

test('cutaway shape and paths are refused before any media is read', () => {
  const sel = (cutaway) => [{ file: 'assets/a.mp4', start: 0, end: 1, cutaway }];
  const no = (cutaway, re) => assert.throws(() => splitCutaways(sel(cutaway)), (e) => e.status === 400 && re.test(e.message));
  no('assets/b.mp4', /is \{ file, start, end, offset\? \}/);
  no([1], /is \{ file/);
  no({ file: 'assets/b.mp4', start: 0, end: 1, speed: 2 }, /unknown fields: speed/);
  no({ file: 'assets/b.mp4', start: 0, end: 1, volume: 1 }, /unknown fields: volume/);
  no({ file: 'assets/b.mp4', start: -1, end: 1 }, /seconds/);
  no({ file: 'assets/b.mp4', start: 0, end: 1, offset: -0.5 }, /seconds/);
  no({ file: 'assets/b.mp4', start: 0, end: Infinity }, /seconds/);
  no({ file: 'assets/b.mp4', start: '0', end: 1 }, /seconds/);
  no({ file: 'assets/b.mp4', start: 1, end: 1.02 }, /at least 0\.04 s/);
  no({ file: '../b.mp4', start: 0, end: 1 }, /relative to the project/);
  no({ file: '/abs/b.mp4', start: 0, end: 1 }, /relative to the project/);
  no({ file: 'assets/./b.mp4', start: 0, end: 1 }, /relative to the project/);
  no({ file: 'assets/v.m4a', start: 0, end: 1 }, /not a video file/);
  no({ file: 'assets/a.svg', start: 0, end: 1 }, /not a video file or a still photo/);
  const { selections, cutaways } = splitCutaways([{ file: 'assets/a.mp4', start: 0, end: 1, cutaway: { file: 'assets/b.mp4', start: 0.5, end: 1.25 } },
    { file: 'assets/a.mp4', start: 2, end: 3 }]);
  assert.deepEqual(selections, [{ file: 'assets/a.mp4', start: 0, end: 1 }, { file: 'assets/a.mp4', start: 2, end: 3 }]);
  assert.deepEqual(cutaways, [{ selection: 0, file: 'assets/b.mp4', startMs: 500, endMs: 1250, offsetMs: 0 }]);
});

test('a draft with cutaways: muted clips above the picture, in the saved draft and the answer', { skip: !hasFfmpeg }, async (t) => {
  const root = await project(t);
  const film = await library('film');
  const selections = [
    { file: 'assets/a.mp4', words: [1, 2], expect: 'two three.', cutaway: { file: 'assets/b.mp4', start: 0.5, end: 0.8, offset: 0.1 } },
    { file: 'assets/v.m4a', start: 0.25, end: 1.5 },
    { file: 'assets/a.mp4', start: 3, end: 3.9, cutaway: { file: 'assets/tall.mp4', start: 1, end: 1.5 } },
  ];
  const result = await firstCut(root, { selections, captions: true }, { listen });
  assert.equal(result.applied, false);
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), EMPTY_FILM, 'the film is never written');
  const [one, , three] = result.clips;
  assert.deepEqual(result.cutaways.map(({ selection, file, in: i, out, offset, cropped, track }) => ({ selection, file, in: i, out, offset, cropped, track })), [
    { selection: 0, file: 'assets/b.mp4', in: 0.5, out: 0.8, offset: 0.1, cropped: false, track: 'cutaway' },
    { selection: 2, file: 'assets/tall.mp4', in: 1, out: 1.5, offset: 0, cropped: false, track: 'cutaway' },
  ]);
  assert.equal(result.cutaways[0].start, Math.round((one.start + 0.1) * 1000) / 1000);
  assert.equal(result.cutaways[0].end, Math.round((one.start + 0.4) * 1000) / 1000);
  assert.equal(result.cutaways[1].start, three.start);
  assert.equal(result.cutaways[1].end, Math.round((three.start + 0.5) * 1000) / 1000);
  assert.ok(result.warnings.some((w) => w.code === 'cutaway-fitted' && /tall\.mp4/.test(w.message)));

  /* the saved draft's film: captions, then cutaways, then the main picture, then sound */
  const draft = JSON.parse(await readFile(join(root, result.draft), 'utf8'));
  assert.deepEqual(draft.cutaways, result.cutaways);
  const doc = film.readFilmFile(draft.html);
  assert.deepEqual(doc.problems, []);
  const tracks = doc.doc.tracks;
  assert.equal(tracks.length, 4);
  assert.ok(tracks[0].captions);
  assert.deepEqual(tracks[1].clips.map((c) => [c.src, film.kindOf(c), c.volume, c.speed ?? 1, c.at, c.time]), [
    ['assets/b.mp4', 'video', 0, 1, result.cutaways[0].start, [0.5, 0.8]],
    ['assets/tall.mp4', 'video', 0, 1, result.cutaways[1].start, [1, 1.5]],
  ]);
  assert.match(draft.html, /<video id="b" src="assets\/b\.mp4#t=0\.5,0\.8" at="[\d.]+" muted style="object-fit: contain; background-color: black"><\/video>/);
  assert.match(draft.html, /<video id="tall" [^>]*muted style="object-fit: contain; background-color: black"><\/video>/);
  assert.deepEqual(tracks[2].clips.map((c) => c.src), ['assets/a.mp4', 'assets/a.mp4']);
  assert.deepEqual(tracks[3].clips.map((c) => c.src), ['assets/v.m4a']);
  assert.equal(doc.doc.stage.w, 64);
});

test('cutaways that do not fit, cover no picture or are not direct project videos are refused; nothing is kept', { skip: !hasFfmpeg }, async (t) => {
  const root = await project(t);
  const base = (cutaway, file = 'assets/a.mp4') => ({ selections: [{ file, start: 0, end: 1, cutaway }] });
  const refuse = async (input, status, re) => {
    await assert.rejects(firstCut(root, input, { listen }), (e) => e.status === status && re.test(e.message));
    assert.equal(await readFile(join(root, 'film.html'), 'utf8'), EMPTY_FILM);
  };
  await refuse(base({ file: 'assets/b.mp4', start: 0, end: 0.6, offset: 0.5 }), 400, /does not fit in its selection's 1 s/);
  await refuse(base({ file: 'assets/b.mp4', start: 0, end: 1.2 }), 400, /does not fit/);
  await refuse(base({ file: 'assets/b.mp4', start: 2.8, end: 3.4 }), 400, /3 s long/);
  await refuse(base({ file: 'assets/b.mp4', start: 5, end: 5.5 }), 400, /not inside it/);
  await refuse(base({ file: 'assets/b.mp4', start: 0, end: 0.5 }, 'assets/v.m4a'), 422, /no picture here; a cutaway only covers video/);
  await refuse(base({ file: 'assets/missing.mp4', start: 0, end: 0.5 }), 404, /not in the project/);
  await refuse(base({ file: 'assets/v.m4a', start: 0, end: 0.5 }), 400, /not a video file/);
  /* links: the file itself, or a folder on its way, even when it points inside the project */
  await symlink(join(root, 'assets', 'b.mp4'), join(root, 'assets', 'link.mp4'));
  await refuse(base({ file: 'assets/link.mp4', start: 0, end: 0.5 }), 400, /is a link/);
  const outside = await mkdtemp(join(tmpdir(), 'pc-cutaway-out-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await copyFile(join(root, 'assets', 'b.mp4'), join(outside, 'b.mp4'));
  await symlink(outside, join(root, 'assets', 'far'));
  await refuse(base({ file: 'assets/far/b.mp4', start: 0, end: 0.5 }), 400, /is a link/);
  /* a file with no picture under a video name */
  await copyFile(join(root, 'assets', 'v.m4a'), join(root, 'assets', 'mute.mp4'));
  await refuse(base({ file: 'assets/mute.mp4', start: 0, end: 0.5 }), 400, /no picture to cut away to/);
  /* --apply never starts a film with a cutaway that does not fit */
  await rm(join(root, 'film.html'));
  await assert.rejects(firstCut(root, { ...base({ file: 'assets/b.mp4', start: 0, end: 2 }), apply: true }, { listen }), (e) => e.status === 400 && /does not fit/.test(e.message));
  await assert.rejects(readFile(join(root, 'film.html')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(root, 'captions')), { code: 'ENOENT' });
});

test('--apply to a blank film writes the cutaways track above the picture; the no-cutaway path is as before', { skip: !hasFfmpeg }, async (t) => {
  const root = await project(t);
  const film = await library('film');
  /* without cutaways: same draft text as assemble alone gives, no cutaways key */
  const plain = await firstCut(root, { selections: [{ file: 'assets/a.mp4', start: 0, end: 1 }] }, { listen });
  assert.equal('cutaways' in plain, false);
  const plainDraft = JSON.parse(await readFile(join(root, plain.draft), 'utf8'));
  assert.equal('cutaways' in plainDraft, false);
  assert.equal(film.readFilmFile(plainDraft.html).doc.tracks.length, 1);

  await rm(join(root, 'film.html'));
  const applied = await firstCut(root, { apply: true, captions: true, selections: [
    { file: 'assets/a.mp4', start: 0, end: 2, cutaway: { file: 'assets/b.mp4', start: 1, end: 1.75, offset: 0.5 } },
    { file: 'assets/a.mp4', start: 3, end: 4, cutaway: { file: 'assets/a.mp4', start: 0, end: 0.2, offset: 0.8 } },
  ] }, { listen });
  assert.equal(applied.applied, true);
  assert.deepEqual(applied.cutaways.map((c) => [c.file, c.start, c.end, c.in, c.out]), [
    ['assets/b.mp4', 0.5, 1.25, 1, 1.75], ['assets/a.mp4', 2.8, 3, 0, 0.2]]);
  const text = await readFile(join(root, 'film.html'), 'utf8');
  const doc = film.readFilmFile(text);
  assert.deepEqual(doc.problems, []);
  const [captions, cutaways, picture] = doc.doc.tracks;
  assert.ok(captions.captions);
  assert.deepEqual(cutaways.clips.map((c) => [c.src, c.at, c.time, c.volume]), [['assets/b.mp4', 0.5, [1, 1.75], 0], ['assets/a.mp4', 2.8, [0, 0.2], 0]]);
  assert.deepEqual(picture.clips.map((c) => [c.src, c.at ?? 0, c.time]), [['assets/a.mp4', 0, [0, 2]], ['assets/a.mp4', 2, [3, 4]]]);
  assert.equal(new Set(doc.doc.tracks.flatMap((tr) => tr.clips.map((c) => c.id))).size, 4, 'ids are unique');
  /* the film is no longer blank: a second apply is refused */
  await assert.rejects(firstCut(root, { apply: true, selections: [{ file: 'assets/a.mp4', start: 0, end: 1 }] }, { listen }), { status: 409 });
});

test('lead covers the join with one shot, and needs space on both sides', { skip: !hasFfmpeg }, async t => {
  const root = await project(t);
  const before = { file:'assets/a.mp4', start:0, end:1 };
  const cover = { file:'assets/b.mp4', start:0.25, end:1.5, lead:0.4 };
  const after = { file:'assets/a.mp4', start:2, end:3, cutaway:cover };
  const draft = (...selections) => firstCut(root, { selections }, { listen });
  const result = await draft(before,after);
  assert.deepEqual(result.cutaways.map(c => [c.start,c.end]), [[0.6,1.85]]);
  await assert.rejects(draft(after), /after the first/);
  await assert.rejects(draft(before,{...after,cutaway:{...cover,offset:0}}), /instead of offset/);
  await assert.rejects(draft(before,{...after,cutaway:{...cover,lead:1.3}}), /continue into/);
  await assert.rejects(draft({...before,end:.3},after), /preceding video/);
  await assert.rejects(draft({...before,file:'assets/v.m4a'},after), /preceding video/);
  await assert.rejects(draft({...before,cutaway:{file:cover.file,start:0,end:.61}},after), /overlaps/);
});

test('picture trims a muted video to the spoken duration and rejects insufficient footage', { skip: !hasFfmpeg }, async t => {
  const root = await project(t);
  const picture = {file:'assets/b.mp4',start:1.1};
  const voice = {file:'assets/v.m4a',start:.2,end:1.7,picture};
  const draft = (x) => firstCut(root,{selections:[x]},{listen});
  const result = await draft(voice);
  assert.equal(result.warnings.some(w=>['audio-only','no-picture'].includes(w.code)),false);
  await assert.rejects(draft({...voice,picture:{...picture,start:2}}),/not inside/);
  await assert.rejects(draft({...voice,picture:{...picture,end:2}}),/choose/);
  await assert.rejects(draft({...voice,file:'assets/a.mp4'}),/only with an audio/);
  await assert.rejects(draft({...voice,cutaway:picture}),/instead of/);
  await rm(join(root,"film.html"));
  const applied=await firstCut(root,{apply:true,selections:[voice]},{listen});
  assert.ok(applied.applied);
  assert.match(await readFile(join(root,'film.html'),'utf8'), /b.mp4#t=1.1,2.6" muted/);
});
