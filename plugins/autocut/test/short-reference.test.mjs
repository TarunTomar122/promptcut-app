import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { recipeOf, studyVideo, styleByRules } from '../like-video/reference.mjs';
import { ffmpegRun } from '../reel/media.mjs';
import { reelClips } from '../reel/clips.mjs';

test('switching references never adds old references or brief attachments to the reel', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'promptcut-retry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const folder of ['inspiration', 'brief', 'inspiration-trip']) {
    await mkdir(join(dir, 'assets', folder), { recursive: true });
    await writeFile(join(dir, 'assets', folder, 'take.mp4'), 'fixture');
  }
  await writeFile(join(dir, 'assets/inspiration/new.mp4'), 'fixture');
  await writeFile(join(dir, 'assets/briefing.jpg'), 'fixture');
  const files = await reelClips(dir, ['assets/inspiration/new.mp4']);
  assert.deepEqual(files.map(file => file.path), ['assets/briefing.jpg', 'assets/inspiration-trip/take.mp4']);
});

const tools = ['ffmpeg', 'ffprobe'].every((tool) => spawnSync(tool, ['-version'], { stdio: 'ignore' }).status === 0);

test('a reel routed to talking-head analysis keeps a usable reference below 20 seconds', {
  skip: !tools && 'Needs ffmpeg and ffprobe',
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'promptcut-reference-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const seconds of [12, 19, 20, 30, 1.5, 1]) {
    const file = join(dir, 'reference.mp4');
    await ffmpegRun(['-f', 'lavfi', '-i', 'color=c=blue:size=90x160:rate=12', '-f', 'lavfi', '-i', 'sine=frequency=200',
      '-t', String(seconds), '-c:v', 'mpeg4', '-c:a', 'aac', file]);
    if (seconds === 1) {
      await assert.rejects(studyVideo(file, dir), /longer than one second/i);
      continue;
    }
    const study = await studyVideo(file, dir);
    assert.equal(study.seconds, seconds);
    assert.equal(study.shape, 'portrait');
    assert.ok(study.times.length > 0 && study.times.every((time) => time > 0 && time < seconds));
    assert.equal(study.pictures.sheets.at(-1).to, study.times.length);
    assert.ok((await stat(study.pictures.close)).size > 0);
    assert.equal(recipeOf(study, styleByRules(study)).cutsPerMinute, 0);
    if (seconds >= 20) assert.equal(study.every, 2);
  }
});
