// @ts-check
/**
 * A film value's own copy, fast: film values are plain JSON-shaped data (parsed from film.html or sent as JSON), so a
 * walk of plain objects and arrays copies them several times faster than structuredClone. Anything else in the tree
 * (a Date, a Map, a typed array, an own "__proto__" key, a class instance) copies the whole value with
 * structuredClone instead, as before. Both the editor and Studio use this copy for applying edits.
 */
const OTHER = Symbol('other');
const MAX_DEPTH = 512;

/** @param {unknown} v @param {number} depth @param {Map<object, object>} seen @returns {unknown} */
function copy(v, depth, seen) {
  if (typeof v !== 'object' || v === null) return v;
  const earlier = seen.get(v);
  if (earlier) return earlier;
  if (depth > MAX_DEPTH) throw OTHER;
  if (Array.isArray(v)) {
    if (Object.getPrototypeOf(v) !== Array.prototype) throw OTHER;
    const out = v.slice();
    seen.set(v, out);
    for (let i = 0; i < out.length; i++) {
      const x = out[i];
      if (typeof x === 'object' && x !== null) out[i] = copy(x, depth + 1, seen);
    }
    return out;
  }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) throw OTHER;
  /** @type {Record<string, unknown>} */
  const out = {};
  seen.set(v, out);
  const keys = Object.keys(v);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === '__proto__') throw OTHER;
    const x = /** @type {Record<string, unknown>} */ (v)[k];
    out[k] = typeof x === 'object' && x !== null ? copy(x, depth + 1, seen) : x;
  }
  return out;
}

/** @template T @param {T} value @returns {T} */
export function copyValue(value) {
  try { return /** @type {T} */ (copy(value, 0, new Map())); }
  catch (e) { if (e === OTHER) return structuredClone(value); throw e; }
}
