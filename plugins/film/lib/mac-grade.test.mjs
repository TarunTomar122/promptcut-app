// @ts-check
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { bake, parseColorTransform } from 'promptcut/color';
import { MAC_GRADE_SIZE, macGrades, UnsupportedGrade } from './mac-grade.mjs';

const transform = (/** @type {string} */ name) => fileURLToPath(import.meta.resolve(`promptcut/color/transforms/${name}`));
const root = mkdtempSync(join(tmpdir(), 'mac-grade-'));
after(() => rmSync(root, { recursive: true, force: true }));
const INPUT = transform('in-rec709.ctf'), OUTPUT = transform('out-rec709.ctf');
const shot = (/** @type {string} */ id, /** @type {number} */ saturation) => {
  const file = join(root, `shot-${id}.ctf`);
  writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>
<ProcessList version="2.5" id="shot-${id}">
    <GradingPrimary name="adjust" inBitDepth="32f" outBitDepth="32f" style="log">
        <Brightness rgb="0.41107 0 -0.41107" master="5.60548" />
        <Contrast rgb="1 1 1" master="1.14235" />
        <Saturation master="${saturation}" />
    </GradingPrimary>
    <GradingHueCurve name="adjust-vibrance" inBitDepth="32f" outBitDepth="32f" style="log">
        <SatSat><ControlPoints>0 0 0.1 0.1036 0.3 0.3054 0.6 0.6024 1 1</ControlPoints></SatSat>
    </GradingHueCurve>
</ProcessList>
`);
  return file;
};
/** What a graded copy's LUT is baked as (seekable.mjs bakedGrade), before its `.cube` rounds it. @param {string[]} chain */
const reference = (chain) => bake(chain.flatMap((file) => parseColorTransform(readFileSync(file, 'utf8'), file)), { size: MAC_GRADE_SIZE }).lut;
/** @param {{ file: string, size: number } | null} made @param {string[]} chain */
function same(made, chain) {
  assert.ok(made);
  assert.equal(made.size, MAC_GRADE_SIZE);
  const body = readFileSync(made.file);
  assert.equal(body.length, made.size ** 3 * 16);
  const got = new Float32Array(body.buffer, body.byteOffset, body.length / 4), want = reference(chain);
  for (let i = 0, j = 0; i < want.length; i += 3, j += 4) {
    if (got[j] !== want[i] || got[j + 1] !== want[i + 1] || got[j + 2] !== want[i + 2] || got[j + 3] !== 1) assert.fail(`texel ${i / 3} of ${made.file}: ${got.subarray(j, j + 4)} is not ${want.subarray(i, i + 3)},1`);
  }
}

test('a list is the bake a graded copy uses, texel for texel, red fastest with alpha 1', async () => {
  const dir = mkdtempSync(join(root, 'one-'));
  const chain = [INPUT, shot('a', 1.08), OUTPUT];
  const [made] = await macGrades({ root, chains: [chain], dir });
  same(made, chain);
});

test('lists in order: the same operations share a file, a shared input is the same grid, nothing is null', async () => {
  const dir = mkdtempSync(join(root, 'many-'));
  const a = shot('b1', 1.2), twin = shot('b2', 1.2), c = shot('b3', 0.7);
  const chains = [[INPUT, a, OUTPUT], [], [INPUT, c, OUTPUT], [INPUT, twin, OUTPUT], [c]];
  const made = await macGrades({ root, chains, dir });
  assert.equal(made.length, 5);
  assert.equal(made[1], null);
  assert.equal(made[0]?.file, made[3]?.file);
  assert.notEqual(made[0]?.file, made[2]?.file);
  same(made[0], chains[0]);
  same(made[2], chains[2]);
  same(made[4], chains[4]);
  assert.deepEqual(readdirSync(dir).filter((name) => !name.endsWith('.rgba32f')), []);
  /* made already: found, not written again */
  const before = statSync(/** @type {{ file: string }} */ (made[0]).file).mtimeMs;
  assert.deepEqual(await macGrades({ root, chains, dir }), made);
  assert.equal(statSync(/** @type {{ file: string }} */ (made[0]).file).mtimeMs, before);
});

test('a list that is not a baked transform is refused', async () => {
  const dir = mkdtempSync(join(root, 'no-'));
  const cube = join(root, 'plain.cube'), bad = join(root, 'bad.ctf');
  writeFileSync(cube, 'LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n');
  writeFileSync(bad, '<ProcessList version="2.0" id="x"><NoSuchOp inBitDepth="32f" outBitDepth="32f" /></ProcessList>');
  for (const chain of [[cube], [bad], [join(root, 'gone.ctf')]]) {
    await assert.rejects(macGrades({ root, chains: [chain], dir }), (error) => error instanceof UnsupportedGrade && error.code === 'unsupported');
  }
  assert.deepEqual(readdirSync(dir), []);
});

test('cancelled: the reason thrown, nothing left behind', async () => {
  const dir = mkdtempSync(join(root, 'stop-'));
  const chains = [0.5, 0.6, 0.9].map((s, i) => [INPUT, shot(`c${i}`, s), OUTPUT]);
  await assert.rejects(macGrades({ root, chains, dir, signal: AbortSignal.abort() }), { name: 'AbortError' });
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 150);
  await assert.rejects(macGrades({ root, chains, dir, signal: stop.signal }), { name: 'AbortError' });
  assert.deepEqual(readdirSync(dir).filter((name) => name.includes('.part-')), []);
});
