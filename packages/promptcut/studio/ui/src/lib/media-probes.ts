import type { Listing } from '../api.ts';
import { clipKind } from '../../../../src/media-kind.mjs';

/** Probe media the film uses even outside the media pane's assets/ tree. */
export function mediaProbeTargets(listing: Listing | null, sources: readonly string[], changed: number) {
  const wanted = new Map<string, { path: string; page: boolean; version: number }>();
  for (const f of [...(listing?.files ?? []), ...(listing?.pages ?? []).map((p) => ({ ...p, kind: 'page' }))]) {
    if (['video', 'image', 'audio', 'page'].includes(f.kind)) wanted.set(f.path, { path: f.path, page: f.kind === 'page', version: f.mtime });
  }
  for (const src of sources) {
    const path = src.split(/[?#]/)[0]!;
    if (!path || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(path) || wanted.has(path)) continue;
    const kind = clipKind(path);
    if (kind) wanted.set(path, { path, page: kind === 'page', version: changed });
  }
  return [...wanted.values()];
}

/** A file-event echo of an import may now carry cached probes. The editor is already reading
 * those for each version. Keep the listing stable so the proxy scan and previews don't restart. */
export function sameMediaListing(a: Listing, b: Listing): boolean {
  const { files: before, ...left } = a;
  const { files: after, ...right } = b;
  return before.length === after.length && before.every((f, i) => {
    const next = after[i]!;
    return f.path === next.path && f.mtime === next.mtime && f.size === next.size && f.kind === next.kind && f.added === next.added;
  }) && JSON.stringify(left) === JSON.stringify(right);
}
