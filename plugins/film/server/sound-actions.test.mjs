import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { clipAudio, filmHtml, readFilmFile, voiceEdits } from '../lib/film-doc.mjs';
import { render } from '../lib/render.mjs';
import { loudnessOf } from '../lib/loudness.mjs';
import { filmSound, mix, open } from '../lib/shared.mjs';
import { applyOps } from './ops.mjs';
import { compoundOf } from './compound.mjs';
import { filmClosure, folderView } from './closure.mjs';
import { createExports } from './exports.mjs';
import { adjust, inspect, library, music, sfx, sweepVoiceProxies, voice } from './sound-actions.mjs';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', ...args]);
const tone = (file, expr, length) => ffmpeg('-f', 'lavfi', '-i', `aevalsrc=${expr}:s=48000:d=${length}`, file);
const closeTo = (actual, expected, tolerance) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} should be within ${tolerance} of ${expected}`);

test('a short credited bed loops, ducks during the dialogue in the MP4, and meets the delivery target', { skip: !hasFfmpeg, timeout: 90_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-sound-delivery-'));
  const saved = join(root, 'saved');
  const prior = process.env.PROMPTCUT_SAVED;
  process.env.PROMPTCUT_SAVED = saved;
  t.after(() => {
    if (prior == null) delete process.env.PROMPTCUT_SAVED;
    else process.env.PROMPTCUT_SAVED = prior;
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(saved, 'Music'), { recursive: true });
  const bed = join(saved, 'Music', 'Bed.wav');
  tone(bed, '0.1*sin(2*PI*1200*t)', 3);
  const credit = 'Music: Short Test Bed by Fixture (https://example.com/bed)';
  writeFileSync(bed + '.source.json', JSON.stringify({ provider: 'fixture', kind: 'audio', source_url: 'https://example.com/bed',
    attribution: credit, title: 'Short Test Bed', license: 'CC0-1.0', mood: 'chill', energy: 'low' }));
  const source = join(root, 'dialogue.mp4');
  ffmpeg('-f', 'lavfi', '-i', 'color=c=gray:size=160x90:rate=10:duration=8', '-f', 'lavfi', '-i',
    'aevalsrc=0.045*sin(2*PI*220*t)*between(t\\,2\\,5):s=48000:d=8', '-c:v', 'libx264', '-c:a', 'aac', source);
  writeFileSync(join(root, 'film.html'), filmHtml({ stage: { w: 160, h: 90 }, tracks: [{ clips: [{ id: 'voice', src: 'dialogue.mp4', at: 0.5, time: [0.5, 7.5] }] }] }));
  const clean = await voice(root, { start: 2, end: 5 });
  assert.ok(clean.before.lufs < -24);
  assert.ok(clean.after.lufs > clean.before.lufs, JSON.stringify(clean));
  assert.ok(clean.after.lufs < -19, JSON.stringify(clean));
  const added = await music(root, { op: 'add', id: 'saved/Music/Bed.wav', fadeIn: 0, fadeOut: 0 });
  assert.equal(added.loops, 3);
  assert.equal(added.speechWindows, 1);
  assert.equal(added.track.credit, credit);
  const checked = await inspect(root, {});
  assert.ok(checked.musicUnderSpeech.gap >= 16, JSON.stringify(checked.musicUnderSpeech));
  const { out } = await render([root], { out: join(root, 'delivery.mp4'), fps: 10, workers: 1, hardware: false, onProgress() {} });
  const delivery = await loudnessOf(out);
  closeTo(delivery.lufs, -14, 0.5);
  assert.ok(delivery.peak <= -1.5, JSON.stringify(delivery));
  assert.ok(readFileSync(out + '.credits.md', 'utf8').includes(credit));
  const isolatedLevel = (from) => {
    const samples = ffmpeg('-ss', String(from), '-i', out, '-t', '0.5', '-vn', '-af', 'bandpass=f=1200:width_type=h:w=60',
      '-ac', '1', '-f', 'f32le', '-');
    let sum = 0;
    for (let i = 0; i < samples.length; i += 4) sum += samples.readFloatLE(i) ** 2;
    return 10 * Math.log10(sum / (samples.length / 4));
  };
  assert.ok(isolatedLevel(0.7) - isolatedLevel(3.4) > 7, 'the music tone plays quieter under dialogue in the encoded MP4');
  await adjust(root, { op: 'solo', track: 2, start: 2, end: 5 });
  assert.equal((await inspect(root, { start: 2.1, end: 4.9, track: 1 })).lufs, null);
  await adjust(root, { op: 'unsolo' });
  closeTo((await inspect(root, { start: 2.1, end: 4.9, track: 1 })).lufs, clean.after.lufs, 0.7);
  const restored = await voice(root, { restore: true, start: 2, end: 5 });
  closeTo(restored.after.lufs, clean.before.lufs, 0.1);
  assert.doesNotMatch(readFileSync(join(root, 'film.html'), 'utf8'), /data-voice-edits/);
  await music(root, { op: 'remove', start: 2, end: 5 });
  assert.equal((await inspect(root, { start: 2, end: 5, track: 2 })).lufs, null);
});

test('a word-timed cue is placed after a source trim, peak limited, and validated against existing cues', { skip: !hasFfmpeg, timeout: 30_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-sound-cues-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  tone(join(root, 'voice.wav'), '0.1*sin(2*PI*180*t)', 8);
  writeFileSync(join(root, 'voice.vtt'), 'WEBVTT\n\n00:00:02.200 --> 00:00:04.000\nstart <00:00:02.400>launch here\n');
  writeFileSync(join(root, 'film.html'), filmHtml({ tracks: [{ clips: [{ id: 'voice', src: 'voice.wav', time: [2, 8], at: 1, speed: 2 }] }] }));
  const made = await sfx(root, { cues: [{ id: 'sfx/pop', word: 'launch', peak: -29 }] });
  assert.equal(made.clips[0].at, 1.2);
  const mix = await inspect(root, { track: 2 });
  closeTo(mix.peak, -29, 0.5);
  const before = readFileSync(join(root, 'film.html'), 'utf8');
  await assert.rejects(sfx(root, { cues: [{ id: 'sfx/ding', at: 1.65 }, { id: 'sfx/pop', at: 1.8 }] }), /at least 3 seconds/);
  await assert.rejects(sfx(root, { id: 'sfx/shutter', at: 3 }), /camera shutter/);
  assert.equal(readFileSync(join(root, 'film.html'), 'utf8'), before);
});

function project(t, stage = { w: 160, h: 90 }) {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-sound-regression-'));
  const file = join(root, 'film.html');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    root,
    read: () => readFilmFile(readFileSync(file, 'utf8')).value,
    write: (tracks) => writeFileSync(file, filmHtml({ stage, tracks })),
  };
}

async function queueExport(root, ask) {
  const folder = join(root, 'out');
  mkdirSync(folder, { recursive: true });
  const done = Promise.withResolvers();
  const queue = createExports({ onChange(job) {
    if (job.status === 'done') done.resolve(job.out);
    if (job.status === 'error' || job.status === 'failed') done.reject(new Error(job.error ?? job.message));
  } });
  queue.start({ id: 'fixture', name: 'Scratch Film', path: root }, ask, { folder });
  return done.promise;
}

async function mixTimeline(root, name) {
  const project = await open(root);
  try {
    const file = join(root, name + '.wav');
    await mix(await filmSound(project, 0), project.film.meta.duration, file, ['-c:a', 'pcm_f32le']);
    return file;
  } finally { await project.close(); }
}

function bandLevel(file, hz, at) {
  const samples = ffmpeg('-ss', String(at), '-i', file, '-t', '0.25', '-vn', '-af', `bandpass=f=${hz}:width_type=h:w=45`, '-ac', '1', '-f', 'f32le', '-');
  let sum = 0;
  for (let i = 0; i < samples.length; i += 4) sum += samples.readFloatLE(i) ** 2;
  return 10 * Math.log10(sum / (samples.length / 4));
}

test('a deleted proxy, a replaced source file, and a different stream each fall back to current audio', { skip: !hasFfmpeg, timeout: 60_000 }, async (t) => {
  const { root, read, write } = project(t);
  tone(join(root, 'old.wav'), '0.08*sin(2*PI*220*t)', 4);
  tone(join(root, 'new.wav'), '0.08*sin(2*PI*880*t)', 4);
  write([{ clips: [{ id: 'voice', src: 'old.wav' }] }]);
  await voice(root, { start: 1, end: 3, denoise: false });
  const edited = read();
  const savedClip = edited.tracks[0].clips[0];
  const data = voiceEdits(savedClip);
  assert.ok(data);
  assert.equal(voiceEdits({ ...savedClip, stream: 2 }), null);
  const replaced = applyOps(structuredClone(edited), [{ op: 'set', field: 'src', clip: 'voice', value: 'new.wav' }]);
  assert.equal(replaced.tracks[0].clips[0].attrs?.['data-voice-edits'], undefined);
  write(replaced.tracks);
  const fromNew = await mixTimeline(root, 'new-take');
  assert.ok(bandLevel(fromNew, 880, 2) - bandLevel(fromNew, 220, 2) > 20);

  write(edited.tracks);
  ffmpeg('-y', '-i', join(root, 'new.wav'), join(root, 'old.wav'));
  const inPlace = await mixTimeline(root, 'replaced-in-place');
  assert.ok(bandLevel(inPlace, 880, 2) - bandLevel(inPlace, 220, 2) > 20);

  ffmpeg('-y', '-f', 'lavfi', '-i', 'aevalsrc=0.08*sin(2*PI*220*t):s=48000:d=4', join(root, 'old.wav'));
  assert.ok(voiceEdits(read().tracks[0].clips[0]));
  rmSync(join(root, data.regions[0].src));
  const missing = await mixTimeline(root, 'missing-fallback');
  closeTo(bandLevel(missing, 220, 2), bandLevel(missing, 220, 0.25), 0.1);
});

test('isolated clip and compound exports resolve and play their cleaned dialogue', { skip: !hasFfmpeg, timeout: 90_000 }, async (t) => {
  const { root, read, write } = project(t);
  ffmpeg('-f', 'lavfi', '-i', 'color=c=gray:size=160x90:rate=10:duration=4', '-f', 'lavfi', '-i',
    'aevalsrc=0.08*sin(2*PI*220*t):s=48000:d=4', '-c:v', 'libx264', '-c:a', 'aac', join(root, 'source.mp4'));
  write([{ clips: [{ id: 'voice', src: 'source.mp4' }] }]);
  await voice(root, { start: 1, end: 3, denoise: false });
  const opts = { kind: 'video', codec: 'h264', fps: 10, workers: 1, hardware: false };
  const alone = await queueExport(root, { ...opts, clip: 'voice' });
  closeTo((await loudnessOf(alone)).lufs, -14, 0.5);
  assert.ok(bandLevel(alone, 220, 1.5) > -25);

  const value = read();
  const patch = voiceEdits(value.tracks[0].clips[0]).regions[0].src;
  const folder = 'parts/dialogue';
  const wrapped = compoundOf(value, ['voice'], { voice: 4 }, folder);
  mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, folder, 'film.html'), filmHtml(wrapped.film));
  write(applyOps(value, wrapped.ops).tracks);
  const compound = await queueExport(root, opts);
  closeTo((await loudnessOf(compound)).lufs, -14, 0.5);
  assert.ok(bandLevel(compound, 220, 1.5) > -25);
  assert.ok((await filmClosure(folderView(root))).has(patch));
  assert.equal(await sweepVoiceProxies(root, Date.now() + 25 * 60 * 60 * 1000), 0);
  assert.ok(existsSync(join(root, patch)));
});

test('movie and audio delivery normalize only exports with audible processed dialogue', { skip: !hasFfmpeg, timeout: 90_000 }, async (t) => {
  const { root, write } = project(t);
  tone(join(root, 'voice.wav'), '0.08*sin(2*PI*220*t)', 8);
  tone(join(root, 'bed.wav'), '0.025*sin(2*PI*1000*t)', 8);
  write([{ clips: [{ id: 'voice', src: 'voice.wav' }] }, { clips: [{ id: 'bed', src: 'bed.wav' }] }]);
  const video = { kind: 'video', codec: 'h264', fps: 10, workers: 1, hardware: false };
  const audio = { kind: 'audio', format: 'wav' };
  const base = await loudnessOf(await queueExport(root, { ...audio, range: [5, 7] }));
  await voice(root, { start: 2, end: 3, denoise: false });
  for (const opts of [video, audio]) {
    const dry = await loudnessOf(await queueExport(root, { ...opts, range: [5, 7] }));
    closeTo(dry.lufs, base.lufs, 0.2);
    const wet = await loudnessOf(await queueExport(root, { ...opts, range: [2, 3] }));
    closeTo(wet.lufs, -14, 0.5);
  }
  await adjust(root, { clip: 'voice', op: 'mute' });
  const silent = await loudnessOf(await queueExport(root, { ...audio, range: [2, 3] }));
  assert.ok(silent.lufs < -28, JSON.stringify(silent));
});

test('both split operations and shared head and tail trims preserve the mute and duck envelopes', () => {
  const lanes = { mute: [[0, 1], [2, 0], [4, 0], [6, 1]], duck: [[0, 1], [3, 0.5], [5, 1]] };
  const initial = { tracks: [{ clips: [{ id: 'voice', src: 'voice.wav', time: [0, 6], attrs: { 'data-audio-gain': JSON.stringify(lanes) } }] }] };
  for (const split of [
    { op: 'split', clip: 'voice', left: { end: 3 }, right: { at: 3, start: 3 }, rightId: 'right' },
    { op: 'split', clip: 'voice', time: [0, 3], restTime: [3, 6], at: 3, restId: 'right' },
  ]) {
    const [left, right] = applyOps(structuredClone(initial), [split]).tracks[0].clips;
    assert.deepEqual(clipAudio(left).lanes.mute, [[0, 1], [2, 0], [3, 0]]);
    assert.deepEqual(clipAudio(right).lanes.mute, [[0, 0], [1, 0], [3, 1]]);
    assert.deepEqual(clipAudio(right).lanes.duck, [[0, 0.5], [2, 1], [3, 1]]);
  }
  const [trimmed] = applyOps(structuredClone(initial), [{ op: 'props', edits: [
    { clip: 'voice', prop: 'start', value: 3 }, { clip: 'voice', prop: 'end', value: 5 },
  ] }]).tracks[0].clips;
  assert.deepEqual(clipAudio(trimmed).lanes.duck, [[0, 0.5], [2, 1]]);
  const [setTrim] = applyOps(structuredClone(initial), [{ op: 'set', clip: 'voice', field: 'time', value: [3, 5] }]).tracks[0].clips;
  assert.deepEqual(clipAudio(setTrim).lanes, clipAudio(trimmed).lanes);
});

test('Saved music needs readable provenance, with documented permission for ND or NC', { skip: !hasFfmpeg }, async (t) => {
  const { root, write } = project(t);
  const saved = join(root, 'saved');
  const prior = process.env.PROMPTCUT_SAVED;
  process.env.PROMPTCUT_SAVED = saved;
  t.after(() => { if (prior == null) delete process.env.PROMPTCUT_SAVED; else process.env.PROMPTCUT_SAVED = prior; });
  const musicDir = join(saved, 'Music');
  mkdirSync(musicDir, { recursive: true });
  tone(join(root, 'voice.wav'), '0.08*sin(2*PI*220*t)', 4);
  write([{ clips: [{ id: 'voice', src: 'voice.wav' }] }]);
  const base = { kind: 'audio', title: 'Ledger fixture', attribution: 'Music by Fixture', license: 'CC BY 4.0' };
  const valid = { provider: 'fixture', source_url: 'https://example.com/music' };
  for (const [name, extra] of Object.entries({
    'no-provider': { source_url: valid.source_url },
    'bad-url': { ...valid, source_url: 'file:///music.wav' },
    'nd': { ...valid, license: 'CC BY-ND 4.0' },
    'nc': { ...valid, license: 'CC BY-NC 4.0', sync_permission: { video: true, commercial: false, url: 'https://example.com/limited' } },
    'permission': { ...valid, license: 'CC BY-NC-ND 4.0', sync_permission: { video: true, commercial: true, url: 'https://example.com/grant' } },
    'valid': valid,
  })) {
    const path = join(musicDir, name + '.wav');
    writeFileSync(path, readFileSync(join(root, 'voice.wav')));
    writeFileSync(path + '.source.json', JSON.stringify({ ...base, ...extra }));
  }
  const ids = (await library(root, { mood: 'Ledger', limit: 20 })).map((row) => row.id);
  assert.deepEqual(ids, ['saved/Music/permission.wav', 'saved/Music/valid.wav']);
  await assert.rejects(music(root, { op: 'add', id: 'saved/Music/nd.wav' }), /No licensed track/);
  const added = await music(root, { op: 'add', id: ids[0], duck: false });
  assert.equal(added.track.credit, base.attribution);
  const out = await queueExport(root, { kind: 'audio', format: 'wav' });
  const credits = readFileSync(out + '.credits.md', 'utf8');
  assert.match(credits, /Music by Fixture/);
  assert.match(credits, /Sync permission <https:\/\/example\.com\/grant>/);
  const doc = readFilmFile(readFileSync(join(root, 'film.html'), 'utf8')).doc;
  const installed = doc.tracks.flatMap((tr) => tr.clips).find((clip) => clip.id === added.clip);
  rmSync(join(root, installed.src + '.source.json'));
  await assert.rejects(queueExport(root, { kind: 'audio', format: 'wav' }), /Credits are missing/);
});

test('default music uses visible duration and unscoped swap and remove preserve hand-placed music', { skip: !hasFfmpeg }, async (t) => {
  const { root, write, read } = project(t);
  tone(join(root, 'voice.wav'), '0.08*sin(2*PI*220*t)', 4);
  tone(join(root, 'hand-bed.wav'), '0.025*sin(2*PI*1000*t)', 4);
  write([{ clips: [{ id: 'voice', src: 'voice.wav' }] }, { clips: [{ id: 'hand', src: 'hand-bed.wav' }] },
    { hidden: true, clips: [{ id: 'hidden', src: 'voice.wav', at: 100 }] }]);
  await assert.rejects(music(root, { op: 'remove' }), /Give a clip ID or track/);
  const first = await music(root, { op: 'add', id: 'music/morning-coffee.m4a', duck: false });
  assert.deepEqual(first.range, [0, 4]);
  const swapped = await music(root, { op: 'swap', id: 'music/birds.m4a', duck: false });
  assert.notEqual(swapped.clip, first.clip);
  await music(root, { op: 'remove' });
  assert.equal(read().tracks[1].clips[0].id, 'hand');
  await music(root, { op: 'remove', clip: 'hand' });
  assert.ok(!read().tracks.some((track) => track.clips.some((clip) => clip.id === 'hand')));
});

test('a one-second patch has one second of PCM and stops retaining a superseded file after the grace period', { skip: !hasFfmpeg }, async (t) => {
  const { root, read } = project(t);
  tone(join(root, 'voice.wav'), '0.08*sin(2*PI*220*t)', 10);
  writeFileSync(join(root, 'film.html'), filmHtml({ tracks: [{ clips: [{ id: 'voice', src: 'voice.wav' }] }] }));
  await voice(root, { start: 2, end: 3, denoise: false });
  const first = voiceEdits(read().tracks[0].clips[0]).regions[0];
  const oldFile = join(root, first.src);
  assert.ok(statSync(oldFile).size < 400_000);
  const untouched = await inspect(root, { start: 5, end: 7 });
  await voice(root, { start: 2, end: 3, denoise: false });
  const next = voiceEdits(read().tracks[0].clips[0]).regions[0];
  assert.notEqual(next.src, first.src);
  assert.ok(existsSync(oldFile), 'preserved during the grace period');
  assert.equal(await sweepVoiceProxies(root, Date.now() + 25 * 60 * 60 * 1000), 1);
  assert.ok(!existsSync(oldFile));
  assert.ok(existsSync(join(root, next.src)));
  assert.equal((await inspect(root, { start: 5, end: 7 })).lufs, untouched.lufs);
});

test('denoising preserves speech timing and the last syllable at a cut', { skip: !hasFfmpeg }, async (t) => {
  const { root, read, write } = project(t);
  // Two transients, the second only 10 ms before a non-block-aligned out point.
  tone(join(root, 'clicks.wav'), '0.7*(eq(n\\,14400)+eq(n\\,47712))', 1.2);
  write([{ clips: [{ id: 'voice', src: 'clicks.wav' }] }]);
  for (const denoise of [false, true]) {
    const result = await voice(root, { start: 0.1, end: 1.004, denoise });
    if (denoise && !result.denoise) { t.diagnostic('This FFmpeg build has no afftdn'); continue; }
    const patch = voiceEdits(read().tracks[0].clips[0]).regions[0];
    const pcm = ffmpeg('-i', join(root, patch.src), '-ac', '1', '-ar', '48000', '-f', 'f32le', '-');
    assert.equal(pcm.length / 4, 43392);
    for (const expected of [9600, 42912]) {
      let peak = 0, at = -1;
      for (let i = expected - 2400; i < Math.min(pcm.length / 4, expected + 2400); i++) {
        const value = Math.abs(pcm.readFloatLE(i * 4));
        if (value > peak) { peak = value; at = i; }
      }
      assert.ok(peak > 0.05, 'attack lost near the cut');
      closeTo(at, expected, 2);
    }
  }
});
