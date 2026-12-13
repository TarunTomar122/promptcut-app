// A short-lived worker for one distinct transform. The caller controls the
// cache key, concurrent work limit and atomic rename into the cache.
import { workerData } from 'node:worker_threads';
import { writeFileSync } from 'node:fs';
import { parseColorTransform } from './color/ctf.mjs';
import { bake, compile, cubeText } from './color/ops.mjs';

/**
 * @type {{ inputs: {path: string, text: string}[], size: number, part: string,
 *          reuse?: Float64Array, save?: Float64Array }}
 */
const { inputs, size, part, reuse, save } = workerData;
const steps = inputs.map(input => parseColorTransform(input.text, input.path));
if (!reuse && !save) {
  writeFileSync(part, cubeText(bake(steps.flat(), { size })));
} else {
  // The exact same grid as bake(), red fastest. Preserve Float64 precision
  // between transforms. No intermediate LUT rounding or interpolation.
  const first = compile(steps[0]);
  const rest = compile(steps.slice(1).flat());
  const lut = new Float32Array(size ** 3 * 3);
  const v = new Float64Array(3);
  let k = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    if (save) {
      first(r / (size - 1), g / (size - 1), b / (size - 1), v);
      save.set(v, k);
      rest(v[0], v[1], v[2], v);
    } else if (reuse) {
      rest(reuse[k], reuse[k + 1], reuse[k + 2], v);
    }
    lut[k++] = v[0];
    lut[k++] = v[1];
    lut[k++] = v[2];
  }
  writeFileSync(part, cubeText({ size, lut, shaper: null }));
}
