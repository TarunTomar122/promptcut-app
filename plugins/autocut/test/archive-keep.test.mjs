import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ARCHIVE_FOOTAGE, footagePlace, keepFootage } from '../launch/archive.mjs';

test('an archive shot is kept in Saved under its film: its title made safe for a folder, its year once', () => {
  const shot = 'Design_for_Dreaming-1200-450.mp4';
  assert.deepEqual(footagePlace({ identifier: 'Design_for_Dreaming', title: 'Design for Dreaming', year: 1956 }, shot),
    [ARCHIVE_FOOTAGE, 'Design for Dreaming (1956)', shot]);
  assert.deepEqual(footagePlace({ identifier: 'x', title: 'Sky: Above / Below?', year: null }, shot), [ARCHIVE_FOOTAGE, 'Sky Above Below', shot]);
  assert.deepEqual(footagePlace({ identifier: 'x', title: 'Motor City 1950', year: 1950 }, shot)[1], 'Motor City 1950');
  assert.deepEqual(footagePlace({ identifier: 'a b/c', title: '  ' }, shot)[1], 'a_b_c');
  assert.equal(footagePlace({ identifier: 'x', title: '..hidden' }, shot)[1], 'hidden');
});

test('keepFootage copies the shot and its credits into the library once, leaving nothing half-written', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'archive-keep-'));
  try {
    const library = join(dir, 'Saved');
    const shot = join(dir, 'shot.mp4');
    await writeFile(shot, Buffer.alloc(4096, 7));
    const place = footagePlace({ identifier: 'film', title: 'A Film', year: 1960 }, 'film-0-300.mp4');
    const kept = await keepFootage(shot, '{"title":"A Film (1960)"}\n', place, { library: async () => library });
    assert.equal(kept, join(library, ARCHIVE_FOOTAGE, 'A Film (1960)', 'film-0-300.mp4'));
    assert.deepEqual(await readFile(kept), await readFile(shot));
    assert.equal(await readFile(`${kept}.source.json`, 'utf8'), '{"title":"A Film (1960)"}\n');
    /* again: the same file stays, no part file is left */
    await keepFootage(shot, '{"title":"A Film (1960)"}\n', place, { library: async () => library });
    assert.deepEqual((await readdir(join(library, ARCHIVE_FOOTAGE, 'A Film (1960)'))).sort(), ['film-0-300.mp4', 'film-0-300.mp4.source.json']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
