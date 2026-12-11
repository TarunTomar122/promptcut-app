import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { library } from 'promptcut/plugin-server';
import routes from '../server.mjs';
import { musicCatalogue, musicChoices } from '../like-video/music-pick.mjs';
import { MUSIC_TRACK } from '../like-video/music-pick.mjs';

const run = promisify(execFile);
const ffmpeg = (...args) => run('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args]);
const LIBRARY = new URL('../../../packages/promptcut/library/', import.meta.url);

test('music like a video\'s: its nearest tracks offered, none laid in; the pick put in the project, credited and laid under the voice', { timeout: 180_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-music-pick-'));
  const home = await mkdtemp(join(tmpdir(), 'promptcut-music-home-'));
  const before = process.env.PROMPTCUT_SHARED_HOME;
  /* no “Music from a video” here: its music heard under its voice */
  process.env.PROMPTCUT_SHARED_HOME = home;
  t.after(async () => {
    if (before === undefined) delete process.env.PROMPTCUT_SHARED_HOME; else process.env.PROMPTCUT_SHARED_HOME = before;
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });
  musicCatalogue(JSON.parse(await readFile(new URL('../like-video/music-catalogue.json', import.meta.url), 'utf8')));
  await mkdir(join(root, 'assets'));
  /* the video copied: a voice-like tone that talks two seconds in three over Funkorama 18 dB down; the person's take: the tone */
  const voice = "sine=f=170:d=45,volume='if(lt(mod(t,3),2),0.5,0)':eval=frame";
  await ffmpeg('-f', 'lavfi', '-i', voice, '-ss', '20', '-i', new URL('music/funkorama.m4a', LIBRARY).pathname,
    '-filter_complex', '[1]volume=-18dB[m];[0][m]amix=inputs=2:duration=first:normalize=0', '-t', '45', '-ac', '1', join(root, 'reference.m4a'));
  await ffmpeg('-f', 'lavfi', '-i', 'color=c=gray:s=320x180:r=10:d=30', '-f', 'lavfi', '-i', 'sine=f=170:d=30,volume=0.5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', join(root, 'take.mp4'));

  const offer = await musicChoices(root, { file: join(root, 'reference.m4a') });
  const wide = await musicChoices(root, { file: join(root, 'reference.m4a') }, { limit: 68 });
  /* a tone for a voice is harder than speech (it never pauses for a breath): its music among the nearest third */
  const rank = wide.choices.findIndex((c) => c.id === 'funkorama') + 1;
  assert.ok(rank > 0 && rank <= 20, `funkorama ranked ${rank}`);
  assert.equal(offer.own, null);
  assert.equal(offer.ownNeeds, 'music-split');
  assert.equal(offer.choices.length, 3);
  assert.ok(offer.choices.every((c) => c.title && c.artist && typeof c.why === 'string'));

  const film = await library('film');
  await writeFile(join(root, 'film.html'), film.filmHtml({ stage: { w: 320, h: 180 }, tracks: [{ clips: [{ id: 'talk', src: 'take.mp4', time: [0, 30] }] }] }));
  await mkdir(join(root, '.promptcut'));
  await writeFile(join(root, '.promptcut/like-video.json'), JSON.stringify({ at: 'x', music: null, musicChoices: offer }));

  const events = [];
  const endpoints = routes({ project: async () => ({ path: root }), emit: (_root, event) => events.push(event) });
  const shown = await endpoints['GET /projects/:id/music-choices']({ params: { id: 'p' } });
  assert.equal(shown.reference, undefined, 'where the video is kept is not told');
  assert.equal(shown.choices.length, 3);
  const pick = (body) => endpoints['POST /projects/:id/music-choice']({ params: { id: 'p' }, req: [Buffer.from(JSON.stringify(body))] });
  await assert.rejects(pick({ pick: 'own' }), /Music from a video/);
  await assert.rejects(pick({ pick: 'not-a-track' }), /not in the catalogue/);

  const done = await pick({ pick: 'funkorama' });
  assert.equal(done.picked, 'funkorama');
  const after = await film.readProjectFilm(root);
  const music = after.value.tracks.find((tr) => tr.attrs?.[MUSIC_TRACK]);
  assert.ok(music, 'a music track');
  assert.equal(music.clips[0].src, done.path);
  assert.ok(music.clips.every((c) => c.attrs['data-sound-role'] === 'music'));
  assert.match(await readFile(join(root, 'CREDITS.md'), 'utf8'), /Funkorama.*Kevin MacLeod/);
  assert.ok(events.some((e) => e.type === 'edit-step' && e.label === 'Music'), 'one step of the history');
  assert.equal((await endpoints['GET /projects/:id/music-choices']({ params: { id: 'p' } })).picked, 'funkorama');

  /* the edit made shorter, then another pick: it swaps the first, and runs only as long as the film does now */
  const short = await film.readProjectFilm(root);
  const trimmed = structuredClone(short.value);
  trimmed.tracks[0].clips[0].time = [0, 12];
  await film.changeProjectFilm(root, () => ({ value: trimmed }));
  const again = await pick({ pick: 'morning-coffee' });
  const swapped = await film.readProjectFilm(root);
  const musicNow = swapped.value.tracks.filter((tr) => tr.attrs?.[MUSIC_TRACK]);
  assert.deepEqual(musicNow.map((tr) => tr.clips[0].src), [again.path]);
  const end = Math.max(...musicNow[0].clips.map((c) => (c.at ?? 0) + c.time[1] - c.time[0]));
  assert.ok(Math.abs(end - 12) < 0.01, `music ends at ${end}`);
  /* a run saved meanwhile is left as it is */
  await writeFile(join(root, '.promptcut/like-video.json'), JSON.stringify({ at: 'later', music: null }));
  await assert.rejects(pick({ pick: 'funkorama' }), /no music to pick from/);
});
