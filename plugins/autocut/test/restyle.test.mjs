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

async function project(t, { silent = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-restyle-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30',
    ...(silent ? [] : ['-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=48000']), '-t', '8', '-c:v', 'libx264', '-c:a', 'aac', join(root, 'assets/source.mp4')]);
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

test('a cut made again with the same look keeps the grade on its clips: never fitted again, even when the look file changed since', async (t) => {
  const root = await project(t);
  await mkdir(join(root, 'looks/luts'), { recursive: true });
  const cube = (f) => {
    let text = 'LUT_3D_SIZE 2\n';
    for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) text += `${f(r, g, b).join(' ')}\n`;
    return writeFile(join(root, 'looks/luts/warm.cube'), text);
  };
  await cube((r, g, b) => [r, g, b * 0.8]);
  const look = { on: true, path: 'looks/luts/warm.cube', strength: 80 };
  const lutOf = async () => /--pc-lut:\s*([^;]+)/.exec((await film.readProjectFilm(root)).value.tracks[0].clips[0].style ?? '')?.[1];
  await applyModules(root, { clipId: 'host', modules: { ...off, look } });
  const applied = await lutOf();
  assert.ok(applied);
  /* a newer look (or a newer fit) under the same settings */
  await cube((r, g, b) => [r * 0.7, g, b]);
  const steps = [];
  await applyModules(root, { clipId: 'host', modules: { ...off, look, cuts: { on: false, pace: 'tight' } } }, { progress: (e) => steps.push(e) });
  assert.equal(await lutOf(), applied);
  assert.ok(steps.some((e) => e.step === 'look' && e.status === 'skipped' && e.reason === 'unchanged'));
  /* nor needs the look file: moved away, the cut is made again with its grade as it was */
  await rm(join(root, 'looks/luts/warm.cube'));
  await applyModules(root, { clipId: 'host', modules: { ...off, look, cuts: { on: false, pace: 'loose' } } });
  assert.equal(await lutOf(), applied);
  await cube((r, g, b) => [r * 0.7, g, b]);
  /* the look changed by the person: put on again */
  await applyModules(root, { clipId: 'host', modules: { ...off, look: { ...look, strength: 60 }, cuts: { on: false, pace: 'tight' } } });
  assert.notEqual(await lutOf(), applied);
});

test('a look changed on clips graded by hand changes only the look in their chain: their own color stays in it', async (t) => {
  const root = await project(t);
  /* a 2-point LUT that swaps red and blue, the look picked */
  const swap = `LUT_3D_SIZE 2\n${[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${b} ${g} ${r}`))).join('\n')}\n`;
  await mkdir(join(root, 'looks/luts'), { recursive: true });
  await writeFile(join(root, 'looks/luts/mine.cube'), swap);
  const look = (strength) => ({ on: true, path: 'looks/luts/mine.cube', strength });
  await applyModules(root, { clipId: 'host', modules: { ...off, look: look(100) } });
  /* graded in the inspector: the clip's own layer in its chain, before the look */
  const own = 'looks/shot-host.ctf';
  await writeFile(join(root, own), '<?xml version="1.0" encoding="UTF-8"?>\n<ProcessList version="2.5" id="shot-host">\n</ProcessList>\n');
  await film.changeProjectFilm(root, (value) => {
    const clip = value.tracks[0].clips[0];
    clip.style = clip.style.replace(/--pc-lut: (url\([^)]*\))/, `--pc-lut: url(looks/in-rec709.ctf) url(${own}) url(looks/out-rec709.ctf) $1`);
    return { value };
  });
  const chain = async () => (await film.readProjectFilm(root)).value.tracks[0].clips[0].style?.match(/--pc-lut:([^;]*)/)?.[1].match(/url\(([^)]*)\)/g).map((u) => u.slice(4, -1));
  const was = await chain();
  assert.equal(was.length, 4);

  /* the look's strength changed: its new file in place of the old, the clip's own color where it was */
  const result = await applyModules(root, { clipId: 'host', modules: { ...off, look: look(60) } });
  assert.equal(result.kept, 'edits');
  const now = await chain();
  assert.deepEqual(now.slice(0, 3), ['looks/in-rec709.ctf', own, 'looks/out-rec709.ctf']);
  assert.match(now[3], /^looks\/luts\/autocut-[a-f0-9]{24}\.cube$/);
  assert.notEqual(now[3], was[3]);

  /* and the look off: the clip's own color alone */
  await applyModules(root, { clipId: 'host', modules: { ...off, look: { ...look(60), on: false } } });
  assert.deepEqual(await chain(), ['looks/in-rec709.ctf', own, 'looks/out-rec709.ctf']);
});

test('a look strength changed keeps its place in a hand-graded chain: the person\'s correction after it stays after it', async (t) => {
  const root = await project(t);
  const swap = `LUT_3D_SIZE 2\n${[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${b} ${g} ${r}`))).join('\n')}\n`;
  await mkdir(join(root, 'looks'), { recursive: true });
  /* a look that is a layer of the grade (not one for the screen) */
  await writeFile(join(root, 'looks/mine.cube'), swap);
  const look = (strength) => ({ on: true, path: 'looks/mine.cube', strength });
  await applyModules(root, { clipId: 'host', modules: { ...off, look: look(100) } });
  const chain = async () => (await film.readProjectFilm(root)).value.tracks[0].clips[0].style?.match(/--pc-lut:([^;]*)/)?.[1].match(/url\(([^)]*)\)/g).map((u) => u.slice(4, -1));
  const [input, was, output] = await chain();
  assert.match(was, /^looks\/autocut-[a-f0-9]{24}\.cube$/);
  /* the person's own correction after the look, as the inspector puts it */
  const own = 'looks/shot-host.ctf';
  await writeFile(join(root, own), '<?xml version="1.0" encoding="UTF-8"?>\n<ProcessList version="2.5" id="shot-host">\n</ProcessList>\n');
  await film.changeProjectFilm(root, (value) => {
    const clip = value.tracks[0].clips[0];
    clip.style = clip.style.replace(/--pc-lut:[^;]*/, `--pc-lut: url(${input}) url(${was}) url(${own}) url(${output})`);
    return { value };
  });
  await applyModules(root, { clipId: 'host', modules: { ...off, look: look(60) } });
  const now = await chain();
  assert.equal(now.length, 4);
  assert.notEqual(now[1], was);
  assert.match(now[1], /^looks\/autocut-[a-f0-9]{24}\.cube$/);
  assert.deepEqual([now[0], now[2], now[3]], [input, own, output], 'the new look where the old one was, the correction still after it');
});

test('Sound and Mirror in one settings change keep a manual trim and share one history entry', async (t) => {
  const root = await project(t);
  await applyModules(root, { clipId: 'host', modules: off });
  await film.changeProjectFilm(root, (value) => {
    value.tracks[0].clips[0].time = [1, 6];
    return { value };
  });
  const before = await film.readProjectFilm(root);
  const history = [], steps = [];
  const result = await applyModules(root, {
    clipId: 'host', updateOnly: true, modules: { sound: { on: false }, mirror: { on: true } },
  }, { progress: e => steps.push(e.step), onHistory: h => history.push(h) });
  const after = await film.readProjectFilm(root);
  assert.equal(result.kept, 'edits');
  assert.deepEqual(after.value.tracks[0].clips[0].time, [1, 6]);
  assert.match(after.value.tracks[0].clips[0].style, /--pc-flip-x:\s*-1/);
  assert.match(after.text, /promptcut-sound" content="off:medium"/);
  assert.deepEqual([...new Set(steps)].sort(), ['look', 'sound']);
  assert.equal(history.length, 1);
  assert.equal(history[0].before.text, before.text);
  assert.equal(history[0].after.text, after.text);
});

test('a caption setting without saved speech never falls through to a recut', async (t) => {
  const root = await project(t, { silent: true });
  await applyModules(root, { clipId: 'host', modules: off });
  const before = await film.readProjectFilm(root);
  const steps = [];
  await assert.rejects(applyModules(root, {
    clipId: 'host', updateOnly: true, modules: { captions: { on: true } },
  }, { progress: e => steps.push(e) }), /New captions/);
  assert.ok(steps.every(step => step.status === 'skipped'), 'no speech analysis or cuts ran');
  assert.equal((await film.readProjectFilm(root)).text, before.text);
});
