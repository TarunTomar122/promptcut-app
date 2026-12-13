/**
 * Visit an increasing sequence of frame times. Rebuild the visible stack
 * only at clip/cue edges, keeping document order for ties even if clips
 * start out of order. Callers must not mutate the returned array.
 * @template {{at: number, end: number}} T
 * @param {T[]} items @param {number} first @param {number} last
 * @param {(a:T,b:T)=>number} [order]
 */
export function frameStack(items, first, last, order) {
  const starts = items.filter(l => l.end > first && l.at <= last);
  const position = new Map(starts.map((l, i) => [l, i]));
  starts.sort((a, b) => a.at - b.at);
  /** @type {T[]} */
  let on = [];
  let i = 0, edge = -Infinity;
  return (/** @type {number} */ t) => {
    if (t < edge) return on;
    on = on.filter(l => l.end > t);
    while (i < starts.length && starts[i].at <= t) {
      const item = starts[i++];
      if (item.end > t) on.push(item);
    }
    on.sort((a, b) => order?.(a, b) || (position.get(a) ?? 0) - (position.get(b) ?? 0));
    edge = starts[i]?.at ?? Infinity;
    for (const l of on) edge = Math.min(edge, l.end);
    return on;
  };
}
