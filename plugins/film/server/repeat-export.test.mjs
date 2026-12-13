import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signature } from '../lib/render-resume.mjs';
import { recentExports, inputStamp } from './repeat-export.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'repeat-video-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'film');
  await mkdir(root);
  const src = join(root, 'mic.wav'), out = join(dir, 'first.mp4');
  await writeFile(src, 'one');
  await writeFile(out, 'before');
  const ask = { kind: 'video', codec: 'h264', cameraFinish: { track: 1, mode: 'clean' } };
  return { root, src, out, ask, key: await inputStamp(root, ask, 'cut') };
}

test('different names can reuse an export, different settings, cuts and audio cannot', async t => {
  const { root, src, ask, key } = await fixture(t);
  assert.ok(key);
  assert.equal(await inputStamp(root, {...ask,name:'copy',label:'another'},'cut'), key);
  assert.notEqual(await inputStamp(root, ask,'other'), key);
  for (const change of [{ audio:false },{range:[1,3]},{cameraFinish:{track:1,mode:'bright'}},{fps:60}]) {
    assert.notEqual(await inputStamp(root, {...ask,...change},'cut'),key);
  }
  await writeFile(src,'two');
  assert.notEqual(await inputStamp(root,ask,'cut'),key);
});

test('unknown dependencies, sidecars, covers and hidden project media bypass reuse',async t => {
  const { root, src, ask } = await fixture(t);
  for (const change of [{kind:'project'},{clip:'c'},{cover:'1'},{sidecar:'vtt'},{codec:'vp9'}]) {
    assert.equal(await inputStamp(root,{...ask,...change},'cut'),null);
  }
  assert.equal(await inputStamp(root,ask,'<audio src=".promptcut/demo">'),null);
  await symlink(src,join(root,'alias.wav'));
  assert.equal(await inputStamp(root,ask,'cut'),null);
});

test('only known, unchanged inputs and outputs are reused in this session',async t => {
  const { key, src, out } = await fixture(t);
  const cache=recentExports(), job={outputs:[out]};
  await cache.remember(key,job,[]);
  assert.equal(await cache.get(key),null);
  await cache.remember(key,job,[[src,signature(src)]]);
  assert.equal(await cache.get(key),job);
  assert.equal(await recentExports().get(key),null);
  await writeFile(out,'edited');
  assert.equal(await cache.get(key),null);
  await cache.remember(key,job,[[src,signature(src)]]);
  await rm(src);
  assert.equal(await cache.get(key),null);
});

test('metadata batches stay ordered and a change past the first batch invalidates reuse', async t => {
  const { root, ask } = await fixture(t);
  const assets = join(root, 'assets');
  await mkdir(assets);
  for (let n=0; n<73; n++) await writeFile(join(assets, String(n)), 'clip');
  const key = await inputStamp(root, ask, 'cut');
  assert.ok(key);
  assert.equal(await inputStamp(root, ask, 'cut'), key);
  await writeFile(join(assets, '72'), 'different');
  assert.notEqual(await inputStamp(root, ask, 'cut'), key);
});

test('face mask creation, replacement and removal affect reuse independently of other caches', async t => {
  const { root, ask, key } = await fixture(t);
  const cache = join(root, '.promptcut', 'cache');
  const folder = join(cache, 'matte');
  const mask = join(folder, 'cd'.repeat(12) + '.mp4');
  await mkdir(folder, { recursive: true });
  await writeFile(join(cache, 'preview'), 'volatile');
  assert.equal(await inputStamp(root, ask, 'cut'), key);
  await writeFile(mask, 'person');
  const first = await inputStamp(root, ask, 'cut');
  assert.ok(first);
  assert.notEqual(first, key);
  await writeFile(join(cache, 'preview'), 'another preview');
  assert.equal(await inputStamp(root, ask, 'cut'), first);
  await writeFile(mask, 'background');
  const revised = await inputStamp(root, ask, 'cut');
  assert.ok(revised);
  assert.notEqual(revised, first);
  await rm(mask);
  assert.equal(await inputStamp(root, ask, 'cut'), key);
  await rm(folder, { recursive: true });
  await symlink(root, folder, 'junction');
  assert.equal(await inputStamp(root, ask, 'cut'), null);
});

test('relinking media invalidates a finished export even if the old source still exists', async t => {
  const { root, ask, key } = await fixture(t);
  const state = join(root, '.promptcut');
  await mkdir(state);
  const manifest = join(state, 'media-links.json');
  await writeFile(manifest, '[{"name":"assets/music.wav","to":"first.wav"}]');
  const first = await inputStamp(root, ask, 'cut');
  assert.ok(first);
  assert.notEqual(first, key);
  await writeFile(manifest, '[{"name":"assets/music.wav","to":"second.wav"}]');
  assert.notEqual(await inputStamp(root, ask, 'cut'), first);
  await rm(manifest);
  assert.equal(await inputStamp(root, ask, 'cut'), key);
});
