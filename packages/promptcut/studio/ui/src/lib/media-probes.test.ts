import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mediaProbeTargets, sameMediaListing } from './media-probes.ts';

test('timeline media outside assets gets probed without duplicating listed media or media fragments', () => {
  const listing = { files: [{ path: 'assets/a.mp4', kind: 'video' as const, mtime: 42, size: 1 }], pages: [], folders: [] };
  assert.deepEqual(mediaProbeTargets(listing, ['assets/a.mp4', 'opening/assets/ai-cut-v1.mp4', 'opening/assets/ai-cut-v1.mp4#t=1,3', 'footage.wav', 'part/reel.html', 'https://example.test/a.mp4'], 7), [
    { path: 'assets/a.mp4', page: false, version: 42 },
    { path: 'opening/assets/ai-cut-v1.mp4', page: false, version: 7 },
    { path: 'footage.wav', page: false, version: 7 },
    { path: 'part/reel.html', page: true, version: 7 },
  ]);
  assert.deepEqual(mediaProbeTargets(null, ['take.mov'], 9), [{ path: 'take.mov', page: false, version: 9 }]);
});

test('a cached probe alone does not refresh the media panel, but file, link and sound changes do', () => {
  const f = { path: 'assets/a.mp4', kind: 'video' as const, mtime: 42, size: 1 };
  const listing = { files: [f], pages: [], folders: [], made: [] };
  const cached = { ...listing, files: [{ ...f, probe: { duration: 2 } }] };
  assert.ok(sameMediaListing(listing, cached));
  for (const change of [{ mtime: 43 }, { size: 2 }, { kind: 'audio' as const }, { path: 'assets/b.mp4' }, { added: 100 }]) {
    assert.ok(!sameMediaListing(listing, { ...listing, files: [{ ...f, ...change }] }));
  }
  const made = { ...listing, made: [f.path] };
  assert.ok(!sameMediaListing(listing, made));
  assert.ok(!sameMediaListing(listing, { ...listing, links: { 'assets/a.mp4': { to: 'other', missing: true } } }));
});
