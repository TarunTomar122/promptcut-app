import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIX_ENGINE, MOST_BYTES, mixCache, mixDir, mixKey } from './mix-cache.mjs';
import { filmHtml } from './film-doc.mjs';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

test('a mix key changes with every sound input and nothing else', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-mix-key-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const a = join(dir, 'a.wav'), b = join(dir, 'b.wav');
  writeFileSync(a, 'one'); writeFileSync(b, 'two');
  /** @type {import('promptcut/kernel/media-tools').MixClip[]} */
  const clips = [{ file: a, at: 0, from: 0, to: 2, volume: 1, speed: 1 }, { file: b, at: 1, from: 0.5, to: 3, volume: 0.5, speed: 1, fade: { in: 0.2, out: 0.3, length: 2.5, skip: 0 } }];
  const base = { clips, duration: 4, codec: ['-c:a', 'aac', '-b:a', '192k'], loudness: -16 };
  const key = mixKey(base);
  assert.match(key, /^[0-9a-f]{40}$/);
  assert.equal(mixKey(structuredClone(base)), key, 'the same inputs, the same key');
  assert.equal(mixKey({ ...base, clips: [...clips] }), key);
  const second = (/** @type {Partial<import('promptcut/kernel/media-tools').MixClip>} */ change) => ({ ...base, clips: [clips[0], { ...clips[1], ...change }] });
  const changes = {
    offset: second({ at: 1.5 }), trimIn: second({ from: 0.6 }), trimOut: second({ to: 2.9 }), gain: second({ volume: 0.6 }),
    fade: second({ fade: { in: 0.4, out: 0.3, length: 2.5, skip: 0 } }), speed: second({ speed: 1.25 }), reverse: second({ reverse: true }),
    stream: second({ stream: 2 }), envelope: second({ gains: [[[0, 1], [1, 0.5]]] }), effect: second({ voiceFixed: true }),
    file: second({ file: a }), removed: { ...base, clips: [clips[0]] }, order: { ...base, clips: [clips[1], clips[0]] },
    duration: { ...base, duration: 5 }, codec: { ...base, codec: ['-c:a', 'libopus', '-b:a', '160k'] },
    loudness: { ...base, loudness: -14 }, noLoudness: { ...base, loudness: undefined },
  };
  const seen = new Set([key]);
  for (const [what, inputs] of Object.entries(changes)) {
    const k = mixKey(inputs);
    assert.ok(!seen.has(k), `${what} changes the key`);
    seen.add(k);
  }
  /* a file's content and its times: the same path made again is another sound */
  writeFileSync(b, 'TWO');
  const rewritten = mixKey(base);
  assert.notEqual(rewritten, key, 'a file rewritten');
  assert.equal(typeof MIX_ENGINE, 'number');
  /* a footage-size file is known by its size and times, not read */
  const big = join(dir, 'big.wav');
  writeFileSync(big, Buffer.alloc(2 ** 20 + 1));
  const bigKey = mixKey({ ...base, clips: [{ ...clips[0], file: big }] });
  utimesSync(big, new Date(2001, 1, 1), new Date(2001, 1, 1));
  assert.notEqual(mixKey({ ...base, clips: [{ ...clips[0], file: big }] }), bigKey, 'a large file touched');
});

test('a kept mix comes back with what was said with it, and only a few are kept', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pc-mix-cache-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cache = mixCache(root);
  /** the inputs of a mix, and its key @param {number} i */
  const inputs = (i) => ({ clips: [], duration: i + 1, codec: ['-c:a', 'aac'], loudness: null });
  const k = (/** @type {number} */ i) => mixKey(inputs(i));
  const made = join(root, 'sound.m4a');
  writeFileSync(made, 'mixed sound');
  const meta = { targetLufs: -14, ceiling: -1.5, loud: { before: { lufs: -Infinity, peak: -Infinity }, after: { lufs: -14.1, peak: -1.6 } } };
  assert.equal(cache.take(k(0), join(root, 'none.m4a')), null, 'nothing kept yet');
  cache.keep(k(0), made, meta, inputs(0));
  const to = join(root, 'again.m4a');
  assert.deepEqual(cache.take(k(0), to), meta, '-Infinity comes back as it was');
  assert.equal(readFileSync(to, 'utf8'), 'mixed sound');
  /* a mix whose file changed under it is not taken, and goes */
  writeFileSync(join(mixDir(root), `${k(0)}.m4a`), 'truncated');
  assert.equal(cache.take(k(0), to), null);
  assert.ok(!existsSync(join(mixDir(root), `${k(0)}.json`)));
  for (let i = 1; i <= 7; i++) {
    cache.keep(k(i), made, meta, inputs(i));
    const t0 = new Date(Date.now() - (20 - i) * 1000);
    utimesSync(join(mixDir(root), `${k(i)}.json`), t0, t0);
  }
  /* the one used last stays, though it was kept first */
  cache.take(k(1), to);
  cache.keep(k(8), made, meta, inputs(8));
  cache.keep(k(9), made, meta, inputs(9));
  const notes = readdirSync(mixDir(root)).filter((n) => n.endsWith('.json')).sort();
  assert.equal(notes.length, 8, notes.join(' '));
  assert.ok(notes.includes(`${k(1)}.json`) && notes.includes(`${k(9)}.json`) && !notes.includes(`${k(2)}.json`), notes.join(' '));
  assert.equal(readdirSync(mixDir(root)).filter((n) => n.endsWith('.m4a')).length, 8, 'their mixes with them');
});

test('a mix is not kept when its sources changed while it was made, nor when it alone is over the cache\'s bytes', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pc-mix-keep-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cache = mixCache(root);
  const voice = join(root, 'vo.wav');
  writeFileSync(voice, 'voice A');
  const meta = { ceiling: -1, loud: null };
  const inputs = { clips: [{ file: voice, at: 0, from: 0, to: 1, volume: 1 }], duration: 1, codec: ['-c:a', 'aac'], loudness: null };
  const keyOfA = mixKey(inputs);
  const made = join(root, 'sound.m4a');
  writeFileSync(made, 'the mix of B');
  /* replaced between the key and the mix: what was mixed may be B, and is not kept as A's */
  writeFileSync(voice, 'voice B');
  cache.keep(keyOfA, made, meta, inputs);
  writeFileSync(voice, 'voice A');
  assert.equal(cache.take(keyOfA, join(root, 'to.m4a')), null, 'A put back does not play B');
  /* swapped and put back while it was mixed (an undo): the same bytes, yet another key, so not kept as A's */
  const keyBefore = mixKey(inputs);
  writeFileSync(voice, 'voice B');
  writeFileSync(voice, 'voice A');
  cache.keep(keyBefore, made, meta, inputs);
  assert.equal(cache.take(keyBefore, join(root, 'to.m4a')), null, 'A put back mid-mix does not play what was read between');
  /* the same, unchanged: kept */
  const keyNow = mixKey(inputs);
  cache.keep(keyNow, made, meta, inputs);
  assert.deepEqual(cache.take(keyNow, join(root, 'to.m4a')), meta);
  /* one mix over the bytes kept: not kept, and nothing kept before it goes */
  const huge = join(root, 'huge.wav');
  writeFileSync(huge, '');
  truncateSync(huge, MOST_BYTES + 1);
  const other = { ...inputs, duration: 2 };
  cache.keep(mixKey(other), huge, meta, other);
  assert.ok(!existsSync(join(mixDir(root), `${mixKey(other)}.json`)), 'the oversized mix is not kept');
  assert.deepEqual(cache.take(keyNow, join(root, 'to.m4a')), meta, 'the one kept before stays');
  /* one there already (an older Promptcut kept it) does not push the others out either */
  const big = mixKey({ ...inputs, duration: 3 });
  writeFileSync(join(mixDir(root), `${big}.wav`), '');
  truncateSync(join(mixDir(root), `${big}.wav`), MOST_BYTES + 1);
  writeFileSync(join(mixDir(root), `${big}.json`), JSON.stringify({ file: `${big}.wav`, size: MOST_BYTES + 1, digest: '', meta }));
  const third = { ...inputs, duration: 4 };
  cache.keep(mixKey(third), made, meta, third);
  assert.ok(!existsSync(join(mixDir(root), `${big}.wav`)), 'the oversized one goes');
  assert.deepEqual(cache.take(keyNow, join(root, 'to.m4a')), meta, 'the others stay');
  assert.deepEqual(cache.take(mixKey(third), join(root, 'to.m4a')), meta);
});

test('a kept mix damaged at the same size, or a note whose measurement is not one, is no kept mix and goes', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pc-mix-damaged-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cache = mixCache(root);
  const made = join(root, 'sound.m4a');
  writeFileSync(made, 'ftyp header and samples');
  const meta = { targetLufs: -14, ceiling: -1.5, loud: { before: { lufs: -20, peak: -6 }, after: { lufs: -14, peak: -1.6 } } };
  const inputs = (/** @type {number} */ d) => ({ clips: [], duration: d, codec: ['-c:a', 'aac'], loudness: -14 });
  const key = mixKey(inputs(1));
  cache.keep(key, made, meta, inputs(1));
  const to = join(root, 'to.m4a');
  assert.deepEqual(cache.take(key, to), meta);
  /* the same bytes count, others in them */
  writeFileSync(join(mixDir(root), `${key}.m4a`), 'XXXX header and samples');
  assert.equal(cache.take(key, to), null, 'a damaged mix is not taken');
  assert.ok(!existsSync(to), 'nor left where it was copied');
  assert.deepEqual(readdirSync(mixDir(root)), [], 'and it goes');
  /* a measurement render could not say (loudnessLines would throw after the mux) */
  for (const bad of [{ ...meta, loud: {} }, { ...meta, loud: { before: { lufs: -20 }, after: meta.loud.after } }, { ...meta, ceiling: '-1' }, { ...meta, targetLufs: null }, null]) {
    cache.keep(key, made, meta, inputs(1));
    const note = join(mixDir(root), `${key}.json`);
    writeFileSync(note, JSON.stringify({ ...JSON.parse(readFileSync(note, 'utf8')), meta: bad }));
    assert.equal(cache.take(key, to), null, JSON.stringify(bad));
    assert.ok(!existsSync(note), 'its note goes');
  }
  /* no measurement (no loudness asked): a kept mix */
  cache.keep(key, made, { ceiling: -1, loud: null }, inputs(1));
  assert.deepEqual(cache.take(key, to), { ceiling: -1, loud: null });
});

test('an export whose sound did not change takes the mix kept by the one before; a sound changed is mixed again', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 180_000 }, async (t) => {
  const { render } = await import('./render.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'pc-mix-render-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'page.html'), '<!doctype html><body style="margin:0;background:#204080"><script>window.film = { duration: 2, width: 160, height: 90, frame() {} };</script>');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=2', '-af', 'volume=-20dB', '-ar', '48000', join(dir, 'assets', 'vo.wav')]);
  const film = (/** @type {string} */ color, volume = 1) => {
    writeFileSync(join(dir, 'page.html'), `<!doctype html><body style="margin:0;background:${color}"><script>window.film = { duration: 2, width: 160, height: 90, frame() {} };</script>`);
    writeFileSync(join(dir, 'film.html'), filmHtml({ stage: { w: 160, h: 90 }, tracks: [{ clips: [{ id: 'p', src: 'page.html' }] }, { clips: [{ id: 'vo', src: 'assets/vo.wav', volume }] }] }));
  };
  const exportOnce = async (/** @type {string} */ name) => {
    /** @type {(string | null)[]} */
    const phases = [];
    const done = await render([dir], { workers: 1, fps: 10, hardware: false, loudness: -16, onProgress() {}, onAudioPhase: (/** @type {string | null} */ p) => phases.push(p), out: join(dir, name) });
    const sound = execFileSync('ffmpeg', ['-v', 'error', '-i', done.out, '-map', '0:a', '-c', 'copy', '-f', 'md5', '-'], { encoding: 'utf8' });
    return { phases, lines: done.lines.filter((l) => /LUFS/.test(l)), sound };
  };
  film('#204080');
  const first = await exportOnce('one.mp4');
  assert.deepEqual(first.phases, ['audio', 'loudness', null], 'mixed and measured');
  assert.equal(first.lines.length, 1, 'the loudness said');
  /* only the picture changed: the mix and its measurement are the kept ones */
  film('#803020');
  const second = await exportOnce('two.mp4');
  assert.deepEqual(second.phases, ['audio', null], 'not mixed again');
  assert.deepEqual(second.lines, first.lines, 'the same loudness said');
  assert.equal(second.sound, first.sound, 'the same sound');
  /* the sound changed: mixed again */
  film('#803020', 0.5);
  const third = await exportOnce('three.mp4');
  assert.deepEqual(third.phases, ['audio', 'loudness', null]);
  assert.equal(readdirSync(mixDir(dir)).filter((n) => n.endsWith('.json')).length, 2);
});
