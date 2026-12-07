// Room tone: the take's own quiet room, laid across the gaps between dialogue clips so a cut never falls to digital silence.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { filmHtml, readFilmFile } from '../lib/film-doc.mjs';
import { filmSound, mix, open } from '../lib/shared.mjs';
import { denoiseFor, quietestStretch } from './sound-dsp.mjs';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
const RATE = 16_000;

test('the quietest stretch with the room in it: never digital silence, never talking', () => {
  let x = 7;
  const rand = () => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return (x / 2 ** 32) * 2 - 1; };
  const pcm = Float32Array.from({ length: RATE * 6 }, (_, i) => {
    const t = i / RATE;
    if (t >= 1 && t < 1.6) return 0; // a gap an edit left
    const room = (t >= 4 && t < 4.7 ? 0.002 : 0.004) * rand();
    return room + (t < 1 || (t > 2 && t < 3.5) ? 0.2 * Math.sin(2 * Math.PI * 180 * t) : 0);
  });
  const found = quietestStretch(pcm, RATE);
  assert.ok(found.at >= 4 && found.at + 0.5 <= 4.7, JSON.stringify(found));
  assert.ok(found.level < -55 && found.level > -65, JSON.stringify(found));
  assert.equal(quietestStretch(new Float32Array(RATE * 2), RATE), null);
  assert.equal(quietestStretch(new Float32Array(RATE * 0.2), RATE), null);
});

/** The quietest 50 ms of a mix between two seconds, in dBFS. */
function quietestIn(file, from, to) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(from), '-t', String(to - from), '-i', file, '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-']);
  const pcm = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length - (raw.length % 4)));
  let low = Infinity;
  for (let i = 0; i + 800 <= pcm.length; i += 800) {
    let sum = 0;
    for (let j = i; j < i + 800; j++) sum += pcm[j] * pcm[j];
    low = Math.min(low, 10 * Math.log10(sum / 800 + 1e-20));
  }
  return low;
}

test('room tone fills the gap between two cut clips, under the talking, and comes off again', { skip: !hasFfmpeg, timeout: 90_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-room-tone-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  /* a take: a room's noise all through, talking in two places */
  ffmpeg('-f', 'lavfi', '-i', 'anoisesrc=a=0.004:c=pink:d=8:r=48000:s=4', '-f', 'lavfi', '-i',
    'aevalsrc=0.2*sin(2*PI*180*t)*(between(t\\,0.5\\,2.5)+between(t\\,4.5\\,6.5)):s=48000:d=8', '-filter_complex', 'amix=inputs=2:normalize=0', join(root, 'take.wav'));
  /* cut with a gap between the two halves, as a hand edit can leave */
  writeFileSync(join(root, 'film.html'), filmHtml({ tracks: [{ clips: [
    { id: 'a', src: 'take.wav', at: 0, time: [0, 3] }, { id: 'b', src: 'take.wav', at: 3.4, time: [4, 7] }] }] }));
  const mixed = async (name) => {
    const project = await open(root);
    try {
      const file = join(root, `${name}.wav`);
      await mix(await filmSound(project, 0), project.film.meta.duration, file, ['-c:a', 'pcm_f32le']);
      return file;
    } finally { await project.close(); }
  };
  const before = quietestIn(await mixed('before'), 3.05, 3.35);
  assert.ok(before < -90, `the gap is digital silence before: ${before}`);
  const { roomTone } = await import('./sound-actions.mjs');
  const made = await roomTone(root, {});
  t.diagnostic(`room tone from ${made.at}s at ${made.level} dB; gap before ${before.toFixed(1)} dB`);
  assert.ok(made.level < -40 && made.level > -70, JSON.stringify(made));
  /* the take has no 2.5 s of room alone (talking 0.5-2.5 s and 4.5-6.5 s): 1 s, played forward then back */
  assert.equal(made.length, 1);
  assert.deepEqual(made.gaps, [[3, 3.4]]);
  const after = quietestIn(await mixed('after'), 3.05, 3.35);
  t.diagnostic(`gap after ${after.toFixed(1)} dB`);
  assert.ok(after > -75 && after < -40, `the gap has the room in it after: ${after}`);
  const value = readFilmFile(readFileSync(join(root, 'film.html'), 'utf8')).value;
  const room = value.tracks.flatMap((track) => track.clips).filter((clip) => clip.attrs?.['data-room-tone'] === 'true');
  assert.equal(room.length, 1, 'only across the gap, not under the talking');
  assert.ok(Math.abs(room[0].at - 2.95) < 0.01 && Math.abs(room[0].time[1] - room[0].time[0] - 0.5) < 0.01, JSON.stringify(room[0]));
  /* a clip of the dialogue, set by the balance like the talking: no gain of its own, not on an effects track */
  assert.equal(room[0].attrs['data-sound-role'], 'voice');
  assert.equal(room[0].attrs['data-sound-manual'], undefined);
  assert.equal(room[0].volume, undefined);
  const track = value.tracks.find((tr) => tr.clips.includes(room[0]));
  assert.notEqual(track.attrs?.['data-sound-role'], 'sfx');
  /* again: it replaces its own */
  await roomTone(root, {});
  assert.equal(readFilmFile(readFileSync(join(root, 'film.html'), 'utf8')).value.tracks.flatMap((track) => track.clips)
    .filter((clip) => clip.attrs?.['data-room-tone'] === 'true').length, 1);
  assert.equal((await roomTone(root, { remove: true })).removed, 1);
});

test('a take with no quiet passage gives no room tone: foreground sound is never looped', () => {
  /* a 180 Hz tone at about -11 dBFS all through, its level stepping a little */
  const pcm = Float32Array.from({ length: RATE * 6 }, (_, i) => (0.35 + 0.05 * Math.floor(i / RATE) % 2) * Math.sin(2 * Math.PI * 180 * i / RATE));
  assert.equal(quietestStretch(pcm, RATE), null);
});

test('room tone works on a long take (over four and a half minutes), and refuses one with no quiet', { skip: !hasFfmpeg, timeout: 120_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-room-long-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  /* 280 s: the room all through, talking eight seconds in every ten; cut into two clips with a gap */
  ffmpeg('-f', 'lavfi', '-i', 'anoisesrc=a=0.004:c=pink:d=280:r=16000:s=2', '-f', 'lavfi', '-i',
    'aevalsrc=0.2*sin(2*PI*180*t)*lt(mod(t\\,10)\\,8)*lt(t\\,270):s=16000:d=280', '-filter_complex', 'amix=inputs=2:normalize=0',
    '-ac', '1', '-c:a', 'pcm_s16le', join(root, 'long.wav'));
  ffmpeg('-f', 'lavfi', '-i', 'aevalsrc=0.35*sin(2*PI*180*t):s=16000:d=6', '-c:a', 'pcm_s16le', join(root, 'loud.wav'));
  writeFileSync(join(root, 'film.html'), filmHtml({ tracks: [{ clips: [{ id: 'a', src: 'long.wav', at: 0, time: [0, 140] },
    { id: 'b', src: 'long.wav', at: 141, time: [141, 280] }] }] }));
  const { roomTone } = await import('./sound-actions.mjs');
  const made = await roomTone(root, {});
  assert.ok(made.at >= 0 && made.at < 280 && made.level < -45 && made.length === 2.5, JSON.stringify(made));
  assert.deepEqual(made.gaps, [[140, 141]]);
  writeFileSync(join(root, 'film.html'), filmHtml({ tracks: [{ clips: [{ id: 'c', src: 'loud.wav', at: 0, time: [0, 2] }, { id: 'd', src: 'loud.wav', at: 3, time: [3, 6] }] }] }));
  await assert.rejects(roomTone(root, {}), /no quiet stretch/);
});

test('room tone from a cleaned take is cleaned the same way, and a film with no gaps gets none', { skip: !hasFfmpeg, timeout: 90_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-room-clean-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  ffmpeg('-f', 'lavfi', '-i', 'anoisesrc=a=0.004:c=pink:d=10:r=48000:s=5', '-f', 'lavfi', '-i',
    'aevalsrc=0.2*sin(2*PI*180*t)*(between(t\\,0.5\\,2.5)+between(t\\,6.5\\,9)):s=48000:d=10', '-filter_complex', 'amix=inputs=2:normalize=0', join(root, 'take.wav'));
  writeFileSync(join(root, 'film.html'), filmHtml({ tracks: [{ clips: [{ id: 'a', src: 'take.wav', at: 0, time: [0, 10] }] }] }));
  const { roomTone, voice } = await import('./sound-actions.mjs');
  assert.equal((await roomTone(root, {})).gaps, 0);
  /* a short gap (0.2 s: one piece of the 2.5 s room is enough) and one too short to matter (0.03 s) */
  writeFileSync(join(root, 'film.html'), filmHtml({ tracks: [{ clips: [{ id: 'a', src: 'take.wav', at: 0, time: [0, 3] }, { id: 'b', src: 'take.wav', at: 3.2, time: [6, 8] },
    { id: 'c', src: 'take.wav', at: 5.23, time: [8, 10] }] }] }));
  /* the dialogue's denoise is set once for the take (two cut pieces, one floor), never over 12 dB */
  const cleaned = await voice(root, {});
  assert.equal(cleaned.noise.length, 1, JSON.stringify(cleaned.noise));
  const { floor, nr, nf } = cleaned.noise[0];
  assert.ok(floor < -55 && floor > -70, JSON.stringify(cleaned.noise));
  assert.deepEqual({ nr, nf }, denoiseFor(floor));
  const made = await roomTone(root, {});
  assert.equal(made.cleaned, true);
  assert.equal(made.length, 2.5);
  assert.deepEqual(made.gaps, [[3, 3.2]]);
});

test('room tone in a range replaces only its own there; gaps closed, it is taken away; the take\'s own sound is used', { skip: !hasFfmpeg, timeout: 90_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-room-range-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  /* two sounds in the file: the first silent, the second the take (room and talking) */
  ffmpeg('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=12', '-f', 'lavfi', '-i', 'anoisesrc=a=0.004:c=pink:d=12:r=48000:s=6', '-f', 'lavfi', '-i',
    'aevalsrc=0.2*sin(2*PI*180*t)*(between(t\\,0.5\\,2.5)+between(t\\,7\\,11)):s=48000:d=12',
    '-filter_complex', '[1][2]amix=inputs=2:normalize=0[take]', '-map', '0', '-map', '[take]', '-c:a', 'pcm_s16le', join(root, 'take.mkv'));
  const clip = (id, at, time) => ({ id, src: 'take.mkv', sound: true, stream: 2, at, time });
  const film = (clips) => writeFileSync(join(root, 'film.html'), filmHtml({ tracks: [{ clips }] }));
  film([clip('a', 0, [0, 3]), clip('b', 3.5, [7, 9]), clip('c', 6, [9, 11])]);
  const { roomTone } = await import('./sound-actions.mjs');
  const room = () => readFilmFile(readFileSync(join(root, 'film.html'), 'utf8')).value.tracks.flatMap((track) => track.clips)
    .filter((c) => c.attrs?.['data-room-tone'] === 'true');
  const made = await roomTone(root, {});
  assert.deepEqual(made.gaps, [[3, 3.5], [5.5, 6]]);
  assert.ok(made.level < -45 && made.level > -75, `the take's room (its second sound), not the silent first one: ${made.level}`);
  const bed = join(root, room()[0].src.split('#')[0]);
  assert.ok(quietestIn(bed, 0, 1) > -80, `the room tone file has the room in it: ${quietestIn(bed, 0, 1)}`);
  const first = room().find((c) => c.at < 4).id;
  await roomTone(root, { start: 5, end: 7 });
  assert.equal(room().length, 2);
  assert.ok(room().some((c) => c.id === first), 'the first gap\'s room tone kept');
  /* the gaps closed (as an edit in Studio would): room tone run again takes its own away */
  const { changeProjectFilm } = await import('./film.mjs');
  await changeProjectFilm(root, (value) => {
    value.tracks[0].clips = [clip('a', 0, [0, 3]), clip('b', 3, [7, 9]), clip('c', 5, [9, 11])];
    return { value };
  });
  assert.deepEqual([(await roomTone(root, {})).removed, room().length], [2, 0]);
});
