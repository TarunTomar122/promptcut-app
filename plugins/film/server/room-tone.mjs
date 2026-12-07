// @ts-check
/**
 * Room tone: the take's own quietest half-second (the room with nobody talking), found here, so it can be looped under
 * the dialogue and a cut never drops to digital silence.
 */

const STEP = 0.05;
/** Room tone is quiet: no stretch louder than this (dBFS) is room, whatever the take is like. */
export const ROOM_CEILING = -45;

/**
 * Where the quietest stretch of `length` seconds starts that still has the room in it: never one with digital
 * silence in it (a gap a cut or an edit left), never one louder than the quietest tenth of the take by 10 dB (talking),
 * never one louder than ROOM_CEILING (a take that never stops talking or playing). Null when the take has no such stretch.
 * @param {Float32Array} pcm mono @param {number} rate @param {number} [length]
 * @returns {{ at: number, level: number } | null}
 */
export function quietestStretch(pcm, rate, length = 0.5) {
  const size = Math.round(rate * STEP);
  const levels = [];
  for (let i = 0; i + size <= pcm.length; i += size) {
    let sum = 0;
    for (let j = i; j < i + size; j++) sum += pcm[j] * pcm[j];
    levels.push(sum / size);
  }
  const count = Math.round(length / STEP);
  if (levels.length < count) return null;
  const db = (/** @type {number} */ p) => 10 * Math.log10(p + 1e-20);
  const audible = levels.filter((p) => db(p) > -88).map(db).sort((a, b) => a - b);
  if (!audible.length) return null;
  const ceiling = Math.min(audible[Math.floor(audible.length * 0.1)] + 10, ROOM_CEILING);
  let best = null;
  for (let k = 0; k + count <= levels.length; k++) {
    const part = levels.slice(k, k + count);
    if (part.some((p) => db(p) <= -88 || db(p) > ceiling)) continue;
    const level = db(part.reduce((s, p) => s + p, 0) / count);
    if (!best || level < best.level) best = { at: Math.round(k * STEP * 1000) / 1000, level: Math.round(level * 10) / 10 };
  }
  return best;
}
