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
import { trackFace } from '../edit-vision.mjs';
import { editTimeline, punchPoses } from '../timeline-edits.mjs';
import { applyModules } from '../edit.mjs';
import { hash, timelineCaptionVtt, writeProjectAsset } from '../layers.mjs';
import { loadingAudio } from '../speed-loading.mjs';
import { readAutoCutState, STATE, STORE } from '../state.mjs';
import { cutPlan } from '../planner.mjs';

const exec = promisify(execFile);
const film = await library('film');
// Same bundled portrait used by the Canvas styles picker. FFmpeg moves it across the test shot.
const portrait = fileURLToPath(new URL('./fixtures/portrait.webp', import.meta.url));

async function fixture(t, tracks, stage = { w: 640, h: 360 }) {
  const dir = await mkdtemp(join(tmpdir(), 'promptcut-timeline-edits-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'film.html'), film.filmHtml({ stage, tracks }));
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
  const stop = new AbortController();
  await assert.rejects(editTimeline(dir, 'punch-in', { note: 'Zoom in at every cut' }, {
    signal: stop.signal, progress: () => stop.abort(),
  }), { name: 'AbortError' });
  assert.equal((await read()).rev, original.rev);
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
  const every = await call('punch-in', { note: 'Add zooms to all cuts' });
  assert.deepEqual(every.clips, ['talk-1', 'talk-2', 'talk-3']);
  const all = await read();
  const one = await call('punch-in', { clipId: 'talk-2', note: 'Remove just this zoom' });
  assert.equal(one.removed, 1);
  const left = await read();
  assert.equal(Object.keys(left.doc.keyframes).length, 2);
  for (const i of [0, 1, 3]) assert.deepEqual(left.doc.tracks[0].clips[i], all.doc.tracks[0].clips[i]);
  assert.deepEqual(left.doc.tracks[0].clips[2], original.doc.tracks[0].clips[2]);
  const ambiguous = await invoke('tools/call', { name: 'autocut_punch-in', arguments: { note: 'Remove just this zoom' } });
  assert.equal(ambiguous.isError, true);
  assert.equal((await read()).rev, left.rev);
  assert.equal((await call('punch-in', { clipId: 'talk-1', remove: true, onlyThisClip: true })).removed, 1);
  assert.equal(Object.keys((await read()).doc.keyframes).length, 1);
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

test('cover-fit screen zoom fills the stage while leaving the opening unzoomed', async (t) => {
  const { dir, call, read } = await fixture(t, [{ clips: [{ id: 'screen', src: 'desktop.mp4', time: [0, 10], style: 'object-fit: cover' }] }], { w: 200, h: 360 });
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
    assert.ok(active.left <= 0 && active.top <= 0 && active.right >= 200 && active.bottom >= 360, JSON.stringify(active));
  } finally { await viewer.close(); }
  assert.equal((await call('screen-zoom', { clipId: 'screen' })).revision, next.revision);
});

test('removing screen zoom keeps a manual animation in the same CSS list', async (t) => {
  const name = 'pc-screen-zoom-test';
  const manual = 'my-fade 2s cubic-bezier(.2, .3, .4, 1) both';
  const { dir, env, read } = await fixture(t, [{ clips: [{
    id: 'screen', src: 'desktop.mp4', time: [0, 10],
    style: `object-fit: cover; animation: ${name} 10s ease-in-out both, ${manual}`,
    attrs: { 'data-pc-screen-zoom': JSON.stringify({ name, duration: 10, scale: 1.5 }) },
  }] }]);
  await film.changeProjectFilm(dir, (value) => {
    value.keyframes = { [name]: '0% { scale: 1; } 100% { scale: 1.5; }',
      'my-fade': '0% { opacity: .7; } 100% { opacity: 1; }' };
    return { value };
  });
  const { stdout } = await exec(process.execPath, [PROMPTCUT_BIN, 'screen-zoom', 'Remove the zoom', '--clip-id', 'screen'],
    { cwd: dir, env });
  assert.equal(JSON.parse(stdout).removed, 1);
  const removed = (await read()).doc;
  assert.deepEqual(Object.keys(removed.keyframes), ['my-fade']);
  assert.equal(removed.tracks[0].clips[0].style, `object-fit: cover; animation: ${manual}`);
  assert.deepEqual(removed.tracks[0].clips[0].time, [0, 10]);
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

async function stillVideo(dir, file, seconds, audio = false) {
  await ffmpegRun(['-f', 'lavfi', '-i', `color=c=navy:s=320x180:r=24:d=${seconds}`,
    ...(audio ? ['-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', String(seconds), '-c:a', 'aac'] : []),
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(dir, file)]);
}

test('replaying an explicit timeline range uses the same source bounds and writes identical film bytes', async (t) => {
  const { dir, call, read } = await fixture(t, [{ clips: [{ id: 'installer', src: 'install.mp4', time: [1, 11] }] }]);
  await stillVideo(dir, 'install.mp4', 11);
  const request = { note: 'Speed through the install at 4x', clipId: 'installer', from: 2, to: 6 };
  await call('speed-loading', request);
  const first = await read();
  assert.deepEqual(first.doc.tracks[0].clips.find((clip) => clip.speed === 4).time, [3, 7]);
  await call('speed-loading', request);
  assert.equal((await read()).text, first.text);
  await call('speed-loading', { ...request, rate: 6 });
  assert.deepEqual((await read()).doc.tracks[0].clips.find((clip) => clip.speed === 6).time, [3, 7]);
});

test('attenuated narration protects words and normalization recognizes speech-level energy below the old floor', async (t) => {
  const { dir, call, read } = await fixture(t, [{ clips: [{ id: 'install', src: 'quiet.mp4', time: [0, 12] }] }]);
  await ffmpegRun(['-f', 'lavfi', '-i', 'color=c=navy:s=320x180:r=24:d=12',
    '-f', 'lavfi', '-i', "aevalsrc=if(between(t\\,4\\,7)\\,0.0004*sin(2*PI*190*t)\\,0):s=16000:d=12",
    '-c:v', 'libx264', '-c:a', 'alac', join(dir, 'quiet.mp4')]);
  await writeFile(join(dir, 'quiet.vtt'), 'WEBVTT\n\n00:04.100 --> 00:06.900\nIt is almost ready.\n');
  await call('speed-loading', { note: 'Speed through the install at 4x', minSeconds: 2 });
  const clips = (await read()).doc.tracks[0].clips;
  assert.equal(film.clipSpeed(clips.find((clip) => clip.time[0] <= 4.1 && clip.time[1] >= 6.9)), 1);
  assert.ok(clips.filter((clip) => clip.speed === 4).length >= 2);
  const pcm = new Int16Array(16_000 * 12);
  for (let i = 16_000 * 4; i < 16_000 * 7; i++) pcm[i] = Math.round(12 * Math.sin(i * .11));
  const audio = loadingAudio(pcm);
  assert.ok(audio.hasSignal);
  assert.ok(audio.quiet.some(([a, b]) => a === 0 && b === 4));
  assert.ok(!audio.quiet.some(([a, b]) => a < 5 && b > 6));
});

test('face tracking holds the original person as another grows and eases out after a loss', () => {
  const subject = [.1, .2, .3, .55], moved = [.13, .21, .31, .56], newcomer = [.61, .05, .95, .7];
  const track = trackFace([
    { time: 0, boxes: [subject] },
    { time: .5, boxes: [newcomer, moved] },
    { time: 1, boxes: [newcomer] },
    { time: 1.5, boxes: [newcomer] },
    { time: 2, boxes: [] },
  ]);
  assert.equal(track.length, 2);
  assert.ok(track.every(({ x }) => x < .35));
  /* a still punch-in: the same framing at the start and the end of the piece, never easing back to the wide shot */
  const poses = punchPoses(track, 0, 2.5, 1, 1.18);
  assert.equal(poses.length, 2);
  assert.deepEqual(poses.map(([at, , scale]) => [at, scale]), [[0, 1.18], [2.5, 1.18]]);
  assert.deepEqual(poses[0][1], poses[1][1]);
  assert.ok(poses[0][1].x < .35);
});

const modulesOff = { cuts: { on: false }, captions: { on: false } };

async function seedAnalysis(dir, clipId, update) {
  const current = await film.readProjectFilm(dir);
  const clip = current.value.tracks.flatMap((track) => track.clips).find((item) => item.id === clipId);
  const state = await readAutoCutState(dir, clip);
  update(state.analysis);
  const text = JSON.stringify(state);
  const id = hash(text);
  await writeProjectAsset(dir, `${STORE}/${id}.json`, text);
  await film.changeProjectFilm(dir, (value) => {
    value.tracks.flatMap((track) => track.clips).find((item) => item.id === clipId).attrs[STATE] = id;
    return { value };
  });
}


test('captions enabled after an earlier loading edit use the live downstream clock and Recut preserves it', async (t) => {
  const { dir, call, read } = await fixture(t, [{ clips: [
    { id: 'installer', src: 'install.mp4', time: [0, 10] },
    { id: 'host', src: 'host.mp4', at: 10, time: [0, 4] },
  ] }]);
  await stillVideo(dir, 'install.mp4', 10);
  await stillVideo(dir, 'host.mp4', 4);
  await applyModules(dir, { clipId: 'host', modules: modulesOff });
  await seedAnalysis(dir, 'host', (analysis) => {
    analysis.words = [{ start: .5, end: 1, text: 'Welcome.' }];
  });
  await call('speed-loading', { note: 'Speed through the install at 4x', clipId: 'installer' });
  const enabled = { ...modulesOff, captions: { on: true } };
  const change = await applyModules(dir, { clipId: 'host', modules: enabled });
  assert.equal(readVtt(await readFile(join(dir, change.captions), 'utf8')).cues[0].start, 3);
  await applyModules(dir, { clipId: 'host', modules: enabled });
  const after = (await read()).doc;
  assert.equal(after.tracks.flatMap((track) => track.clips).find((clip) => clip.id === 'host').at, 2.5);
  const rateMapped = timelineCaptionVtt(film, [{ id: 'x', src: 'host.mp4', time: [1, 3], at: 4, speed: 2 }],
    [{ start: 1.5, end: 2, text: 'Next.' }], 0, 4, 'quiet');
  assert.equal(readVtt(rateMapped).cues[0].start, 4.25);
});

test('Auto Cut can recut and replace its own clips with framing or loading edits attached', async (t) => {
  const { dir, call, read } = await fixture(t, [{ clips: [
    { id: 'screen', src: 'desktop.mp4', time: [0, 10] },
    { id: 'installer', src: 'install.mp4', at: 10, time: [0, 10] },
  ] }]);
  await screenFile(dir, 'desktop.mp4');
  await stillVideo(dir, 'install.mp4', 10, true);
  const recut = (clipId, replaceEdits = false) => applyModules(dir, { clipId, modules: modulesOff, replaceEdits });
  await recut('screen');
  await recut('installer');
  await call('screen-zoom', { note: 'Zoom into the menu clicks', clipId: 'screen' });
  const zoom = (await read()).value.keyframes;
  await recut('screen');
  await recut('screen', true);
  assert.deepEqual((await read()).value.keyframes, zoom);
  await seedAnalysis(dir, 'installer', (analysis) => {
    analysis.words = [{ start: .5, end: 1, text: 'Installing.' }, { start: 8, end: 8.5, text: 'Done.' }];
    analysis.plans['tight:plan3'] = { plan: cutPlan(10, [{ start: 3, end: 4, reason: 'pause' }]), verified: true,
      verify: { checked: 0, fixed: 0, restored: 0, remaining_issues: [] } };
  });
  await call('speed-loading', { note: 'Speed through the install at 4x', clipId: 'installer', from: 12, to: 16 });
  const fasterCut = { ...modulesOff, cuts: { on: true, pace: 'tight', retakes: false } };
  await applyModules(dir, { clipId: 'installer', modules: fasterCut, verify: false });
  await applyModules(dir, { clipId: 'installer', modules: fasterCut, verify: false, replaceEdits: true });
  const beforeReplay = await read();
  await call('speed-loading', { note: 'Speed through the install at 4x', clipId: 'installer', from: 12, to: 16 });
  assert.equal((await read()).text, beforeReplay.text);
  const clips = beforeReplay.doc.tracks.flatMap((track) => track.clips);
  assert.deepEqual(clips.filter((clip) => !clip.sound && clip.speed === 4).map((clip) => clip.time), [[2, 3], [4, 6]]);
  assert.deepEqual(clips.filter((clip) => clip.sound && clip.speed === 4).map((clip) => clip.time), [[2, 3], [4, 6]]);
  assert.match(clips.find((clip) => clip.id === 'screen').style, /pc-screen-zoom/);
  await call('speed-loading', { clipId: 'installer', remove: true });
  const restored = (await read()).doc.tracks.flatMap((track) => track.clips);
  assert.deepEqual(restored.filter((item) => film.kindOf(item) === 'video' && item.src === 'install.mp4').map((item) => item.time), [[0, 3], [4, 10]]);
});
