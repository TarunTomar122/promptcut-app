import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { referenceShots as inspect } from '../actions.mjs';
import { referenceShots } from '../reference-shots.mjs';
import { ffmpegRun } from '../reel/media.mjs';

const tools = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version'], { stdio: 'ignore' }).status === 0);
const local = { skip: !tools && 'Requires ffmpeg and ffprobe' };
const cached = '.promptcut/cache/like-video/123456abcdef/ref.mp4';

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-shots-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  await writeFile(join(root, 'film.html'), 'original');
  return root;
}

test('only local media and viewing copies, no arbitrary cache paths, traversal or links', async t => {
  const root = await project(t);
  for (const file of ['https://example.com/clip', '/tmp/camera.mp4', 'assets/../film.html', '.promptcut/cache/other/ref.mp4']) {
    const r = await inspect({ file }, { project: root });
    assert.equal(r.ok, false);
    assert.equal(r.usage, true);
  }
  await mkdir(join(root, '.promptcut/cache/like-video/123456abcdef'), { recursive: true });
  await symlink(join(root, 'film.html'), join(root, cached));
  await assert.rejects(referenceShots(root, cached), /local file/);
  await assert.rejects(referenceShots(root, cached, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.deepEqual(await readdir(join(root, '.promptcut/cache')), ['like-video']);
});

test('two cuts, no audio, same-name replacement and concurrent inspection without Python', local, async t => {
  const root = await project(t);
  const path = 'assets/example 1.mp4';
  const video = join(root, path);
  await ffmpegRun(['-f', 'lavfi', '-i', 'color=black:s=180x320:r=30:d=1', '-f', 'lavfi', '-i', 'color=white:s=180x320:r=30:d=1',
    '-filter_complex', '[0][1][0]concat=n=3:v=1:a=0', '-c:v', 'libx264', video]);
  const run = () => referenceShots(root, path, { python: '' });
  const [result, concurrent] = await Promise.all([run(), run()]);
  assert.deepEqual(result, concurrent);
  const text = await readFile(join(root, result.timeline), 'utf8');
  assert.match(text, /#01 0-1 .*\n#02 1-2 .*\n#03 2-3 /);
  assert.match(await readFile(join(root, result.card), 'utf8'), /ffmpeg estimates/);
  const picture = join(root, result.storyboard);
  const initial = await stat(picture);
  assert.ok(initial.size > 0);
  await run();
  assert.equal((await stat(picture)).mtimeMs, initial.mtimeMs);
  await ffmpegRun(['-f', 'lavfi', '-i', 'color=blue:s=320x180:r=30:d=2', '-c:v', 'libx264', video]);
  const next = await run();
  assert.notEqual(result.card, next.card);
  assert.match(await readFile(join(root, next.card), 'utf8'), /shots: 1/);
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), 'original');
});

test('a downloaded reference can be studied independently of the creative edit', local, async t => {
  const root = await project(t);
  await mkdir(join(root, '.promptcut/cache/like-video/123456abcdef'), { recursive: true });
  await ffmpegRun(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=6', '-c:v', 'libx264', join(root, cached)]);
  const result = await inspect({ file: cached }, { project: root });
  assert.ok(result.ok, result.lines.join(' '));
  const card = await readFile(join(root, result.data.card), 'utf8');
  assert.match(card, /videomd: 1/);
  assert.match(card, /≥ 5\.800s/);
  assert.doesNotMatch(card, /https?:|\/Users\//);
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), 'original');
});

test('a low-contrast cut beneath a fixed title survives without Python', local, async t => {
  const root = await project(t);
  const file = 'assets/subtle.mp4';
  await ffmpegRun(['-f', 'lavfi', '-i', 'color=0x505050:s=180x320:r=30:d=1',
    '-f', 'lavfi', '-i', 'color=0x707070:s=180x320:r=30:d=1',
    '-filter_complex', '[0][1]concat=n=2:v=1:a=0,drawbox=x=40:y=60:w=100:h=70:c=white:t=fill',
    '-c:v', 'libx264', join(root, file)]);
  const result = await referenceShots(root, file, { python: '' });
  const timeline = await readFile(join(root, result.timeline), 'utf8');
  assert.match(timeline, /shots: 2\n/);
  assert.match(timeline, /#02 1-2 /);
});
