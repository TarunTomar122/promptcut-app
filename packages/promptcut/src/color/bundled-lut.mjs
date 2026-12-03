// @ts-check
import { IMPORTED_LUTS } from './chain.mjs';
import { parseCube } from './ctf.mjs';

/**
 * Blend a bundled display LUT with identity in Rec.709 RGB. These LUTs all use a unit-domain 3D grid.
 * @param {string} text @param {number} strength percent
 */
export function blendCube(text, strength) {
  if (!Number.isFinite(strength) || strength < 0 || strength > 100) throw new Error('Strength must be between 0 and 100.');
  const ops = parseCube(text);
  const [lut] = ops;
  if (ops.length !== 1 || lut.type !== 'lut3d' || !lut.values.every(Number.isFinite)) {
    throw new Error('A bundled look needs a finite, unit-domain 3D LUT.');
  }
  if (strength === 100) return text;
  const { size, values } = lut;
  const amount = strength / 100;
  const rows = [`LUT_3D_SIZE ${size}`];
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        // CUBE rows vary red fastest. The parser's internal grid varies blue fastest.
        const start = 3 * (b + size * (g + size * r));
        const rgb = [r, g, b].map((step, channel) => {
          const input = step / (size - 1);
          return (input + amount * (values[start + channel] - input)).toFixed(8);
        });
        rows.push(rgb.join(' '));
      }
    }
  }
  return rows.join('\n') + '\n';
}

/** Give each version its own filename so changing strength cannot change other clips or history. */
export async function prepareBundledLut(/** @type {string} */ text, /** @type {string} */ slug, /** @type {number} */ strength) {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('Invalid bundled look id.');
  const blended = blendCube(text, strength);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(blended)), 0, 8);
  const suffix = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return { path: `${IMPORTED_LUTS}/bundled-${slug}-${strength}-${suffix}.cube`, text: blended };
}
