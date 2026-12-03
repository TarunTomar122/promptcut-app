import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { hearRole, roleFrom, soundFeatures } from './sound-kind.mjs';

const run = promisify(execFile);
const library = join(dirname(fileURLToPath(import.meta.url)), '../../../packages/promptcut/library');

/** Talking, roughly: voiced syllables (a 140 Hz voice with its harmonics), phrases, and pauses between them. */
function speechLike(seconds) {
  const rate = 16_000;
  const pcm = new Int16Array(seconds * rate);
  for (let i = 0; i < pcm.length; i++) {
    const t = i / rate;
    const inPhrase = t % 2.6 < 1.8;
    const syllable = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4.5 * t);
    let x = 0;
    for (let h = 2; h <= 12; h++) x += Math.sin(2 * Math.PI * 140 * h * t) / h;
    pcm[i] = inPhrase ? Math.round(9000 * syllable * x / 2) : Math.round((Math.random() - 0.5) * 40);
  }
  return pcm;
}

test('a short sound is an effect, a tagged song music, talking a voice, a bass line that plays on music', () => {
  assert.equal(roleFrom({ duration: 1.2, pause: 0.5, bass: -20 }), 'sfx');
  assert.equal(roleFrom({ duration: 120, pause: 0.4, bass: -20 }, true), 'music');
  assert.equal(roleFrom({ duration: 60, pause: 0.3, bass: -12 }), 'voice');
  /* staccato funk: pauses nearly like talking, but the bass carries it */
  assert.equal(roleFrom({ duration: 200, pause: 0.17, bass: -3.9 }), 'music');
  assert.equal(roleFrom({ duration: 200, pause: 0.01, bass: -15.9 }), 'music');
  assert.equal(roleFrom(soundFeatures(speechLike(20), 20)), 'voice');
});

test('heard from real files: the library music is music, its effects are effects, talking is a voice', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'promptcut-sound-kind-'));
  try {
    for (const name of ['funkorama', 'morning-coffee', 'clear-air', 'tech-live']) {
      assert.equal(await hearRole(join(library, 'music', `${name}.m4a`), 1), 'music', name);
    }
    assert.equal(await hearRole(join(library, 'sfx', 'pop.ogg'), 1), 'sfx');
    const raw = join(folder, 'talk.pcm');
    const pcm = speechLike(30);
    await writeFile(raw, Buffer.from(pcm.buffer));
    const wav = join(folder, 'talk.wav');
    await run('ffmpeg', ['-v', 'error', '-f', 's16le', '-ar', '16000', '-ac', '1', '-i', raw, wav]);
    assert.equal(await hearRole(wav, 1), 'voice');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
