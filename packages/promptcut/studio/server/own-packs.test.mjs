import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.PROMPTCUT_SAVED = await mkdtemp(join(tmpdir(), 'own-packs-'));
const { LEGACY_PACKS } = await import('../../src/brand-compat.mjs');
const { editOwnPack, ownPacks, PACKS } = await import('./own-packs.mjs');

test('a pack of one\'s own: made as the Community\'s are, named again, its files and parts read', async () => {
  const made = await editOwnPack({ op: 'create', name: '城市 空镜', kind: 'media' });
  assert.equal(made.path, `saved/${PACKS}/城市 空镜`);
  /* the same name again: a folder of its own */
  assert.equal((await editOwnPack({ op: 'create', name: '城市 空镜', kind: 'sound' })).id, '城市 空镜 2');
  await editOwnPack({ op: 'rename', id: made.id, name: '城市夜景' });
  const dir = join(process.env.PROMPTCUT_SAVED, PACKS, made.id);
  const meta = JSON.parse(await readFile(join(dir, '.pack.json'), 'utf8'));
  assert.deepEqual(Object.keys(meta.name).sort(), ['en', 'es', 'ja', 'ko', 'zh-CN']);
  assert.equal(meta.license, 'CC0-1.0');
  assert.equal(meta.version, 2);
  await mkdir(join(dir, '夜'), { recursive: true });
  await writeFile(join(dir, '夜', 'a.mp4'), 'x');
  await writeFile(join(dir, 'b.png'), 'x');
  await writeFile(join(dir, 'notes.txt'), 'not a thing of the pack');
  const pack = (await ownPacks()).packs.find((p) => p.id === made.id);
  assert.equal(pack?.name['zh-CN'], '城市夜景');
  assert.equal(pack?.count, 2);
  assert.deepEqual(pack?.parts, ['夜']);
  assert.equal(pack?.cover, `saved/${PACKS}/${made.id}/b.png`);
  /* every kind but the voices; only its own folders */
  assert.ok((await editOwnPack({ op: 'create', name: '我的转场', kind: 'transition' })).id);
  await assert.rejects(editOwnPack({ op: 'create', name: 'x', kind: 'voice' }));
  await assert.rejects(editOwnPack({ op: 'rename', id: '../x', name: 'y' }));
});

test('migration merges pack roots without overwriting, preserves sidecars, and follows credit paths', async () => {
  const root = process.env.PROMPTCUT_SAVED;
  const legacy = join(root, LEGACY_PACKS, 'Footage');
  await mkdir(legacy, { recursive: true });
  await writeFile(join(legacy, '.pack.json'), JSON.stringify({ name: { en: 'Archive' }, kind: 'media' }));
  await writeFile(join(legacy, 'take.mp4'), 'original');
  await writeFile(join(legacy, 'take.mp4.source.json'), '{"provider":"commons"}');
  await writeFile(join(root, 'CREDITS.md'), `[Take](${encodeURI(LEGACY_PACKS)}/Footage/take.mp4)\n`);
  await mkdir(join(root, PACKS, 'Footage'), { recursive: true });
  await writeFile(join(root, PACKS, 'Footage', '.pack.json'), JSON.stringify({ name: { en: 'Current' }, kind: 'media' }));
  await writeFile(join(root, PACKS, 'Footage', 'take.mp4'), 'current');

  const [{ packs }] = await Promise.all([ownPacks(), ownPacks()]);
  assert.equal(packs.find((pack) => pack.id === 'Footage')?.name.en, 'Current');
  assert.equal(packs.find((pack) => pack.id === 'Footage 2')?.name.en, 'Archive');
  assert.equal(packs.find((pack) => pack.id === 'Footage 2')?.path, 'saved/Promptcut Packs/Footage 2');
  assert.equal(await readFile(join(root, PACKS, 'Footage', 'take.mp4'), 'utf8'), 'current');
  assert.equal(await readFile(join(root, PACKS, 'Footage 2', 'take.mp4'), 'utf8'), 'original');
  assert.equal(await readFile(join(root, PACKS, 'Footage 2', 'take.mp4.source.json'), 'utf8'), '{"provider":"commons"}');
  assert.equal(await readFile(join(root, 'CREDITS.md'), 'utf8'), '[Take](Promptcut%20Packs/Footage%202/take.mp4)\n');
  await assert.rejects(stat(legacy), { code: 'ENOENT' });
  assert.deepEqual((await ownPacks()).packs, packs);
});
