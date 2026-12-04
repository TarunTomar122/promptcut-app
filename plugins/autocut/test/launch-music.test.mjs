import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launchMusicClips, libraryTracks, pickLaunchTrack } from '../launch/music.mjs';

test('a launch film takes a track made for it from the library, the same one for the same film', async () => {
  const packs = await mkdtemp(join(tmpdir(), 'packs-'));
  try {
    for (const [pack, name, tags] of [['Lofi', 'a.mp3', ['lofi']], ['Cinematic', 'b.m4a', ['ambient', 'launch']], ['Cinematic', 'c.m4a', ['epic', 'launch']], ['Ambient', 'd.mp3', ['ambient']]]) {
      await mkdir(join(packs, pack), { recursive: true });
      await writeFile(join(packs, pack, name), 'x');
      await writeFile(join(packs, pack, `${name}.source.json`), JSON.stringify({ title: name, tags, attribution: `credit ${name}` }));
    }
    const tracks = await libraryTracks(packs);
    assert.equal(tracks.length, 4);
    const one = pickLaunchTrack(tracks, 'Promptcut');
    assert.ok(['b.m4a', 'c.m4a'].includes(one.title));
    assert.equal(pickLaunchTrack(tracks, 'Promptcut').file, one.file);
    /* none made for it: an ambient one */
    assert.equal(pickLaunchTrack(tracks.filter((t) => !t.tags.includes('launch')), 'x').title, 'd.mp3');
    assert.equal(pickLaunchTrack([], 'x'), null);
  } finally {
    await rm(packs, { recursive: true, force: true });
  }
});

test('the music fills the film, faded in and out, and repeats when the film is longer', () => {
  const one = launchMusicClips('assets/music/b.m4a', 120, 40);
  assert.equal(one.length, 1);
  assert.deepEqual(one[0].time, [0, 40]);
  assert.deepEqual(one[0].overrides, [{ fade: [1.5, 2.5] }]);
  assert.equal(one[0].attrs['data-sound-role'], 'music');
  const two = launchMusicClips('assets/music/b.m4a', 30, 50);
  assert.deepEqual(two.map((c) => c.at), [0, 30]);
  assert.deepEqual(two[1].time, [0, 20]);
  assert.deepEqual(two[0].overrides[0].fade, [1.5, 0]);
  assert.deepEqual(launchMusicClips('x', 0, 10), []);
});
