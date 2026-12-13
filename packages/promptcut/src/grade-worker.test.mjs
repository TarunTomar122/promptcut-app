import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

test('sharing the input transform preserves every cube value across different shot adjustments', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-shot-colors-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const part = join(dir, 'test.cube');
  const size = 17;
  const grid = new Float64Array(new SharedArrayBuffer(size ** 3 * 3 * 8));
  const transform = (/** @type {string} */ path) =>
    ({ path, text: readFileSync(new URL('./color/transforms/' + path, import.meta.url), 'utf8') });
  const run = async (/** @type {number} */ factor, options = {}) => {
    const shot = { path: 'exposure.ctf', text: `<ProcessList version="2.5" id="test">
      <Exponent inBitDepth="32f" outBitDepth="32f" style="basicFwd"><ExponentParams exponent="${factor}" /></Exponent>
    </ProcessList>` };
    const inputs = [transform('in-rec709.ctf'), shot, transform('out-rec709.ctf')];
    await new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./grade-worker.mjs', import.meta.url), { workerData: { inputs, size, part, ...options } });
      worker.once('error', reject);
      worker.once('exit', code => code ? reject(new Error('Worker failed')) : resolve(undefined));
    });
    return readFileSync(part);
  };
  const before = await run(1.1);
  assert.deepEqual(await run(1.1, { save: grid }), before);
  const saved = grid.slice();
  const after = await run(0.9);
  assert.notDeepEqual(after, before);
  assert.deepEqual(await run(0.9, { reuse: grid }), after);
  assert.deepEqual(grid, saved);
});
