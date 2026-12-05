import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { library } from 'promptcut/plugin-server';
import { gainAt } from 'promptcut/kernel/sound-engine';
import { clipAudio, clipSounds, clipSpan } from '../../film/lib/film-doc.mjs';
import { applyMixGain, handSetGain, planMix } from '../../film/lib/sound-mix.mjs';
import { audioClips, mix } from '../../film/lib/shared.mjs';
import { loudnessOf, toLoudness } from '../../film/lib/loudness.mjs';
import { inspect } from '../../film/server/sound-actions.mjs';
import routes from '../server.mjs';
import { withSoundSetting } from '../sound.mjs';

const close = (actual, expected, tolerance = 0.01) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${expected} ± ${tolerance}, got ${actual}`);
const level = (volume) => 20 * Math.log10(volume);

test('dialogue meets a common attainable level and music ramps across only the long gaps', () => {
  const input = [
    { id: 'voice-a', role: 'voice', at: 0, length: 12, lufs: -23, peak: -12, speech: [[1, 3], [4, 5], [8, 10]] },
    { id: 'voice-b', role: 'dialogue', at: 12, length: 4, lufs: -32, peak: -22 },
    { id: 'music', role: 'music', at: 2, length: 12, lufs: -21, peak: -12 },
    { id: 'effect', role: 'sfx', at: 3, length: 0.2, peak: -6 },
    { id: 'quiet-effect', role: 'sfx', at: 4, length: 0.2, peak: -58 },
    { id: 'locked', role: 'music', fixed: true, at: 0, length: 1, lufs: -16 },
    { id: 'other', role: 'other', at: 0, length: 1, lufs: -17 },
  ];
  const plan = planMix(input);
  const voice = input[0].lufs + level(plan.get('voice-a').volume);
  close(input[1].lufs + level(plan.get('voice-b').volume), voice);
  assert.ok(plan.get('voice-b').volume <= 5);
  const { volume, duck } = plan.get('music');
  const musicAt = (t) => -21 + level(volume * gainAt(duck, t - 2));
  close(musicAt(2.5) - voice, -19);
  close(musicAt(3.7) - voice, -19);
  close(musicAt(6) - voice, -9);
  close(musicAt(5.15) - voice, -12.634, 0.02);
  close(musicAt(7.85), musicAt(5.15));
  close(musicAt(8.1) - voice, -19);
  close(musicAt(13) - voice, -19);
  /* an effect sits 13 dB under the voice (one too short to measure: its loudness 14 dB under its peak) */
  close(-6 - 14 + level(plan.get('effect').volume), voice - 13);
  assert.equal(plan.get('quiet-effect').volume, 5);
  assert.ok(!plan.has('locked') && !plan.has('other'));
});

test('a near-silent sliver of a cut does not turn every voice down', () => {
  const input = [
    /* two seconds of room tone with a click (the head of a take), a 0.1 s sliver, then the talking */
    { id: 'head', role: 'dialogue', at: 0, length: 1.9, lufs: -55, peak: -8, speech: [[0, 1.9]] },
    { id: 'sliver', role: 'dialogue', at: 1.9, length: 0.1, lufs: -40, peak: -10, speech: [[0, 0.1]] },
    { id: 'talk-a', role: 'dialogue', at: 2, length: 20, lufs: -25, peak: -16, speech: [[0, 20]] },
    { id: 'talk-b', role: 'dialogue', at: 22, length: 15, lufs: -26, peak: -17, speech: [[0, 15]] },
  ];
  const plan = planMix(input);
  close(-25 + level(plan.get('talk-a').volume), -14, 0.05);
  close(-26 + level(plan.get('talk-b').volume), -14, 0.05);
  /* the room tone sits at the talking's gain: no +14 dB of hiss, no click over the ceiling */
  assert.ok(plan.get('head').volume <= plan.get('talk-a').volume * 1.15);
  assert.ok(-8 + level(plan.get('head').volume) <= -3 + 0.01);
});

test('hand-set gains are preserved and reapplying the same plan is a no-op', () => {
  const music = { id: 'music', src: 'music.m4a' };
  const pick = { volume: 0.3, duck: [[0, 1], [0.3, 0.3]] };
  const mixed = applyMixGain(music, pick);
  assert.equal(handSetGain(music), false);
  assert.equal(handSetGain(mixed), false);
  assert.strictEqual(applyMixGain(mixed, pick), mixed);
  assert.ok(handSetGain({ ...mixed, volume: 1 }));
  assert.ok(handSetGain({ ...music, volume: 0.7 }));
  assert.ok(handSetGain({ ...music, attrs: { 'data-sound-manual': 'true' } }));
  assert.ok(handSetGain({ ...music, attrs: { 'data-audio-gain': '{"duck":[[0,0.5]]}' } }));
});

const dialogue = process.env.PROMPTCUT_SOUND_TEST_SOURCE;
const run = promisify(execFile);
const ffmpeg = (...args) => run('ffmpeg', ['-nostdin', '-v', 'error', ...args]);

test('real dialogue, music and SFX balance in the saved film and deliver a 40-second MP4', {
  skip: !dialogue || !existsSync(dialogue) ? 'Set PROMPTCUT_SOUND_TEST_SOURCE to a 60-second or longer talking-head recording' : false,
  timeout: 120_000,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-balance-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  await Promise.all([
    ffmpeg('-ss', '20', '-i', dialogue, '-t', '40', '-map', '0:v:0', '-map', '0:a:0', '-vf', 'scale=320:-2,fps=10',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', join(root, 'dialogue.mp4')),
    copyFile(new URL('../../../packages/promptcut/library/music/morning-coffee.m4a', import.meta.url), join(root, 'assets/morning-coffee.m4a')),
    copyFile(new URL('../../../packages/promptcut/library/sfx/ding.ogg', import.meta.url), join(root, 'ding.ogg')),
  ]);
  const film = await library('film');
  const value = { stage: { w: 320, h: 180 }, tracks: [
    { clips: [{ id: 'a', src: 'dialogue.mp4', time: [0, 18] },
      { id: 'b', src: 'dialogue.mp4', time: [22, 40], at: 22 }] },
    { clips: [{ id: 'music', src: 'assets/morning-coffee.m4a', time: [0, 40] }] },
    { clips: [{ id: 'sfx', src: 'ding.ogg', time: [0, 0.122], at: 19 }] },
  ] };
  await writeFile(join(root, 'film.html'), withSoundSetting(film, film.filmHtml(value), { on: true, music: 'medium' }));
  await film.patchProjectSettings(root, { loudness: -14 });

  const events = [];
  const endpoints = routes({ project: async () => ({ path: root }), emit: (_root, event) => events.push(event) });
  const call = (name, body = {}) => endpoints[`POST /projects/:id/${name}`]({
    params: { id: 'scratch' }, req: [Buffer.from(JSON.stringify(body))],
  });
  const before = await film.readProjectFilm(root);
  assert.ok(before.value, before.problems.join('\n'));
  assert.deepEqual(await call('live-sound'), { changed: true });
  const saved = await film.readProjectFilm(root);
  const token = events.find(({ label }) => label === 'Balance sound').token;
  assert.deepEqual(await call('live-sound'), { changed: false });
  assert.equal((await call('history-step', { token, direction: 'undo' })).revision, before.rev);
  assert.deepEqual(await call('live-sound'), { changed: false });
  assert.equal((await call('history-step', { token, direction: 'redo' })).revision, saved.rev);

  const [a, b, mixStats] = await Promise.all([inspect(root, { clip: 'a' }), inspect(root, { clip: 'b' }), inspect(root, {})]);
  const effect = mixStats.tracks[2];
  close(a.lufs, b.lufs, 1);
  close(mixStats.musicUnderSpeech.gap, 19, 2);
  close(effect.peak, a.lufs - 13 + 14, 1.5);
  assert.equal(mixStats.clipping, false);
  const curve = clipAudio(saved.value.tracks[1].clips[0]).lanes['auto-duck'];
  close(gainAt(curve, 20), 1);
  assert.ok(gainAt(curve, 23) < 0.6);

  // These are the film export's mix and delivery stages. FFmpeg muxes the existing picture without opening a browser.
  const decoded = saved.value.tracks.flatMap(({ clips }) => clips.flatMap((c) =>
    clipSounds(c, clipSpan(c), c.at ?? 0, c.volume ?? 1).map((s) => ({ ...s, src: '/' + s.src }))));
  const raw = join(root, 'mix.wav'), audio = join(root, 'delivery.m4a'), out = join(root, 'delivery.mp4');
  await mix(audioClips(root, '', decoded), 40, raw, ['-c:a', 'pcm_f32le']);
  const { loudness } = await film.readProjectSettings(root);
  await toLoudness(raw, audio, ['-c:a', 'aac', '-b:a', '192k'], { lufs: loudness });
  await ffmpeg('-i', join(root, 'dialogue.mp4'), '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-t', '40', out);
  const exported = await loudnessOf(out);
  close(exported.lufs, -14, 1);
  assert.ok(exported.peak <= -1, JSON.stringify(exported));

  await film.editProjectFilm(root, saved.rev, [{ op: 'set', clip: 'b', field: 'at', value: 21.5 }]);
  assert.deepEqual(await call('live-sound'), { changed: true });
  const moved = await film.readProjectFilm(root);
  assert.notDeepEqual(clipAudio(moved.value.tracks[1].clips[0]).lanes['auto-duck'], curve);

  const changed = await film.editProjectFilm(root, moved.rev, [
    { op: 'set', clip: 'music', field: 'volume', value: 1 },
    { op: 'set', clip: 'b', field: 'at', value: 21 },
  ]);
  assert.deepEqual(await call('live-sound'), { changed: false });
  assert.equal((await film.readProjectFilm(root)).rev, changed.rev);
  const tenMinutes = { ...saved.value, tracks: saved.value.tracks.map((track) => ({
    ...track, clips: Array.from({ length: 15 }, (_, n) => track.clips.map((clip) => ({
      ...clip, id: `${clip.id}-${n}`, at: (clip.at ?? 0) + n * 40,
    }))).flat(),
  })) };
  await film.balanceSound(root, tenMinutes, { loudness });
  tenMinutes.tracks[0].clips[10].time = [0.1, 18];
  const started = performance.now();
  const rebalanced = await film.balanceSound(root, tenMinutes, { loudness });
  const warmTrimMs = Math.round(performance.now() - started);
  assert.ok(rebalanced);
  t.diagnostic(JSON.stringify({ warmTrimMs, dialogue: [a.lufs, b.lufs], musicUnderSpeech: mixStats.musicUnderSpeech,
    effectsPeak: effect.peak, preDeliveryPeak: mixStats.peak, exported }));
});

test("a picture's own sound is balanced as the voice, even when it hums like music, and an earlier music mark comes off", { timeout: 60_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-own-sound-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  /* 12 s of a steady low hum: heard alone, it is music (no pauses, all bass) */
  await ffmpeg('-f', 'lavfi', '-i', 'color=c=gray:s=64x36:r=10:d=12', '-f', 'lavfi', '-i', 'sine=f=90:d=12',
    '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', join(root, 'take.mp4'));
  const film = await library('film');
  const value = { stage: { w: 64, h: 36 }, tracks: [
    { clips: [{ id: 'picture', src: 'take.mp4', time: [0, 12], volume: 0 }] },
    { clips: [{ id: 'own', src: 'take.mp4', time: [0, 6], sound: true }, { id: 'marked', src: 'take.mp4', time: [6, 12], at: 6, sound: true, volume: 0.5,
      attrs: { 'data-sound-role': 'music', 'data-sound-mix': '1:0.5' } }] },
  ] };
  const changes = [];
  const mixed = await film.balanceSound(root, value, { loudness: -14, onChanges: (c) => changes.push(...c) });
  assert.ok(mixed);
  const roles = Object.fromEntries(changes.map((c) => [c.id, c.role]));
  assert.equal(roles.own, 'voice');
  assert.equal(roles.marked, 'voice');
  const marked = mixed.tracks.flatMap((track) => track.clips).find((clip) => clip.id === 'marked');
  assert.equal(marked.attrs?.['data-sound-role'], undefined);
});
