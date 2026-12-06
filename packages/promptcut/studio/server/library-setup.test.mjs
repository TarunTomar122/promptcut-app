import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { installed, packName } from './library-setup.mjs';

test('a pack is there when every one of its files is, and is named as the person reads it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'saved-'));
  try {
    const pack = { asset: 'music-cinematic.tar', kind: 'music', bytes: 1, sha256: '', files: [{ path: 'Promptcut Packs/Cinematic/a.m4a', bytes: 1 }, { path: 'Promptcut Packs/Cinematic/b.m4a', bytes: 1 }] };
    assert.equal(packName(pack), 'Cinematic');
    assert.equal(packName({ ...pack, kind: 'footage' }), 'Archive footage');
    assert.equal(installed(pack, root), false);
    await mkdir(join(root, 'Promptcut Packs/Cinematic'), { recursive: true });
    await writeFile(join(root, 'Promptcut Packs/Cinematic/a.m4a'), 'x');
    assert.equal(installed(pack, root), false);
    await writeFile(join(root, 'Promptcut Packs/Cinematic/b.m4a'), 'x');
    assert.equal(installed(pack, root), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
