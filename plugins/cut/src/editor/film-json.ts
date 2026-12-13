/** Film values are JSON data. Compare in serialization order without allocating two whole film strings.
 * Uncommon values such as custom serializers fall back to the original comparison. */
export { copyFilm } from '@promptcut/film/page';
const MAX_DEPTH = 512;

/** left out of an object by JSON.stringify (and null in an array) */
const dropped = (v: unknown) => v === undefined || typeof v === 'function' || typeof v === 'symbol';

/* -1: not plain JSON data (a toJSON, a bigint, too deep): decided by JSON.stringify itself */
function same(a: unknown, b: unknown, depth: number): boolean | -1 {
  /* the same value (one object, shared) is written the same both times */
  if (a === b) return typeof a !== 'bigint' || -1;
  if (typeof a === 'bigint' || typeof b === 'bigint') return -1;
  if (depth > MAX_DEPTH) return -1;
  if (typeof a === 'object' && a !== null) {
    if (typeof b === 'object' && b !== null) return sameObject(a, b, depth);
    return isPlain(a) ? false : -1;
  }
  if (typeof b === 'object' && b !== null) return isPlain(b) ? false : -1;
  // Non-finite numbers are written as null.
  if (typeof a === 'number' && !Number.isFinite(a)) a = null;
  if (typeof b === 'number' && !Number.isFinite(b)) b = null;
  return a === b || (dropped(a) && dropped(b));
}

const isPlain = (v: object) => {
  if ('toJSON' in v && typeof (v as { toJSON?: unknown }).toJSON === 'function') return false;
  if (Array.isArray(v)) return true;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
};

function sameObject(a: object, b: object, depth: number): boolean | -1 {
  if (!isPlain(a) || !isPlain(b)) return -1;
  const aa = Array.isArray(a), ab = Array.isArray(b);
  if (aa !== ab) return false;
  if (aa) {
    const x = a as unknown[], y = b as unknown[];
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) {
      /* in an array undefined, a function and a symbol are all written null */
      const u = dropped(x[i]) ? null : x[i], v = dropped(y[i]) ? null : y[i];
      const r = same(u, v, depth + 1);
      if (r !== true) return r;
    }
    return true;
  }
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  const kx = Object.keys(x), ky = Object.keys(y);
  /* the common case: the same keys in the same order, none left out */
  if (kx.length === ky.length) {
    let i = 0;
    for (; i < kx.length; i++) {
      const k = kx[i]!;
      if (k !== ky[i]) break;
      const u = x[k], v = y[k];
      if (dropped(u) || dropped(v)) break;
      if (u === v && typeof u !== 'bigint') continue;
      const r = same(u, v, depth + 1);
      if (r !== true) return r;
    }
    if (i === kx.length) return true;
  }
  let j = 0;
  for (let i = 0; i < kx.length; i++) {
    const k = kx[i]!;
    if (dropped(x[k])) continue;
    while (j < ky.length && dropped(y[ky[j]!])) j++;
    if (j >= ky.length || ky[j] !== k) return false;
    const r = same(x[k], y[k], depth + 1);
    if (r !== true) return r;
    j++;
  }
  while (j < ky.length && dropped(y[ky[j]!])) j++;
  return j === ky.length;
}

/** JSON.stringify(a) === JSON.stringify(b), without the strings. */
export function sameJson(a: unknown, b: unknown): boolean {
  const r = same(a, b, 0);
  return r === -1 ? JSON.stringify(a) === JSON.stringify(b) : r;
}
