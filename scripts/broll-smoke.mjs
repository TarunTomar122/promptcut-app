#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { listAssetSources } from '../packages/promptcut/studio/server/asset-sources.mjs';

const cli = fileURLToPath(new URL('../packages/promptcut/bin/promptcut.mjs', import.meta.url));
const run = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), 'promptcut-broll-smoke-'));
await mkdir(join(root, '.promptcut'));
await writeFile(join(root, '.promptcut/id'), randomUUID());
console.log(`Smoke project: ${root}`);

const jobs = [
  ['GIF', ['gif-search', 'mind blown'], 2],
  ['Reaction GIF', ['gif-search', 'surprised woman', '--via', 'commons'], 2],
  ['Images', ['image-search', 'Edinburgh railway path', '--n', '3'], 3],
  ['App icon', ['app-icon', 'Notion'], 1],
  ['Web shot', ['web-shot', 'https://vite.dev'], 1],
  ['Post shot', ['post-shot', 'https://twitter.com/jack/status/20'], 1],
];
for (const [label, args, expected] of jobs) {
  const before = new Set((await listAssetSources(root)).map(({ path }) => path));
  try {
    const { stdout } = await run(process.execPath, [cli, 'get', ...args], { cwd: root, env: { ...process.env, PROMPTCUT_HOME: join(root, '.smoke-home') }, timeout: 180_000 });
    const files = (await listAssetSources(root)).filter(({ path }) => !before.has(path));
    assert.equal(files.length, expected);
    if (args[0] === 'gif-search') {
      const receipt = JSON.parse(stdout.slice(stdout.indexOf('{')));
      assert.deepEqual(receipt.committed.toSorted(), files.flatMap(({ path }) => [path, path + '.source.json']).toSorted());
    }
    for (const { path, source } of files) {
      const absolute = join(root, path);
      const info = await stat(absolute);
      assert(info.size > 0 && source?.source_url);
      assert.equal(JSON.parse(await readFile(absolute + '.source.json', 'utf8')).source_url, source.source_url);
      console.log(`${label}: ${absolute} (${info.size} bytes, ${source.provider}, ${source.title ?? 'untitled'})`);
    }
  } catch (error) {
    process.exitCode = 1;
    console.error(`${label}: ${String(error.stdout || error.stderr || error.message).trim()}`);
  }
}
try {
  const { stdout } = await run(process.execPath, [cli, 'credits'], { cwd: root, env: { ...process.env, PROMPTCUT_HOME: join(root, '.smoke-home') }, timeout: 15_000 });
  assert.match(stdout, /^# Asset credits/);
  console.log(stdout);
} catch (error) {
  process.exitCode = 1;
  console.error(error.message);
}
