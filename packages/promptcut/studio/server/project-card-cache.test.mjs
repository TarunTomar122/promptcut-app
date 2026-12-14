import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { coverAt } from './cover.mjs';
import { readProjectFacts, writeProjectFacts } from './project-facts.mjs';
import { createProject } from './projects.mjs';
import { knownMedia, mediaPlaces, mediaSummary } from './media-index.mjs';

const HOUR_AGO = (Date.now() - 3600_000) / 1000;
/** Make `path` look untouched for an hour, so its read is remembered (not inside the racy window). */
const age = (/** @type {string} */ path, at = HOUR_AGO) => utimesSync(path, at, at);

function project(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pc-card-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.promptcut', 'cache'), { recursive: true });
  writeFileSync(join(root, 'film.html'), '<html></html>');
  return root;
}

test('coverAt sees a cover added, replaced in place and removed while its folder was remembered', t => {
  const root = project(t);
  const dir = join(root, '.promptcut');
  age(dir);
  assert.equal(coverAt(root), null);
  assert.equal(coverAt(root), null);
  writeFileSync(join(dir, 'cover.png'), 'a');
  age(join(dir, 'cover.png'), 1000);
  assert.equal(coverAt(root), 1000 * 1000);
  age(dir);
  assert.equal(coverAt(root), 1000 * 1000);
  /* the same file written again in place: the folder is unchanged, the cover's own time is read */
  writeFileSync(join(dir, 'cover.png'), 'b');
  age(join(dir, 'cover.png'), 2000);
  assert.equal(coverAt(root), 2000 * 1000);
  /* removed, and the folder's time put back as it was: its change time still tells */
  unlinkSync(join(dir, 'cover.png'));
  age(dir);
  assert.equal(coverAt(root), null);
  /* a jpg beside a png: the jpg comes first, as before */
  writeFileSync(join(dir, 'cover.png'), 'p');
  writeFileSync(join(dir, 'cover.jpg'), 'j');
  age(join(dir, 'cover.jpg'), 3000);
  age(dir);
  assert.equal(coverAt(root), 3000 * 1000);
  assert.equal(coverAt(root), 3000 * 1000);
});

test('coverAt of a project with no Studio folder is none', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pc-card-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(coverAt(root), null);
});

test('readProjectFacts reads a rewritten facts file and drops facts once the film changed', async t => {
  const root = project(t);
  const film = join(root, 'film.html');
  const facts = join(root, '.promptcut', 'cache', 'facts.json');
  await writeProjectFacts(root, { duration: 12 }, { 'film.html': statSync(film) });
  age(facts);
  assert.deepEqual(readProjectFacts(root), { duration: 12 });
  /* what a caller does with the answer does not change what is remembered */
  readProjectFacts(root).duration = 99;
  assert.deepEqual(readProjectFacts(root), { duration: 12 });
  /* written in place by someone else, same size and time: the change time tells */
  const text = JSON.stringify({ duration: 34, of: { 'film.html': `${statSync(film).mtimeMs}:${statSync(film).size}` } });
  writeFileSync(facts, text);
  age(facts);
  assert.deepEqual(readProjectFacts(root), { duration: 34 });
  /* Studio's own write */
  await writeProjectFacts(root, { duration: 56 }, { 'film.html': statSync(film) });
  assert.deepEqual(readProjectFacts(root), { duration: 56 });
  age(facts);
  assert.deepEqual(readProjectFacts(root), { duration: 56 });
  writeFileSync(film, '<html><body></body></html>');
  assert.deepEqual(readProjectFacts(root), {});
  unlinkSync(facts);
  assert.deepEqual(readProjectFacts(root), {});
});

test('the media index counts every listed project once, from the lite list', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'pc-media-')));
  for (const key of ['PROMPTCUT_HOME', 'PROMPTCUT_SHARED_HOME', 'PROMPTCUT_LIBRARY']) {
    const old = process.env[key];
    process.env[key] = join(base, key);
    t.after(() => { if (old == null) delete process.env[key]; else process.env[key] = old; });
  }
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const one = await createProject('One');
  const two = await createProject('Two');
  const fp = `f1-${'a'.repeat(32)}`;
  for (const { path } of [one, two]) {
    writeFileSync(join(path, '.promptcut', 'media.json'), JSON.stringify({ version: 1, files: { 'assets/a.mp4': { fp, size: 10, mtime: 1, kind: 'video' } } }));
  }
  const { projects } = await mediaPlaces();
  assert.deepEqual([...projects].sort(), [one.path, two.path].sort());
  assert.equal((await knownMedia()).length, 2);
  assert.deepEqual(await knownMedia(projects), await knownMedia());
  assert.deepEqual(await mediaSummary(), { projects: 2, files: 2, different: 1, bytes: 20, copies: 10 });
});
