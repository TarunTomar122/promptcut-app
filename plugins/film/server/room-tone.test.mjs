// Room tone: the take's own quietest half-second, looped under the dialogue so a cut never falls to digital silence.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { filmHtml, readFilmFile } from '../lib/film-doc.mjs';
import { filmSound, mix, open } from '../lib/shared.mjs';
import { quietestStretch } from './room-tone.mjs';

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
  const after = quietestIn(await mixed('after'), 3.05, 3.35);
  t.diagnostic(`gap after ${after.toFixed(1)} dB`);
  assert.ok(after > -75 && after < -40, `the gap has the room in it after: ${after}`);
  const value = readFilmFile(readFileSync(join(root, 'film.html'), 'utf8')).value;
  const room = value.tracks.flatMap((track) => track.clips).find((clip) => clip.attrs?.['data-room-tone'] === 'true');
  assert.equal(room.at ?? 0, 0);
  assert.ok(Math.abs(room.time[1] - 6.4) < 0.01, JSON.stringify(room.time));
  /* again: it replaces its own */
  await roomTone(root, {});
  assert.equal(readFilmFile(readFileSync(join(root, 'film.html'), 'utf8')).value.tracks.flatMap((track) => track.clips)
    .filter((clip) => clip.attrs?.['data-room-tone'] === 'true').length, 1);
  assert.equal((await roomTone(root, { remove: true })).removed, 1);
});
