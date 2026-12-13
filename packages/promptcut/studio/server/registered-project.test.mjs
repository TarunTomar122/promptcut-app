import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFolder, createProject, listProjects, moveProjectToFolder, registeredProject, unlistProject } from './projects.mjs';

test('single-project actions respect queued changes, moves, removal and unlisted editors', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'pc-lookup-')));
  for (const key of ['PROMPTCUT_HOME', 'PROMPTCUT_SHARED_HOME', 'PROMPTCUT_LIBRARY']) {
    const old = process.env[key];
    process.env[key] = join(base, key);
    t.after(() => { if (old == null) delete process.env[key]; else process.env[key] = old; });
  }
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const { id, path } = await createProject('Example');
  writeFileSync(join(path, 'film.html'), '<html></html>');
  const folder = await createFolder('Edits');
  const [, after] = await Promise.all([moveProjectToFolder(id, folder.id), registeredProject(id)]);
  assert.equal(after.folderId, folder.id);
  assert.deepEqual(after, (await listProjects()).find(p => p.id === id));
  const to = join(process.env.PROMPTCUT_LIBRARY, 'Moved');
  renameSync(path, to);
  assert.equal((await registeredProject(id)).path, to);
  await unlistProject(id);
  assert.equal((await listProjects({ listedOnly: true })).length, 0);
  assert.equal((await registeredProject(id)).path, to);
  rmSync(to, { recursive: true });
  assert.equal(await registeredProject(id), null);
  assert.equal(await registeredProject('unknown'), null);
});
