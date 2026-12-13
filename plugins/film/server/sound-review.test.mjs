// What the sound balance measured, for a review: one row per clip it weighed, the same numbers it planned with, the
// same plan with or without anyone asking, and many trims of a few files metered together as one at a time would.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { balanceSound } from './sound-mix.mjs';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const KEYS = ['at', 'fixed', 'fresh', 'heard', 'id', 'length', 'lufs', 'name', 'peak', 'role', 'volume'];

/** Speech-like bursts: a tone at `amp`, 0.9 s on in every 1.3 s, 20 s long, mono 16 kHz. */
function tone(file, amp, hz) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i',
    `aevalsrc=${amp}*sin(2*PI*${hz}*t)*(0.6+0.4*sin(2*PI*3*t))*lt(mod(t\\,1.3)\\,0.9):s=16000:d=20`, '-ac', '1', file]);
}

/** A project of a quiet, a loud and a middling talker and a music bed, in a fresh folder. */
function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'promptcut-sound-review-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'music'));
  tone(join(root, 'talk-a.wav'), 0.02, 180);
  tone(join(root, 'talk-b.wav'), 0.5, 240);
  tone(join(root, 'talk-c.wav'), 0.1, 300);
  tone(join(root, 'music/bed.wav'), 0.3, 440);
  return root;
}

/** 42 trims of the three talkers, a repeat, a voice levelled by hand, one silenced, one off, a bed, a locked track, a muted one. */
function film() {
  const voice = [];
  let at = 0;
  for (const f of ['a', 'b', 'c']) for (let k = 0; k < 14; k++) {
    voice.push({ id: `${f}${k}`, src: `talk-${f}.wav`, time: [k * 1.3, k * 1.3 + 1.2], at });
    at += 1.2;
  }
  voice.push({ id: 'again', src: 'talk-a.wav', time: [0, 1.2], at }, { id: 'manual', src: 'talk-b.wav', time: [2, 4], at: at + 1.2, volume: 0.5, attrs: { 'data-sound-manual': 'true' } },
    { id: 'silent', src: 'talk-b.wav', time: [2, 4], at, volume: 0 }, { id: 'off', src: 'talk-b.wav', time: [2, 4], at, disabled: true });
  return { tracks: [
    { id: 'voice', attrs: { 'data-sound-role': 'voice' }, clips: voice },
    { id: 'music', clips: [{ id: 'bed', src: 'music/bed.wav', time: [0, 20], at: 0 },
      { id: 'bed-by-hand', src: 'music/bed.wav', time: [0, 5], at: 0, volume: 0.3, attrs: { 'data-sound-manual': 'true' } }] },
    { id: 'locked', locked: true, clips: [{ id: 'locked-voice', src: 'talk-c.wav', attrs: { 'data-sound-role': 'voice' }, time: [0, 3], at: 0 },
      { id: 'locked-music', src: 'music/bed.wav', time: [0, 3], at: 0 }] },
    { id: 'muted', muted: true, clips: [{ id: 'muted-voice', src: 'talk-a.wav', time: [0, 3], at: 0 }] },
  ] };
}

/** Every file under `root`, relative to it. */
const filesIn = (root) => readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(root, join(e.parentPath, e.name))).sort();

test('the balance says what each clip it weighed measured, the plan unchanged by asking', { skip: !hasFfmpeg, timeout: 120_000 }, async (t) => {
  const root = project(t);
  const before = filesIn(root);
  let rows = null, calls = 0;
  const value = film();
  const balanced = await balanceSound(root, value, { loudness: -14, onMeasurements: (said) => { rows = said; calls++; } });
  assert.equal(calls, 1);
  assert.ok(balanced, 'it set levels');
  /* only the project's own cache is written */
  assert.deepEqual(filesIn(root).filter((f) => !before.includes(f)), ['.promptcut/cache/sound-measure.json']);

  const ids = rows.map((row) => row.id);
  assert.equal(rows.length, 46);
  assert.deepEqual(ids.slice(0, 42), ['a', 'b', 'c'].flatMap((f) => Array.from({ length: 14 }, (_, k) => `${f}${k}`)));
  assert.deepEqual(ids.slice(42).sort(), ['again', 'bed', 'locked-voice', 'manual']);
  for (const left of ['silent', 'off', 'bed-by-hand', 'locked-music', 'muted-voice']) assert.ok(!ids.includes(left), `${left} is not weighed`);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).filter((key) => key !== 'speech' && key !== 'trim').sort(), KEYS);
    for (const field of Object.values(row)) if (typeof field === 'string') assert.ok(!/[\\/]/.test(field), `no paths: ${field}`);
    assert.equal(row.fresh, true);
    assert.equal(row.heard, false);
  }
  const by = Object.fromEntries(rows.map((row) => [row.id, row]));
  assert.equal(by.a3.name, 'talk-a.wav');
  assert.equal(by.bed.role, 'music');
  assert.equal(by.bed.speech, undefined, 'music has no speech');
  assert.ok(by.a3.speech.length > 0, 'a voice has its talking');
  assert.deepEqual([by.manual.fixed, by.manual.volume], [true, 0.5]);
  assert.equal(by['locked-voice'].fixed, true);
  assert.deepEqual([by.a3.fixed, by.a3.volume, by.a3.at], [false, 1, 3 * 1.2]);
  assert.ok(Math.abs(by.a3.length - 1.2) < 1e-9);
  /* the quiet talker 28 dB under the loud one (0.02 against 0.5) */
  assert.ok(Math.abs((by.b3.lufs - by.a3.lufs) - 28) < 1.5, `${by.a3.lufs} / ${by.b3.lufs}`);
  assert.ok(by.b3.peak > by.a3.peak);
  assert.deepEqual(by.again.lufs, by.a0.lufs, 'a repeated trim measures the same');

  /* asked again: all kept, the same numbers and the same plan */
  let again = null;
  const second = await balanceSound(root, value, { loudness: -14, onMeasurements: (said) => { again = said; } });
  assert.deepEqual(second, balanced);
  assert.ok(again.every((row) => row.fresh === false));
  assert.deepEqual(again.map(({ fresh: _, ...row }) => row), rows.map(({ fresh: _, ...row }) => row));

  /* not asked, in another project: the same plan */
  const other = project(t);
  assert.deepEqual(await balanceSound(other, film(), { loudness: -14 }), balanced);
});

test('trims metered together measure as each alone does', { skip: !hasFfmpeg, timeout: 120_000 }, async (t) => {
  const root = project(t);
  let many = null;
  await balanceSound(root, film(), { onMeasurements: (said) => { many = said; } });
  for (const id of ['a3', 'b9', 'c13']) {
    const clip = film().tracks[0].clips.find((c) => c.id === id);
    const alone = project(t);
    let one = null;
    await balanceSound(alone, { tracks: [{ id: 'voice', attrs: { 'data-sound-role': 'voice' }, clips: [clip] }] }, { onMeasurements: (said) => { one = said; } });
    const [row] = one;
    const same = many.find((r) => r.id === id);
    assert.deepEqual([row.lufs, row.peak, row.speech], [same.lufs, same.peak, same.speech], id);
  }
});

test('no clip to weigh: told so, nothing set', { skip: !hasFfmpeg }, async (t) => {
  const root = project(t);
  let rows = null;
  const result = await balanceSound(root, { tracks: [{ id: 'muted', muted: true, clips: [{ id: 'x', src: 'talk-a.wav', time: [0, 2], at: 0 }] }] },
    { onMeasurements: (said) => { rows = said; } });
  assert.equal(result, null);
  assert.deepEqual(rows, []);
});
