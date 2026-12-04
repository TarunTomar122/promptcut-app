import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { library } from 'promptcut/plugin-server';
import { applyModules, EDITED } from '../edit.mjs';

const film = await library('film');
const off = { cuts: { on: false }, captions: { on: false }, broll: { on: false }, look: { on: false }, mirror: { on: false } };

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-restyle-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30',
    '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=48000', '-t', '8', '-c:v', 'libx264', '-c:a', 'aac', join(root, 'assets/source.mp4')]);
  await writeFile(join(root, 'film.html'), '<!doctype html><meta name="viewport" content="width=1080,height=1920"><section><video id="host" src="assets/source.mp4#t=0,8"></video></section>');
  return root;
}

test('the mirror changed on a cut edited by hand is put on the clips as they are; a change of the cut itself still asks', async (t) => {
  const root = await project(t);
  await applyModules(root, { clipId: 'host', modules: off });
  /* trimmed by hand on the timeline */
  await film.changeProjectFilm(root, (value) => {
    value.tracks[0].clips[0].time = [0, 6];
    return { value };
  });
  const result = await applyModules(root, { clipId: 'host', modules: { ...off, mirror: { on: true } } });
  assert.equal(result.kept, 'edits');
  const host = (await film.readProjectFilm(root)).value.tracks[0].clips[0];
  assert.deepEqual(host.time, [0, 6], 'the hand trim is kept');
  assert.match(host.style, /--pc-flip-x:\s*-1/);
  /* and back: the flip goes, the trim stays */
  await applyModules(root, { clipId: 'host', modules: { ...off, mirror: { on: false } } });
  const back = (await film.readProjectFilm(root)).value.tracks[0].clips[0];
  assert.deepEqual(back.time, [0, 6]);
  assert.doesNotMatch(back.style ?? '', /--pc-flip-x/);
  /* the cut itself changed: still asked before the person's edit is replaced */
  await assert.rejects(applyModules(root, { clipId: 'host', modules: { ...off, cuts: { on: true, pace: 'tight' } } }), (error) => error.message === EDITED);
});

test('on a cut not changed by hand, the mirror is put on at once (no step of the cut runs) and the cut stays its own', async (t) => {
  const root = await project(t);
  await applyModules(root, { clipId: 'host', modules: off });
  const steps = [];
  const result = await applyModules(root, { clipId: 'host', modules: { ...off, mirror: { on: true } } }, { progress: (e) => steps.push(e.step) });
  assert.equal(result.restyled, true);
  assert.equal(result.kept, undefined, 'nothing of the person\'s to keep');
  assert.deepEqual([...new Set(steps)], ['look']);
  assert.match((await film.readProjectFilm(root)).value.tracks[0].clips[0].style, /--pc-flip-x:\s*-1/);
  /* the cut is still Auto Cut's own: changed again without asking */
  await applyModules(root, { clipId: 'host', modules: { ...off, mirror: { on: true }, cuts: { on: false, pace: 'tight' } } });
});
