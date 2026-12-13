import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { cuePlain, readVtt } from 'promptcut/kernel/webvtt';

const exec = promisify(execFile);
const ready = process.platform === 'darwin' && existsSync(process.env.PROMPTCUT_WHISPER_MODEL ??
  join(homedir(), '.cache/whisper-cpp/ggml-large-v3-turbo.bin')) &&
  ['say', 'ffmpeg', 'ffprobe', 'whisper-cli'].every((bin) => !spawnSync('which', [bin], { stdio: 'ignore' }).status);

test('macOS speech → CLI → verified timeline → reversible Studio modules and progress', {
  skip: !ready && 'Requires macOS say, ffmpeg and whisper-cli with a local model',
}, async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'promptcut-integration-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const agent = join(tmp, 'agent');
  await writeFile(agent, `#!/bin/sh\ncat >/dev/null\necho '{"result":"[]"}'\n`, { mode: 0o700 });
  Object.assign(process.env, {
    PROMPTCUT_CLAUDE: agent,
    PROMPTCUT_HOME: join(tmp, 'home'), PROMPTCUT_SHARED_HOME: join(tmp, 'home'),
    PROMPTCUT_LIBRARY: join(tmp, 'projects'), PROMPTCUT_EXPORTS: join(tmp, 'exports'),
    PROMPTCUT_SKILLS: join(tmp, 'skills'),
  });
  const { PROMPTCUT_BIN, library, openProject } = await import('promptcut/plugin-server');
  const { startStudio } = await import('promptcut/server');
  const filmApi = await library('film');
  const media = join(tmp, 'speech.mp4');
  const wav = join(tmp, 'speech.aiff');
  await exec('say', ['-v', 'Samantha', '-r', '145', '-o', wav,
    'Good morning. [[slnc 350]] Um. [[slnc 350]] So the thing is that [[slnc 850]] so the thing is that the yellow umbrella is outside. [[slnc 800]] We can get it before the storm.']);
  await exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=royalblue:s=320x180:r=30',
    '-i', wav, '-shortest', '-c:v', 'libx264', '-c:a', 'aac', media]);
  const cube = join(tmp, 'look.cube');
  await writeFile(cube, 'LUT_1D_SIZE 2\n0.1 0.1 0.1\n0.9 0.9 0.9\n');
  const originalBytes = await readFile(media);

  const { stdout } = await exec(process.execPath, [PROMPTCUT_BIN, 'autocut', media, '--pace', 'tight', '--captions', 'quiet',
    '--mirror', '--look', cube], { cwd: tmp });
  const result = JSON.parse(stdout);
  assert.ok(result.duration_after < result.duration_before);
  assert.ok(result.removed.some((cut) => cut.reason.includes('filler')), JSON.stringify(result));
  assert.ok(result.verify.checked > 0);
  assert.deepEqual(result.verify.remaining_issues, []);
  const root = result.project;
  const { doc, text } = await filmApi.readProjectFilm(root);
  const caption = readVtt(await readFile(join(root, result.captions), 'utf8'));
  const pictures = doc.tracks.flatMap((track) => track.clips).filter((clip) => filmApi.kindOf(clip) === 'video');
  const sounds = doc.tracks.flatMap((track) => track.clips).filter((clip) => filmApi.kindOf(clip) === 'sound');
  // Removing silence at either edge shortens the take without splitting it.
  // Check the precise retained ranges on both tracks, including edge trims.
  const spans = [];
  let cursor = 0;
  for (const cut of result.removed) {
    if (cut.start > cursor) spans.push([cursor, cut.start]);
    cursor = cut.end;
  }
  if (cursor < result.duration_before) spans.push([cursor, result.duration_before]);
  assert.deepEqual(pictures.map((clip) => clip.time), spans);
  assert.deepEqual(sounds.map((clip) => clip.time), spans);
  assert.ok(pictures.every((clip) => clip.time?.length === 2 && clip.src === result.source && clip.volume === 0));
  assert.equal(sounds.length, pictures.length);
  assert.deepEqual(filmApi.clipFade(sounds[1]), [0.015, sounds.length > 2 ? 0.015 : 0]);
  assert.match(text, /--pc-flip-x: -1/);
  assert.match(text, /--pc-lut: url\(looks\/in-rec709.ctf\) url\(looks\/autocut-\w+.cube\) url\(looks\/out-rec709.ctf\)/);
  assert.ok(caption.cues.length > 2);
  const words = caption.cues.map((cue) => cuePlain(cue.text)).join(' ');
  assert.match(words, /yellow umbrella/i);
  assert.doesNotMatch(words, /\bum\b/i);

  const project = await openProject(root);
  const studio = await startStudio({ port: 0, openBrowser: () => {} });
  t.after(() => studio.close());
  const path = `/api/plugins/autocut/projects/${encodeURIComponent(project.id)}`;
  const api = async (endpoint, method = 'GET', body, status = 200) => {
    const response = await fetch(studio.origin + (endpoint.startsWith('/api/') ? endpoint : path + endpoint), { method,
      headers: { 'x-studio-key': studio.key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
  const ws = new WebSocket(studio.origin.replace(/^http/, 'ws') + `/api/projects/${encodeURIComponent(project.id)}/events`,
    { headers: { 'x-studio-key': studio.key } });
  t.after(() => ws.close());
  const events = [];
  ws.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data);
    if (event.type === 'plugin' && event.plugin === 'autocut') events.push(event.data);
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const selection = { clipId: result.clipId };
  assert.deepEqual((await api('/modules')).modules, result.modules);
  const unchanged = await api('/apply', 'POST', { ...selection, requestId: 'same' });
  assert.equal(unchanged.revision, result.revision);
  const planned = await api('/plan', 'POST', { ...selection, requestId: 'read-only' });
  assert.equal(planned.seconds_saved, result.seconds_saved);
  const verified = await api('/verify', 'POST', { ...selection, requestId: 'recheck' });
  assert.equal(verified.verify.checked, result.removed.length);
  assert.deepEqual(verified.verify.remaining_issues, []);
  assert.equal((await filmApi.readProjectFilm(root)).text, text);
  await api('/apply', 'POST', { ...selection, requestId: 'missing-look',
    modules: { look: { on: true, path: 'looks/missing.cube' } } }, 404);
  assert.ok(!events.some((event) => event.requestId === 'missing-look' && event.step === 'transcribe'));
  const stepEvent = new Promise((resolve) => {
    const onStep = ({ data }) => {
      const event = JSON.parse(data);
      if (event.type !== 'plugin' || event.plugin !== 'autocut' || event.data.type !== 'edit-step') return;
      ws.removeEventListener('message', onStep);
      resolve(event.data.token);
    };
    ws.addEventListener('message', onStep);
  });
  const bold = await api('/modules', 'PUT', { ...selection, requestId: 'bold', modules: {
    captions: { style: 'bold' }, look: { strength: 35 }, broll: { on: true, amount: 'lots', sources: ['folder'] },
  } });
  assert.equal(bold.modules.look.strength, 35);
  assert.match(await readFile(join(root, bold.captions), 'utf8'), /<c\.key>[A-Z]/);
  assert.match(await readFile(join(root, bold.captions), 'utf8'), /::cue\(\.key\) \{ color: #ffe34d;/);

  const token = await stepEvent;
  assert.equal(events.filter((event) => event.type === 'edit-step').length, 1);
  const boldText = (await filmApi.readProjectFilm(root)).text;
  const pointer = boldText.match(/data-promptcut-state="([0-9a-f]+)"/)[1];
  const history = `/api/projects/${encodeURIComponent(project.id)}/history`;
  const { commit } = await api(history + '/save', 'POST', { message: 'With Auto Cut state' });
  const { files } = await api(history + '/versions/' + commit);
  assert.ok(files.some(({ path }) => path === `.autocut/${pointer}.json`));
  assert.equal((await api('/history-step', 'POST', { token, direction: 'undo' })).revision, result.revision);
  assert.equal((await filmApi.readProjectFilm(root)).text, text);
  assert.equal((await api('/history-step', 'POST', { token, direction: 'redo' })).revision, bold.revision);
  assert.equal((await filmApi.readProjectFilm(root)).text, boldText);

  const track = doc.tracks.findIndex((row) => row.clips.some((clip) => clip.id === result.clipId));
  const flags = (value) => ['hidden', 'muted'].map((field) => ({ op: 'track', track, field, value }));
  await filmApi.editProjectFilm(root, bold.revision, flags(true));
  const hidden = await filmApi.readProjectFilm(root);
  assert.ok(hidden.doc.tracks.filter((row) => row.attrs?.['data-promptcut-owner']).every((row) => row.hidden && row.muted));
  assert.ok(hidden.value.tracks.filter((row) => row.attrs?.['data-promptcut-owner']).every((row) => !row.hidden && !row.muted));
  await filmApi.editProjectFilm(root, hidden.rev, flags(false));
  const shown = (await filmApi.readProjectFilm(root)).doc;
  assert.ok(shown.tracks.filter((row) => row.attrs?.['data-promptcut-owner']).every((row) => !row.hidden && !row.muted));

  const restored = await api('/modules', 'PUT', { ...selection, requestId: 'off', modules: {
    cuts: { on: false }, captions: { on: false }, mirror: { on: false }, look: { on: false },
  } });
  assert.equal(restored.duration_after, restored.duration_before);
  const reverted = await filmApi.readProjectFilm(root);
  assert.equal(reverted.doc.tracks.length, 1);
  assert.equal(reverted.doc.tracks[0].clips.length, 1);
  assert.equal(reverted.doc.tracks[0].clips[0].time, undefined);
  assert.doesNotMatch(reverted.text, /--pc-flip-x|--pc-lut|<audio|<track/);
  assert.deepEqual(restored.modules.broll, { on: true, amount: 'lots', sources: ['folder'] });
  const backOn = await api('/modules', 'PUT', { ...selection, requestId: 'back-on', modules: { cuts: { on: true }, captions: { on: true } } });
  assert.deepEqual(backOn.removed, result.removed);
  assert.equal(backOn.captions, bold.captions);
  const boxed = await api('/modules', 'PUT', { ...selection, modules: { captions: { style: 'boxed' } } });
  const boxedVtt = await readFile(join(root, boxed.captions), 'utf8');
  assert.match(boxedVtt, /background-color: rgba\(18, 18, 18, .91\)/);
  assert.doesNotMatch(boxedVtt, /padding|border-radius/);
  assert.ok(events.some((event) => event.requestId === 'bold' && event.step === 'look' && event.status === 'done'));
  assert.ok(events.some((event) => event.requestId === 'same' && event.step === 'verify' && event.reason === 'cached'));
  await filmApi.changeProjectFilm(root, (value) => {
    value.tracks.push({ clips: [{ id: 'fresh-trim', src: result.source, at: 0, time: [0.1, 9.5] }] });
    return { value };
  });
  await api('/plan', 'POST', { clipId: 'fresh-trim', requestId: 'cold-plan' });
  const timed = await api('/apply', 'POST', { clipId: 'fresh-trim', requestId: 'warm-apply' });
  assert.equal(timed.clipId, 'fresh-trim');
  assert.ok(events.some((event) => event.requestId === 'cold-plan' && event.step === 'transcribe' && event.status === 'done'));
  assert.ok(events.some((event) => event.requestId === 'cold-plan' && event.step === 'retakes' && event.status === 'done'));
  assert.ok(events.some((event) => event.requestId === 'warm-apply' && event.step === 'retakes' && event.reason === 'cached'));
  const noRetakes = await api('/modules', 'PUT', {
    clipId: 'fresh-trim', requestId: 'disable-retakes', modules: { cuts: { retakes: false } },
  });
  assert.equal(noRetakes.modules.cuts.retakes, false);
  assert.ok(events.some((event) => event.requestId === 'disable-retakes' && event.step === 'retakes' && event.reason === 'disabled'));
  assert.ok(events.some((event) => event.requestId === 'disable-retakes' && event.step === 'plan' && event.status === 'done'));
  assert.ok(events.some((event) => event.requestId === 'warm-apply' && event.step === 'transcribe' && event.reason === 'cached'));
  const overlays = await api('/modules', 'PUT', { ...selection, modules: { broll: { on: true, sources: ['generated'], amount: 'lots' } } });
  assert.ok(overlays.broll.length);
  const user = { id: 'user-overlay', src: result.source, time: [0, 1], at: 30 };
  await filmApi.changeProjectFilm(root, (value) => {
    const row = value.tracks.find((row) => row.attrs?.['data-promptcut-broll-owner'] === result.clipId);
    const copy = { ...row.clips[0], id: 'user-copied-overlay', at: 32 };
    row.clips.push(user, copy);
    return { value };
  });
  const again = await api('/modules', 'PUT', { ...selection, modules: { broll: { amount: 'few' } } });
  assert.ok(again.broll.length);
  const off = await api('/modules', 'PUT', { ...selection, modules: { broll: { on: false } } });
  assert.deepEqual(off.broll, []);
  const afterOff = (await filmApi.readProjectFilm(root)).value;
  const kept = afterOff.tracks.find((row) => row.attrs?.['data-promptcut-broll-owner'] === result.clipId).clips;
  assert.deepEqual(kept.map(({ id }) => id), ['user-overlay', 'user-copied-overlay']);
  assert.deepEqual(kept[0], user);
  const cut = result.removed.find(({ reason }) => reason.includes('filler'));
  const restoredCut = await api('/modules', 'PUT', { ...selection, modules: { cuts: { keep: [cut.start] } } });
  assert.deepEqual(restoredCut.modules.cuts.keep, [[cut.start, cut.end]]);
  assert.deepEqual(restoredCut.restored_cuts, [cut]);
  const repaced = await api('/modules', 'PUT', { ...selection, modules: { cuts: { pace: 'loose' } } });
  assert.deepEqual(repaced.modules.cuts.keep, [[cut.start, cut.end]]);
  assert.deepEqual((await api('/modules?' + new URLSearchParams(selection))).modules.cuts.keep, repaced.modules.cuts.keep);
  assert.deepEqual(await readFile(media), originalBytes);
});
