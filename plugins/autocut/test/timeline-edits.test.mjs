import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { readVtt } from 'promptcut/kernel/webvtt';
import { library, PROMPTCUT_BIN } from 'promptcut/plugin-server';
import { ffmpegRun } from '../reel/media.mjs';

const exec = promisify(execFile);
const film = await library('film');
// Same bundled portrait used by the Canvas styles picker. FFmpeg moves it across the test shot.
const portrait = fileURLToPath(new URL('./fixtures/portrait.webp', import.meta.url));

async function fixture(t, tracks) {
  const dir = await mkdtemp(join(tmpdir(), 'promptcut-timeline-edits-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'film.html'), film.filmHtml({ stage: { w: 640, h: 360 }, tracks }));
  const env = { ...process.env, PROMPTCUT_HOME: join(dir, 'home'), PROMPTCUT_SHARED_HOME: join(dir, 'home'),
    PROMPTCUT_LIBRARY: join(dir, 'projects'), PROMPTCUT_EXPORTS: join(dir, 'exports'), PROMPTCUT_SKILLS: join(dir, 'skills') };
  const invoke = async (method, params) => {
    const child = exec(process.execPath, [PROMPTCUT_BIN, 'mcp'], { cwd: dir, env });
    child.child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n');
    const { stdout } = await child;
    const reply = JSON.parse(stdout);
    assert.ok(reply.result, stdout);
    return reply.result;
  };
  const call = async (action, args) => {
    const result = await invoke('tools/call', { name: `autocut_${action}`, arguments: args });
    assert.equal(result.isError, false, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  return { dir, env, invoke, call, read: () => film.readProjectFilm(dir) };
}

test('agent punch-in follows the bundled portrait model across the existing jump cuts and supports lighter zoom and undo', async (t) => {
  const clips = Array.from({ length: 4 }, (_, i) => ({
    id: `talk-${i}`, src: 'talk.mp4', at: i, time: [2 * i, 2 * i + 1], style: 'filter: brightness(1.1)',
  }));
  const { dir, invoke, call, read } = await fixture(t, [{ clips }]);
  await ffmpegRun(['-f', 'lavfi', '-i', 'color=c=dimgray:s=640x360:r=24:d=8', '-loop', '1', '-framerate', '24', '-i', portrait,
    '-filter_complex', "[1:v]scale=220:-2[face];[0:v][face]overlay=x='150+25*t':y=40", '-t', '8',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(dir, 'talk.mp4')]);
  const list = await invoke('tools/list');
  for (const name of ['punch-in', 'screen-zoom', 'speed-loading']) {
    assert.ok(list.tools.some((tool) => tool.name === `autocut_${name}` && tool.inputSchema.properties.note));
  }
  const original = await read();
  const first = await call('punch-in', { note: 'Punch in on my face at the jump cuts', clipId: 'talk-0' });
  assert.deepEqual(first.clips, ['talk-1', 'talk-3']);
  const punched = await read();
  assert.equal(Object.keys(punched.doc.keyframes).length, 2);
  assert.equal(new Set(Object.values(punched.doc.keyframes)).size, 2);
  const softer = await call('punch-in', { note: 'Less zoom', clipId: 'talk-0' });
  assert.equal(softer.scale, 1.12);
  assert.equal((await call('punch-in', { clipId: 'talk-0' })).revision, softer.revision);
  assert.match((await read()).value.tracks[0].clips[1].style, /brightness\(1.1\)/);
  await call('punch-in', { note: 'Remove the punch-ins', clipId: 'talk-0' });
  assert.deepEqual((await read()).doc, original.doc);
  await film.restoreProjectFilmText(dir, (await read()).rev, punched.text);
  assert.equal((await read()).text, punched.text);
});

async function screenFile(dir, name, { audio = false, seconds = 10 } = {}) {
  await ffmpegRun(['-f', 'lavfi', '-i', `color=c=0x24344a:s=640x360:r=24:d=${seconds}`,
    '-f', 'lavfi', '-i', `color=c=0xe1e7ff:s=42x28:r=24:d=${seconds}`,
    ...(audio ? ['-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono'] : []),
    '-filter_complex', "[0:v]drawgrid=w=96:h=48:t=2:c=0x4d607c[desktop];[desktop][1:v]overlay=x='445+17*sin(14*t)':y='125+11*cos(12*t)':enable='lt(t,2)+between(t,7,9.5)'[screen]",
    '-map', '[screen]', ...(audio ? ['-map', '2:a', '-c:a', 'aac'] : []),
    '-t', String(seconds), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(dir, name)]);
}

test('screen zoom localizes right-side activity, eases back out, and can leave the opening alone', async (t) => {
  const { dir, env, call, read } = await fixture(t, [{ clips: [{ id: 'screen', src: 'desktop.mp4', time: [0, 10] }] }]);
  await screenFile(dir, 'desktop.mp4');
  const first = await call('screen-zoom', { note: "Zoom into what I'm doing on screen" });
  assert.deepEqual(first.clips, ['screen']);
  const next = await call('screen-zoom', { note: 'Zoom less, no zoom on the first part', clipId: 'screen', from: 4 });
  assert.equal(next.scale, 1.35);
  const { doc } = await read();
  const [frames] = Object.values(doc.keyframes);
  assert.match(frames, /^0% \{ translate: 0px 0px; scale: 1;/);
  const zoomed = [...frames.matchAll(/([\d.]+)% \{ translate: (-[\d.]+)px [^;]+; scale: 1\.35;/g)];
  assert.ok(zoomed.length >= 2);
  assert.ok(zoomed.every((m) => Number(m[1]) >= 40), frames);
  assert.match(doc.tracks[0].clips[0].style, /ease-in-out/);
  const viewer = await (await film.drawing()).open(dir);
  try {
    const at = async (seconds) => {
      await viewer.film.seek(seconds);
      return viewer.film.page.evaluate(() => {
        const video = document.querySelector('#screen');
        const { left, top, right, bottom } = video.getBoundingClientRect();
        return { scale: getComputedStyle(video).scale, left, top, right, bottom };
      });
    };
    assert.equal((await at(1)).scale, '1');
    const active = await at(Number(zoomed[0][1]) / 10 + .02);
    assert.ok(Number(active.scale) > 1.25, JSON.stringify(active));
    assert.ok(active.left <= 0 && active.top <= 0 && active.right >= 640 && active.bottom >= 360, JSON.stringify(active));
  } finally { await viewer.close(); }
  assert.equal((await call('screen-zoom', { clipId: 'screen' })).revision, next.revision);
  const { stdout } = await exec(process.execPath, [PROMPTCUT_BIN, 'screen-zoom', 'Remove the zoom', '--clip-id', 'screen'],
    { cwd: dir, env });
  assert.equal(JSON.parse(stdout).removed, 1);
  assert.equal((await read()).doc.keyframes, undefined);
});

test('speed through the install keeps timed words at 1× and shifts later clips and captions once', async (t) => {
  const caption = 'WEBVTT\n\n00:07.200 --> 00:08.500\nDone <00:07.700>now.\n';
  const { dir, call, read } = await fixture(t, [{ clips: [
    { id: 'screen', src: 'setup.mp4', time: [0, 10], style: 'filter: contrast(1.1)' },
    { id: 'outro', src: 'setup.mp4', at: 10, time: [8, 10] },
  ] }, { clips: [], captions: { src: 'captions.vtt', kind: 'captions' } }]);
  await screenFile(dir, 'setup.mp4', { audio: true });
  await writeFile(join(dir, 'setup.vtt'), 'WEBVTT\n\n00:02.500 --> 00:03.500\nWait for this step.\n\n00:07.200 --> 00:08.500\nDone now.\n');
  await writeFile(join(dir, 'captions.vtt'), caption);
  const original = await read();
  const first = await call('speed-loading', { note: 'Speed through the install at 4x', clipId: 'screen', minSeconds: 2 });
  assert.ok(first.secondsSaved > 2, JSON.stringify(first));
  let live = await read();
  const sped = live.doc.tracks[0].clips.find((clip) => clip.speed === 4);
  assert.ok(sped.time[0] >= 3.75 && sped.time[1] <= 7, JSON.stringify(sped));
  const spoken = live.doc.tracks[0].clips.find((clip) => clip.time[0] <= 2.5 && clip.time[1] >= 3.5);
  assert.equal(film.clipSpeed(spoken), 1);
  assert.equal(spoken.style, 'filter: contrast(1.1)');
  assert.equal(live.doc.tracks[0].clips.at(-1).at, Number((10 - first.secondsSaved).toFixed(3)));
  const captions = await readFile(join(dir, live.doc.tracks[1].captions.src), 'utf8');
  assert.equal(readVtt(captions).cues[0].start, Number((7.2 - first.secondsSaved).toFixed(3)));
  assert.notEqual(captions, caption);
  assert.equal((await call('speed-loading', { clipId: 'screen' })).revision, first.revision);
  await film.changeProjectFilm(dir, (value) => {
    value.tracks[0].clips.find((clip) => clip.id === 'outro').style = 'filter: saturate(.5)';
    return { value };
  });
  const changed = await call('speed-loading', { note: 'Speed up the boring loading parts at 8x' });
  assert.ok(changed.secondsSaved > first.secondsSaved);
  await call('speed-loading', { note: 'Put the loading part back to normal speed' });
  live = await read();
  original.doc.tracks[0].clips.find((clip) => clip.id === 'outro').style = 'filter: saturate(.5)';
  assert.deepEqual(live.doc, original.doc);
  assert.equal(await readFile(join(dir, 'captions.vtt'), 'utf8'), caption);
});
