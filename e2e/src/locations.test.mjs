import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportsRoot, libraryDefault, libraryProjects, libraryRoot, locations, usableFolder } from '../../packages/promptcut/src/locations.mjs';

const KEYS = ['PROMPTCUT_HOME', 'PROMPTCUT_LIBRARY', 'PROMPTCUT_EXPORTS', 'PROMPTCUT_SHARED_HOME', 'PROMPTCUT_SAVED', 'PROMPTCUT_INSTALL_DIR'];
let saved;
let home;
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  home = mkdtempSync(join(tmpdir(), 'pc-locations-'));
  process.env.PROMPTCUT_HOME = home;
  delete process.env.PROMPTCUT_LIBRARY;
  delete process.env.PROMPTCUT_EXPORTS;
  delete process.env.PROMPTCUT_SHARED_HOME;
  delete process.env.PROMPTCUT_SAVED;
  delete process.env.PROMPTCUT_INSTALL_DIR;
});
afterEach(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});
const prefs = (value) => writeFileSync(join(home, 'prefs.json'), JSON.stringify(value));

test('new projects go to the folder chosen, before any default', () => {
  process.env.PROMPTCUT_LIBRARY = join(home, 'lib');
  assert.equal(libraryRoot(), join(home, 'lib'), 'the default: what the build set');
  const projects = join(tmpdir(), 'D', 'Promptcut', 'Projects');
  prefs({ proxies: { on: true }, projectsFolder: projects });
  assert.equal(libraryRoot(), projects);
  assert.equal(libraryDefault(), join(home, 'lib'), 'the default stays what it was');
  /* a value that is not a full path is no choice */
  prefs({ projectsFolder: 'relative/folder' });
  assert.equal(libraryRoot(), join(home, 'lib'));
});

test('exports go to the default: no folder kept in prefs.json moves them (the export dialog picks one)', () => {
  process.env.PROMPTCUT_EXPORTS = join(home, 'out');
  prefs({ exportsFolder: join(tmpdir(), 'D', 'Promptcut', 'Exports') });
  assert.equal(exportsRoot(), join(home, 'out'));
});

test('without a choice or a build\'s own: a Studio kept apart exports into its home; the person\'s own to the Desktop', () => {
  assert.equal(exportsRoot(), join(home, 'exports'));
  assert.match(libraryRoot(), /Promptcut[\\/]Projects$/);
});

test('each folder for Settings: where it is, its default, whether chosen, and free space on its disk', () => {
  const projects = join(home, 'work', 'Projects');
  prefs({ projectsFolder: projects });
  const now = locations();
  assert.equal(now.projects.path, projects);
  assert.equal(now.projects.chosen, true);
  assert.notEqual(now.projects.default, projects);
  assert.ok(now.projects.free > 0, 'measured on the disk above a folder not made yet');
  assert.equal(now.saved.target, join(projects, 'Saved'));
  assert.notEqual(now.saved.path, now.saved.target, 'the existing library stays readable until it moves');
});

test('a folder offered is made and kept by its full path; a disk, Studio\'s own home or a relative path is refused', () => {
  const folder = join(home, '..', `pc-pick-${process.pid}`, 'Projects');
  const kept = usableFolder(folder);
  assert.ok(existsSync(kept));
  assert.throws(() => usableFolder('Projects'), /full path/);
  assert.throws(() => usableFolder(process.platform === 'win32' ? 'C:\\' : '/'), /not the disk itself/);
  assert.throws(() => usableFolder(join(home, 'inside')), /own settings/);
});

test('projects storage cannot be in the installed app, even through a junction and before the folder exists', () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-install-location-'));
  const installed = join(root, 'Promptcut');
  const alias = join(root, 'Shortcut');
  mkdirSync(installed);
  symlinkSync(installed, alias, process.platform === 'win32' ? 'junction' : 'dir');
  process.env.PROMPTCUT_INSTALL_DIR = installed;
  assert.throws(() => usableFolder(installed), /installation directory/);
  assert.throws(() => usableFolder(join(alias, 'new', 'Projects')), /installation directory/);
  assert.equal(existsSync(join(installed, 'new')), false);
  const safe = join(root, 'Promptcut Projects');
  assert.equal(usableFolder(safe), safe);
});

test('a library\'s projects are its folders that hold a film; Settings counts them', () => {
  const lib = join(home, 'lib');
  process.env.PROMPTCUT_LIBRARY = lib;
  for (const name of ['One', 'Two', '.hidden']) { mkdirSync(join(lib, name), { recursive: true }); writeFileSync(join(lib, name, 'film.html'), ''); }
  mkdirSync(join(lib, 'Lost its film', '.promptcut'), { recursive: true });
  writeFileSync(join(lib, 'Lost its film', '.promptcut', 'id'), 'abcdef');
  mkdirSync(join(lib, 'Plain'));
  writeFileSync(join(lib, 'notes.txt'), '');
  assert.deepEqual(libraryProjects().map((p) => p.slice(lib.length + 1)).sort(), ['Lost its film', 'One', 'Two']);
  assert.equal(locations().projects.count, 3);
  assert.deepEqual(libraryProjects(join(home, 'none')), [], 'a folder not there holds none');
});

test('with a shared home, the folder chosen there is the library; a folder inside either home is refused', () => {
  const shared = join(home, '..', `pc-shared-${process.pid}`);
  process.env.PROMPTCUT_SHARED_HOME = shared;
  mkdirSync(shared, { recursive: true });
  writeFileSync(join(shared, 'prefs.json'), JSON.stringify({ projectsFolder: join(home, 'X', 'Projects') }));
  prefs({ projectsFolder: join(home, 'Own') });
  assert.equal(libraryRoot(), join(home, 'X', 'Projects'), 'the shared one, not its own');
  assert.throws(() => usableFolder(join(shared, 'inside')), /own settings/);
});
