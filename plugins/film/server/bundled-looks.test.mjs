import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { access, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { blendCube, chainOf, parseCube } from 'promptcut/color';
import { bundledLut } from 'promptcut/kernel/server/library';
import { filmHtml, readProjectFilm } from '../lib/film-core.mjs';
import { applyBundledLook } from './bundled-looks.mjs';

test('the baked display LUT interpolates identity and grade in the correct channel order', async () => {
  const source = await readFile(bundledLut('golden-room'), 'utf8');
  const [original] = parseCube(source);
  const [identity] = parseCube(blendCube(source, 0));
  const [blended] = parseCube(blendCube(source, 85));
  assert.equal(blendCube(source, 100), source);
  for (let i = 0; i < original.values.length; i++) {
    const sample = Math.floor(i / 3);
    const stride = original.size ** (2 - i % 3);
    const input = (Math.floor(sample / stride) % original.size) / (original.size - 1);
    assert.ok(Math.abs(identity.values[i] - input) < 1e-7, `identity at ${i}`);
    assert.ok(Math.abs(blended.values[i] - (input * 0.15 + original.values[i] * 0.85)) < 1e-7, `85% at ${i}`);
  }
});

const hasFfmpeg = (() => {
  try { ['ffmpeg', 'ffprobe'].forEach((tool) => execFileSync(tool, ['-version'], { stdio: 'ignore' })); return true; }
  catch { return false; }
})();

/** @param {string} path @param {string[]} [tags] */
function footage(path, tags = []) {
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=64x64:r=2:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', ...tags, path]);
}

test('look application preserves camera input, output, and shot adjustment and selects only video clips', { skip: !hasFfmpeg }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-look-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  footage(join(root, 'b.mp4'));
  const chain = ['looks/in-sony-slog3.ctf', 'looks/shot-a.ctf', 'looks/out-rec709.ctf'];
  await mkdir(join(root, 'looks'));
  const require = createRequire(import.meta.url);
  for (const name of ['in-sony-slog3.ctf', 'out-rec709.ctf']) {
    await copyFile(require.resolve(`promptcut/color/transforms/${name}`), join(root, 'looks', name));
  }
  await writeFile(join(root, 'looks/shot-a.ctf'), '<ProcessList version="2" id="test"/>');

  await writeFile(join(root, 'film.html'), filmHtml({
    stage: { w: 320, h: 180 },
    tracks: [
      { clips: [
        { id: 'a', src: 'a.mp4', time: [0, 2], style: `opacity: 0.5; --pc-lut: ${chain.map((path) => `url(${path})`).join(' ')}` },
        { id: 'b', src: 'b.mp4', time: [0, 2], at: 2 },
      ] },
      { clips: [{ id: 'audio', src: 'audio.m4a', time: [0, 2] }] },
    ],
  }));
  const clips = async () => (await readProjectFilm(root)).value.tracks.flatMap((track) => track.clips);
  await assert.rejects(applyBundledLook(root, { id: 'golden-room', clip: 'audio' }), /No video clip/);
  await assert.rejects(applyBundledLook(root, { id: 'golden-room', clip: 'a', allVideo: true }), /Choose/);
  const applied = await applyBundledLook(root, { id: 'golden-room', clip: 'a' });
  assert.equal(applied.strength, 85);
  assert.deepEqual(applied.clips, ['a']);
  assert.match(applied.path, /^looks\/luts\/bundled-golden-room-85-\w{16}\.cube$/);
  assert.equal(await readFile(join(root, applied.path), 'utf8'), blendCube(await readFile(bundledLut('golden-room'), 'utf8'), 85));
  let [a, b, audio] = await clips();
  assert.match(a.style, /^opacity: 0.5/);
  assert.deepEqual(chainOf(a.style), [...chain, applied.path]);
  assert.equal(b.style, undefined);
  assert.equal(audio.style, undefined);
  const all = await applyBundledLook(root, { id: 'luts/mono', allVideo: true, strength: 0 });
  assert.deepEqual(all.clips, ['a', 'b']);
  [a, b, audio] = await clips();
  assert.deepEqual(chainOf(a.style), [...chain, all.path]);
  assert.deepEqual(chainOf(b.style), [all.path]);
  assert.equal(audio.style, undefined);
});

test('all-video rejects HDR, camera log, and working-space chains before writing anything', { skip: !hasFfmpeg }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-look-reject-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  footage(join(root, 'sdr.mp4'));
  const filmPath = join(root, 'film.html');
  const cases = [
    { id: 'hlg', tag: 18 },
    { id: 'pq', tag: 16 },
    { id: 'log', tag: 9 },
    { id: 'input-only', style: '--pc-lut: url(looks/in-sony-slog3.ctf)' },
    { id: 'other-output', style: '--pc-lut: url(looks/in-pq.ctf) url(looks/out-pq.ctf)' },
  ];
  for (const { id, tag, style } of cases) {
    if (tag) footage(join(root, `${id}.mp4`), ['-bsf:v', `h264_metadata=transfer_characteristics=${tag}:colour_primaries=1:matrix_coefficients=1`]);
    const text = filmHtml({ stage: { w: 64, h: 64 }, tracks: [{ clips: [
      { id: 'sdr', src: 'sdr.mp4', time: [0, 2] },
      { id, src: tag ? `${id}.mp4` : 'sdr.mp4', time: [0, 2], at: 2, style },
    ] }] });
    await writeFile(filmPath, text);
    await assert.rejects(applyBundledLook(root, { id: 'golden-room', allVideo: true }), new RegExp(`${id}.*input-to-Rec.709`));
    assert.equal(await readFile(filmPath, 'utf8'), text);
    await assert.rejects(access(join(root, 'looks')));
  }
});
