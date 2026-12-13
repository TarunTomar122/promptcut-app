// @ts-check
/** @typedef {{file:string, start:number, end:number}} Piece */
/**
 * Timeline ms per file from review-style lines ({ file, start, end, cutaway?: { file, start, end } } in whole ms),
 * in first-appearance order.
 * @param {readonly (Piece & {cutaway?:Piece})[]} lines
 */
export function usedMs(lines) {
  const used = new Map();
  /** @param {string} file @param {number} ms */
  const add = (file, ms) => used.set(file, (used.get(file) ?? 0) + Math.max(0, ms));
  for (const line of lines) {
    add(line.file, line.end - line.start);
    if (line.cutaway) add(line.cutaway.file, line.cutaway.end - line.cutaway.start);
  }
  return used;
}

/**
 * @param {readonly (Piece & {cutaway?:Piece})[]} lines
 * @param {readonly {file:string,reason?:string}[]} inventory
 * @returns {{file:string,usedMs:number,reason?:string}[]}
 */
export function coverageOf(lines, inventory) {
  const used = usedMs(lines);
  const listed = new Set(inventory.map((r) => r.file));
  return [
    ...inventory.map(({ file, reason }) => {
      const ms = used.get(file) ?? 0;
      return { file, usedMs: ms, ...(ms === 0 && reason ? { reason } : {}) };
    }),
    ...[...used].filter(([file]) => !listed.has(file)).map(([file, ms]) => ({ file, usedMs: ms })),
  ];
}

