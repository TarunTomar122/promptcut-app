import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFolder, createProject, findProject, listProjects, moveProjectToFolder, openProject, unlistProject } from './projects.mjs';

function sandbox(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'pc-find-')));
  for (const key of ['PROMPTCUT_HOME', 'PROMPTCUT_SHARED_HOME', 'PROMPTCUT_LIBRARY']) {
    const old = process.env[key];
    process.env[key] = join(base, key);
    t.after(() => { if (old == null) delete process.env[key]; else process.env[key] = old; });
  }
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return base;
}

test('a lite list is the full list without duration and cover', async t => {
  sandbox(t);
  const { path } = await createProject('One');
  writeFileSync(join(path, 'film.html'), '<html></html>');
  mkdirSync(join(path, '.promptcut', 'cover'), { recursive: true });
  const full = await listProjects();
  const lite = await listProjects({ lite: true });
  assert.deepEqual(lite, full.map(({ duration, cover, ...p }) => p));
});

test('findProject follows moves, deletes, unlisting and leaves compound clips out', async t => {
  const base = sandbox(t);
  const { id, path } = await createProject('Example');
  writeFileSync(join(path, 'film.html'), '<html></html>');
  const folder = await createFolder('Edits');
  /* a change queued before the lookup is seen by it */
  const [, after] = await Promise.all([moveProjectToFolder(id, folder.id), findProject({ id })]);
  assert.equal(after.folderId, folder.id);
  assert.deepEqual(after, (await listProjects({ lite: true })).find(p => p.id === id));
  assert.equal((await findProject({ path })).id, id);
  /* moved inside the library outside Studio: found where it is now, by id and by folder */
  const to = join(process.env.PROMPTCUT_LIBRARY, 'Moved');
  renameSync(path, to);
  assert.equal((await findProject({ id })).path, to);
  assert.equal(await findProject({ path }), null);
  assert.equal((await findProject({ path: to })).id, id);
  /* taken off the list: still found for the app, not for the list */
  await unlistProject(id);
  assert.equal((await findProject({ id })).path, to);
  assert.equal(await findProject({ id, listedOnly: true }), null);
  /* a compound clip's film is a project folder of its own, never listed or found */
  const part = join(to, 'parts', 'clip');
  mkdirSync(part, { recursive: true });
  writeFileSync(join(part, 'film.html'), '<html></html>');
  const clip = await openProject(part);
  assert.equal(await findProject({ id: clip.id }), null);
  assert.equal((await listProjects()).some(p => p.id === clip.id), false);
  /* deleted: gone */
  rmSync(to, { recursive: true });
  assert.equal(await findProject({ id }), null);
  assert.equal(await findProject({ id: 'unknown' }), null);
  /* outside the library, a folder gone is gone too */
  const outside = join(base, 'elsewhere');
  mkdirSync(outside);
  writeFileSync(join(outside, 'film.html'), '<html></html>');
  const linked = await openProject(outside);
  assert.equal((await findProject({ id: linked.id })).path, outside);
  rmSync(outside, { recursive: true });
  assert.equal(await findProject({ id: linked.id }), null);
  assert.equal((await listProjects()).find(p => p.id === linked.id).missing, true);
});

test('lists asked at once share one read, and never one that began before a change', async t => {
  sandbox(t);
  const { id } = await createProject('A');
  const lists = await Promise.all(Array.from({ length: 10 }, () => listProjects({ lite: true })));
  for (const list of lists) assert.deepEqual(list, lists[0]);
  lists[0][0].name = 'changed';
  assert.notEqual(lists[1][0].name, 'changed');
  /* a list asked after a change was asked sees it, even while another list is running */
  const folder = await createFolder('F');
  const running = listProjects({ lite: true });
  const moved = moveProjectToFolder(id, folder.id);
  const later = listProjects({ lite: true });
  assert.equal((await running)[0].folderId, undefined);
  await moved;
  assert.equal((await later)[0].folderId, folder.id);
  /* a project made in the library outside Studio joins the next list */
  const extra = join(process.env.PROMPTCUT_LIBRARY, 'Outside');
  mkdirSync(extra);
  writeFileSync(join(extra, 'film.html'), '<html></html>');
  assert.equal((await listProjects({ lite: true })).some(p => p.path === extra), true);
  assert.equal((await findProject({ path: extra })).path, extra);
});

test('Studio scopes lite project requests by id or encoded path without changing visibility', async t => {
  sandbox(t);
  const { startStudio } = await import('./server.mjs');
  const studio = await startStudio({ port: 0, openBrowser: () => {} });
  try {
    const { id, path } = await createProject('Research & clips');
    await createProject('Unrelated');
    const rows = async (params) => {
      const response = await fetch(studio.origin + '/api/projects?' + new URLSearchParams({ lite: '1', ...params }), {
        headers: { 'x-studio-key': studio.key },
      });
      assert.equal(response.status, 200);
      return (await response.json()).projects.map((p) => p.id);
    };
    assert.deepEqual(await rows({ path }), [id]);
    assert.deepEqual(await rows({ id, path: path + 'x' }), []);
    await unlistProject(id);
    assert.deepEqual(await rows({ id }), []);
    assert.deepEqual(await rows({ all: '1', id }), [id]);
    rmSync(path, { recursive: true });
    assert.deepEqual(await rows({ all: '1', id }), []);
  } finally {
    await studio.close();
  }
});
