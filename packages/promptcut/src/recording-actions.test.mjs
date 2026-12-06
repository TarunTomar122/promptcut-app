import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { runActionCommand } from './action-cli.mjs';
import { actionNamed, actionTable, inputFromWords, inputProblems } from './actions.mjs';

test('local footage commands and moments are available to the CLI and chat action catalog', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pc-recording-actions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const table = await actionTable({ home: root });
  assert.equal(actionNamed(table, ['footage', 'index']).action.id, 'autocut.footage-index');
  assert.equal(actionNamed(table, ['footage', 'find', 'wide street']).action.id, 'autocut.footage-find');
  assert.equal(actionNamed(table, ['archive-footage', 'street']).action.id, 'autocut.footage');
  const { action, rest } = actionNamed(table, ['moments', '--count', '3', '--length', '30-60', '--for', 'shorts', 'pricing']);
  assert.equal(action.id, 'autocut.moments');
  assert.equal(action.whole, undefined);
  const input = inputFromWords(action, rest);
  assert.deepEqual(input, { count: 3, length: '30-60', for: 'shorts', query: 'pricing' });
  assert.deepEqual(inputProblems(action, input), []);
  const out = [], say = [];
  const options = { cwd: root, home: root, out: (line) => out.push(line), say: (line) => say.push(line) };
  assert.equal(await runActionCommand(['footage', '--help'], 'promptcut', options), 0);
  assert.match(out[0], /footage <action>[^]*index[^]*find/);
  assert.equal(await runActionCommand(['footage', 'find', 'pricing'], 'promptcut', options), 2);
  assert.match(say.at(-1), /Run this from a Promptcut project/);
  await mkdir(join(root, '.promptcut'));
  await writeFile(join(root, '.promptcut', 'id'), 'test');
  assert.equal(await runActionCommand(['moments', '--length', '60-30'], 'promptcut', options), 2);
  assert.match(say.at(-1), /--length needs a range/);
});

test('the public CLI runs lazy footage search inside a generated project', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pc-footage-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  try { execFileSync('ffmpeg', ['-version']); }
  catch { return t.skip('ffmpeg is unavailable'); }
  await mkdir(join(root, '.promptcut'));
  await writeFile(join(root, '.promptcut', 'id'), 'test');
  await mkdir(join(root, 'assets'));
  execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i',
    'color=black:size=160x90:duration=1', '-c:v', 'libx264', join(root, 'assets/dark.mp4')]);
  const cli = fileURLToPath(new URL('../bin/promptcut.mjs', import.meta.url));
  const env = { ...process.env, PROMPTCUT_HOME: join(root, 'home') };
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  const search = run('footage', 'find', 'dark still shot', '--agent=false');
  assert.equal(search.files[0].cached, false);
  assert.equal(search.matches[0].file, 'assets/dark.mp4');
  assert.deepEqual([search.matches[0].in, search.matches[0].out], [0, 1]);
  assert.ok(run('footage', 'index', '--agent=false').files[0].cached);
  const background = run('footage', 'index', '--agent=false', '--background');
  assert.equal(background.status, 'indexing');
  let completed;
  for (let i = 0; i < 100 && !completed; i++) {
    const log = await readFile(join(root, background.progress), 'utf8');
    const json = log.split('\n').find((line) => line.startsWith('{"files"'));
    if (json) completed = JSON.parse(json);
    else await setTimeout(100);
  }
  assert.equal(completed?.files[0].cached, true);
});
