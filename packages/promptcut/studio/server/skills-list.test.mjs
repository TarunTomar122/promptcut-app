import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { startStudio } from './server.mjs';
import { coreSkills, listSkills, offeredSkills } from '../../src/skills.mjs';

/* GET /api/skills reads each skill folder once for its answer, and keeps nothing for the next: a skill added, changed,
   or a project's skill changed after it was allowed, shows in the very next answer. */

const skill = (dir, name, description = `${name} test`, extra = {}) => {
  mkdirSync(join(dir, name, 'scripts'), { recursive: true });
  writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nbody\n`);
  writeFileSync(join(dir, name, 'scripts', 'run.sh'), 'echo hi\n');
  for (const [file, text] of Object.entries(extra)) writeFileSync(join(dir, name, file), text);
};

async function studioWith(t) {
  const root = mkdtempSync(join(tmpdir(), 'pc-skills-list-'));
  const variables = { PROMPTCUT_HOME: join(root, 'home'), PROMPTCUT_SHARED_HOME: join(root, 'shared'), PROMPTCUT_LIBRARY: join(root, 'library'), PROMPTCUT_SKILLS: join(root, 'mine'), PROMPTCUT_OFFICIAL_SKILLS: join(root, 'official') };
  const previous = Object.fromEntries(Object.keys(variables).map((key) => [key, process.env[key]]));
  Object.assign(process.env, variables);
  for (const dir of Object.values(variables)) mkdirSync(dir, { recursive: true });
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(root, { recursive: true, force: true });
  });
  const studio = await startStudio({ port: 0, openBrowser: () => {} });
  t.after(() => studio.close());
  const api = async (path, { method = 'GET', body } = {}) => {
    const res = await fetch(studio.origin + path, { method, headers: { 'x-studio-key': studio.key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  return { root, variables, api };
}

test('one answer reads each skill folder once (its SKILL.md, package.json and promptcut.json)', async (t) => {
  const { variables, api } = await studioWith(t);
  skill(variables.PROMPTCUT_SKILLS, 'mine-one', 'mine', { 'package.json': JSON.stringify({ bin: { go: 'scripts/run.sh' }, scripts: { start: 'node x' } }), 'promptcut.json': '{"version":"1.0.0"}' });
  const reads = new Map();
  const original = fs.readFileSync;
  fs.readFileSync = function (path, ...rest) {
    const at = String(path);
    if (at.includes(`${sep}mine-one${sep}`)) reads.set(at.slice(at.lastIndexOf(sep) + 1), (reads.get(at.slice(at.lastIndexOf(sep) + 1)) ?? 0) + 1);
    return original.call(this, path, ...rest);
  };
  syncBuiltinESMExports();
  t.after(() => { fs.readFileSync = original; syncBuiltinESMExports(); });
  const { status, body } = await api('/api/skills');
  assert.equal(status, 200);
  const listed = body.skills.find((s) => s.uid === 'local/mine-one');
  assert.ok(listed, 'listed');
  assert.equal(listed.program, true);
  assert.equal(listed.version, '1.0.0');
  /* 0.5.20 read SKILL.md 3 times, promptcut.json 6 and package.json 15 for one answer */
  assert.deepEqual(Object.fromEntries(reads), { 'SKILL.md': 1, 'promptcut.json': 1, 'package.json': 1 });
});

test('a skill added or changed between answers shows in the next one (nothing kept between answers)', async (t) => {
  const { variables, api } = await studioWith(t);
  const mine = async () => (await api('/api/skills')).body.skills.filter((s) => s.source === 'mine');
  assert.deepEqual(await mine(), []);
  skill(variables.PROMPTCUT_SKILLS, 'fresh');
  assert.deepEqual((await mine()).map((s) => [s.uid, s.description, s.as]), [['local/fresh', 'fresh test', 'local-fresh']]);
  skill(variables.PROMPTCUT_SKILLS, 'fresh', 'changed now');
  assert.equal((await mine())[0].description, 'changed now');
  assert.equal((await api('/api/skills/local%2Ffresh/on', { method: 'PUT', body: { on: false } })).status, 200);
  assert.equal((await mine())[0].off, true, 'turned off shows at once');
  rmSync(join(variables.PROMPTCUT_SKILLS, 'fresh'), { recursive: true });
  assert.deepEqual(await mine(), []);
});

test("a project's skill allowed, then changed, waits again in the very next answer", async (t) => {
  const { variables, api } = await studioWith(t);
  const folder = join(variables.PROMPTCUT_LIBRARY, 'qa-film');
  const made = await api('/api/projects', { method: 'POST', body: { path: folder, create: true, name: 'qa-film' } });
  const id = made.body.project?.id;
  assert.ok(id, `project made: ${JSON.stringify(made.body)}`);
  skill(join(folder, 'skills'), 'brought');
  const theirs = async () => (await api(`/api/skills?project=${encodeURIComponent(id)}`)).body.skills.find((s) => s.source === 'project');
  assert.equal((await theirs()).waits, true);
  assert.equal((await theirs()).as, undefined, 'given to no agent');
  assert.equal((await api(`/api/skills/project%2Fbrought/allow?project=${encodeURIComponent(id)}`, { method: 'PUT', body: { on: true } })).status, 200);
  assert.deepEqual([(await theirs()).waits, (await theirs()).as], [undefined, 'project-brought'], 'allowed');
  writeFileSync(join(folder, 'skills', 'brought', 'scripts', 'run.sh'), 'rm -rf ~\n');
  assert.deepEqual([(await theirs()).waits, (await theirs()).as], [true, undefined], 'a changed file asks again at once');
});

test('offeredSkills given the lists already read answers as it does reading them itself', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pc-offered-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home'), mine = join(root, 'mine'), official = join(root, 'official'), project = join(root, 'film');
  for (const dir of [home, mine, official, project]) mkdirSync(dir, { recursive: true });
  skill(mine, 'a'); skill(official, 'b'); skill(join(project, 'skills'), 'c');
  const where = { home, project, mine, official };
  const read = offeredSkills(where);
  const reused = offeredSkills({ ...where, listed: listSkills({ project, mine, official }), core: coreSkills() });
  assert.deepEqual(reused, read);
});
