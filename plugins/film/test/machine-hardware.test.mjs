import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const RENDER = new URL('../lib/render.mjs', import.meta.url).href;

/* machine() three times in a fresh process whose sysctl is a stand-in that logs each question and answers from files */
async function threeTimes(t, answers) {
  const dir = await mkdtemp(join(tmpdir(), 'machine-hw-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = join(dir, 'asked');
  await writeFile(join(dir, 'sysctl'), `#!/bin/sh
echo "$2" >> "${log}"
n=$(cat "${dir}/count-$2" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${dir}/count-$2"
case "$2" in
  hw.perflevel0.physicalcpu) ${answers.p0 == null ? 'exit 1' : `echo ${answers.p0}`} ;;
  hw.perflevel1.physicalcpu) ${answers.p1 == null ? 'exit 1' : `echo ${answers.p1}`} ;;
  kern.memorystatus_level) echo $((10 * n)) ;;
esac
`);
  await chmod(join(dir, 'sysctl'), 0o755);
  const code = `const { machine } = await import(${JSON.stringify(RENDER)}); console.log(JSON.stringify([machine(), machine(), machine()]));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
  assert.equal(run.status, 0, run.stderr);
  const asked = (await readFile(log, 'utf8')).trim().split('\n');
  return { got: JSON.parse(run.stdout.trim().split('\n').pop()), count: (name) => asked.filter((a) => a === name).length };
}

const mac = process.platform === 'darwin';

test('core counts are asked once a process; free memory every time', { skip: !mac && 'sysctl is read on a Mac only' }, async (t) => {
  const { got, count } = await threeTimes(t, { p0: 4, p1: 6 });
  assert.equal(count('hw.perflevel0.physicalcpu'), 1);
  assert.equal(count('hw.perflevel1.physicalcpu'), process.arch === 'arm64' ? 1 : 0);
  assert.equal(count('kern.memorystatus_level'), 3, 'free memory is never kept');
  for (const m of got) assert.equal(m.cores, 4);
  for (const m of got) assert.equal(m.efficiencyCores, process.arch === 'arm64' ? 6 : 0);
  assert.deepEqual(got.map((m) => Math.round(m.available)), [10, 20, 30].map((p) => Math.round((totalmem() * p) / 100)));
});

test('a machine without performance levels answers the same each time and is not asked again', { skip: !mac && 'sysctl is read on a Mac only' }, async (t) => {
  const { got, count } = await threeTimes(t, {});
  assert.equal(count('hw.perflevel0.physicalcpu'), 1);
  assert.equal(count('kern.memorystatus_level'), 3);
  for (const m of got) assert.ok(m.cores >= 1 && m.efficiencyCores === 0);
});
