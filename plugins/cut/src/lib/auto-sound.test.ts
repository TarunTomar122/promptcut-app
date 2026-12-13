import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Clip, Film } from '@promptcut/film/page';
import { audioLayoutChanged, soundCheck, soundAfterEdit, soundEnabled } from './auto-sound.ts';

const take: Clip = { id: 'a', src: 'voice.mp4', sound: true, volume: 0.91, time: [1, 3] };
const film = (...clips: Clip[]): Film => ({ tracks: [{ clips }] });

test('manual levels, fades, mute, and the mixer itself leave the other levels alone', () => {
  for (const patch of [{ volume: 0.42 }, { volume: 0 }, { disabled: true } as const,
    { overrides: [{ fade: [0.2, 0.2] }] }, { volume: 0.8, attrs: { 'data-sound-mix': '1:0.8' } }]) {
    const changed = film({ ...take, ...patch });
    assert.equal(audioLayoutChanged(film(take), changed), false);
    assert.equal(audioLayoutChanged(changed, film(take)), false);
  }
});

test('sound added, removed, retimed or replaced can still balance', () => {
  const bed = { id: 'bed', src: 'music.m4a' };
  assert.ok(audioLayoutChanged(film(take), film(take, bed)));
  assert.ok(audioLayoutChanged(film(take, bed), film(take)));
  for (const patch of [{ at: 3 }, { speed: 2 }, { time: [1, 2] as [number, number] }, { stream: 2 }, { src: 'other.mp4' }]) {
    assert.ok(audioLayoutChanged(film(take), film({ ...take, ...patch })));
  }
});

test('reordering rows, an image or a silent cutaway do not touch the mix', () => {
  const silent = { id: 'b', src: 'cutaway.mp4', volume: 0 };
  assert.equal(audioLayoutChanged(film(take), film(silent, take, { id: 'c', src: 'photo.jpg' })), false);
  assert.equal(audioLayoutChanged(film(take, silent), film({ ...silent, at: 1 }, take)), false);
});

test('trimming balanced voice holds its levels unless the music needs to duck at a new time', () => {
  const mixed = { ...take, attrs: { 'data-sound-mix': '1:0.91' } };
  const short: Clip = { ...mixed, time: [1, 1.5] };
  const music = { id: 'bed', src: 'song.m4a', attrs: { 'data-sound-role': 'music', 'data-sound-mix': '1:0.2' } };
  assert.equal(audioLayoutChanged(film(mixed), film(short)), false);
  assert.ok(audioLayoutChanged(film(mixed, music), film(short, music)));
  assert.ok(audioLayoutChanged(film(music, mixed), film(music, short)));
  assert.ok(audioLayoutChanged(film(mixed), film(mixed, music)));
  assert.equal(audioLayoutChanged(film(mixed), film()), false);
});

test('export and a pending balance share the same write and its exact revision', async () => {
  let count = 0;
  const reply = Promise.withResolvers<{ changed: boolean; revision: string }>();
  const check = soundCheck('trim', () => { count++; return reply.promise; });
  assert.equal(check.pending, true);
  const timer = check.finish();
  assert.equal(check.running, timer);
  const exporting = check.finish();
  assert.equal(count, 1);
  reply.resolve({ changed: true, revision: 'mixed' });
  assert.deepEqual(await Promise.all([timer, exporting, check.finish()]), ['mixed', 'mixed', 'mixed']);
  assert.equal(count, 1);
  assert.equal(check.pending, false);
});

test('a lost response can be retried and no balance keeps the requested revision', async () => {
  let tries = 0;
  const check = soundCheck('trim', async () => {
    if (!tries++) throw new Error('lost response');
    return { changed: false };
  });
  await assert.rejects(check.finish(), /sound mix/);
  assert.equal(check.pending, true);
  assert.equal(await check.finish(), 'trim');
  assert.equal(tries, 2);
});

test('only an explicit Sound setting asks for the balance after a trim', () => {
  assert.equal(soundEnabled('<meta name="promptcut-sound" content="off:medium">'), false);
  assert.equal(soundEnabled('<audio src="song.m4a"></audio>'), false);
  for (const level of ['low', 'medium', 'high']) {
    assert.ok(soundEnabled(`<head>\n<meta name="promptcut-sound" content="on:${level}">\n</head>`));
  }
});

test('a quick level edit carries a pending trim check forward without repeating a completed mix', async () => {
  const saved = film({ ...take, time: [1, 2] });
  const quieter = film({ ...take, time: [1, 2], volume: 0.4 });
  const prior = soundAfterEdit(film(take), saved, 'trim', null, assert.fail);
  assert.ok(prior);
  const reply = Promise.withResolvers<{ changed: boolean; revision: string }>();
  const level = soundAfterEdit(saved, quieter, 'manual', prior, () => reply.promise);
  assert.ok(level);
  const exporting = level.finish();
  const watcher = soundAfterEdit(quieter, quieter, 'balanced', level, assert.fail);
  reply.resolve({ changed: true, revision: 'balanced' });
  assert.equal(await exporting, 'balanced');
  assert.equal(await watcher?.finish(), 'balanced');
  assert.equal(soundAfterEdit(quieter, saved, 'another-level', watcher, assert.fail), null);
});
