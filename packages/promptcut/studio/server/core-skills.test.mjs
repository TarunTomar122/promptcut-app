import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startStudio } from './server.mjs';

test("Studio lists Promptcut's own skills first, in their order, installed, and only turned off", async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pc-core-skills-'));
  const variables = { PROMPTCUT_HOME: join(root, 'home'), PROMPTCUT_SHARED_HOME: join(root, 'shared'), PROMPTCUT_LIBRARY: join(root, 'library'), PROMPTCUT_SKILLS: join(root, 'mine') };
  const previous = Object.fromEntries(Object.keys(variables).map((key) => [key, process.env[key]]));
  Object.assign(process.env, variables);
  mkdirSync(variables.PROMPTCUT_HOME);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(root, { recursive: true, force: true });
  });
  const studio = await startStudio({ port: 0, openBrowser: () => {} });
  t.after(() => studio.close());
  const api = (path, { method = 'GET', body } = {}) => fetch(studio.origin + path, {
    method, headers: { 'x-studio-key': studio.key, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const listed = async () => (await (await api('/api/skills')).json()).skills;
  const skills = await listed();
  const core = skills.filter((s) => s.core);
  assert.deepEqual(core.map((s) => [s.uid, s.as, s.installed]), [
    ['promptcut/film', 'promptcut-film', true], ['promptcut/media', 'promptcut-media', true], ['promptcut/canvas', 'promptcut-canvas', true],
    ['promptcut/autocut', 'promptcut-autocut', true], ['promptcut/best-moments', 'promptcut-best-moments', true],
    ['promptcut/broll-animation', 'promptcut-broll-animation', true],
    ['promptcut/first-cut', 'promptcut-first-cut', true],
    ['promptcut/footage-search', 'promptcut-footage-search', true], ['promptcut/punch-in', 'promptcut-punch-in', true],
    ['promptcut/screen-zoom', 'promptcut-screen-zoom', true], ['promptcut/speed-loading', 'promptcut-speed-loading', true],
  ]);
  assert.deepEqual(Object.keys(core[0].shown.title), ['en']);
  assert.deepEqual(skills.slice(0, core.length), core, 'Promptcut’s own skills precede the library’s');
  /* a skill whose plugin is off is listed without an agent command, as its plugin's, until the plugin is on again */
  assert.equal((await api('/api/plugins/canvas', { method: 'PUT', body: { on: false } })).status, 200);
  assert.deepEqual((await listed()).filter((s) => s.core).filter((s) => s.uid === 'promptcut/canvas').map((s) => [s.uid, s.as, s.off, s.plugin]).at(0), ['promptcut/canvas', undefined, true, 'canvas']);
  assert.equal((await api('/api/plugins/canvas', { method: 'PUT', body: { on: true } })).status, 200);
  assert.equal((await api('/api/skills/promptcut%2Fcanvas/on', { method: 'PUT', body: { on: false } })).status, 200);
  assert.equal((await listed()).find((s) => s.uid === 'promptcut/canvas').off, true);
  assert.equal((await api('/api/skills/promptcut%2Fcanvas/installed', { method: 'PUT', body: { installed: false } })).status, 404, 'never uninstalled');
  assert.equal((await api('/api/skills/promptcut%2Fcanvas', { method: 'DELETE' })).status, 404, 'never removed');
});
