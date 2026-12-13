import assert from 'node:assert/strict';
import { execFileSync, execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { setTimeout } from 'node:timers/promises';
import { runActionCommand } from './action-cli.mjs';
import { actionNamed, actionTable, inputFromWords, inputProblems } from './actions.mjs';

test('local footage commands and moments are available to the CLI and chat action catalog', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pc-recording-actions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const table = await actionTable({ home: root });
  assert.equal(actionNamed(table, ['footage', 'overview']).action.id, 'autocut.footage-overview');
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

async function poll(read) {
  for (let i = 0; i < 180; i++) {
    const result = await read();
    if (result) return result;
    await setTimeout(100);
  }
  assert.fail('The footage job did not reach the expected state.');
}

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
  const completed = await poll(async () => {
    const log = await readFile(join(root, background.progress), 'utf8');
    const json = log.split('\n').find((line) => line.startsWith('{"files"'));
    return json && JSON.parse(json);
  });
  assert.equal(completed.files[0].cached, true);
  const indexed = run('footage', 'index', '--status', '--job', background.id).jobs[0];
  assert.equal(indexed.status, 'complete');
  assert.equal(indexed.pid, background.pid);
  assert.equal(indexed.undescribed, 1);
  assert.equal(indexed.files[0].undescribed, 1);

  // The agent can inspect a silent recording without a speech model or a timeline mutation.
  const original = '<main><section></section></main>';
  await writeFile(join(root, 'film.html'), original);
  const study = run('footage', 'overview', 'assets/dark.mp4', '--speech');
  assert.equal(study.files[0].speech, 'no-audio');
  assert.deepEqual(study.sheets[0].numbers, [1, 2]);
  assert.deepEqual(study.files[0].samples.map(s => s.number), [1, 2]);
  assert.equal((await readFile(join(root, study.sheets[0].image))).readUInt16BE(0), 0xffd8);
  assert.match(await readFile(join(root, study.speech.transcript), 'utf8'), /dark\.mp4.*no-audio/);
  assert.deepEqual(JSON.parse(await readFile(join(root, study.speech.details), 'utf8')).takes, []);
  const again = run('footage', 'overview', 'assets/dark.mp4');
  assert.equal(again.sheets[0].cached, true);
  assert.equal(again.speech, undefined);
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), original);

  const bin = join(root, 'bin');
  await mkdir(bin);
  await copyFile(join(root, 'assets/dark.mp4'), join(root, 'assets/stall.mp4'));
  const marker = join(root, 'ffmpeg-pid');
  await writeFile(join(bin, 'ffmpeg'), `#!${process.execPath}
const { writeFileSync } = require('node:fs');
writeFileSync(${JSON.stringify(marker)}, String(process.pid));
process.on('SIGTERM', () => {});
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'footage', 'index', '--agent=false', '--background',
    '--source', 'assets/stall.mp4'], { cwd: root, env: { ...env, PATH: bin + ':' + env.PATH }, timeout: 20_000 });
  const stalled = JSON.parse(stdout);
  try {
    const pid = Number(await poll(() => readFile(marker, 'utf8').catch(() => null)));
    assert.ok(pid > 1);
    const stopping = run('footage', 'index', '--stop', '--job', stalled.id).jobs[0];
    assert.ok(['stopping', 'stopped'].includes(stopping.status));
    const stopped = await poll(() => {
      const current = run('footage', 'index', '--status', '--job', stalled.id).jobs[0];
      return current.status === 'stopped' && current;
    });
    assert.equal(stopped.pid, stalled.pid);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  } finally {
    run('footage', 'index', '--stop', '--job', stalled.id);
  }
});
