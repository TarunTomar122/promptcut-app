import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { promisify } from 'node:util';
import { after, test } from 'node:test';
import { chainOf } from 'promptcut/color';
import { library } from 'promptcut/plugin-server';
import { placeSource } from '../edit.mjs';

const scratch = await mkdtemp(join(tmpdir(), 'autocut-preview-tests-'));
const previousTemp = process.env.TMPDIR;
process.env.TMPDIR = scratch;
after(async () => {
  if (previousTemp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previousTemp;
  await rm(scratch, { recursive: true, force: true });
});

const exec = promisify(execFile);
const film = await library('film');
const source = 'footage.mp4';
const cube = 'LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n';
const disabled = { cuts: { on: false }, captions: { on: false } };

async function fixture(t, tracks = [{ clips: [{ id: 'clip', src: source }] }], footage = false) {
  const root = await mkdtemp(join(tmpdir(), 'autocut-preview-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'film.html'), film.filmHtml({ stage: { w: 360, h: 640 }, tracks }));
  if (footage) await exec('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=6',
    '-c:v', 'libx264', join(root, source)]);
  return root;
}

async function api(root, onEvent) {
  const { default: routes } = await import('../server.mjs');
  const events = [];
  const endpoints = routes({
    project: async () => ({ path: root }),
    emit: (_root, event) => { events.push(event); onEvent?.(event); },
  });
  const call = (method, endpoint, body, query, res = new EventEmitter()) => endpoints[`${method} /projects/:id/${endpoint}`]({
    params: { id: 'project' }, url: new URL('http://localhost/?' + new URLSearchParams(query)), res,
    req: [Buffer.from(JSON.stringify(body ?? {}))],
  });
  return { events, call };
}

const clipStyle = async (root) => (await film.readProjectFilm(root)).value.tracks[0].clips[0].style;
async function inspectorStyle(root, style) {
  const { rev } = await film.readProjectFilm(root);
  await film.editProjectFilm(root, rev, [{ op: 'props', edits: [{ clip: 'clip', prop: 'style', value: style }] }]);
}

test('preview mirror can be undone and redone, and turning it off keeps an inspector edit', async (t) => {
  const root = await fixture(t);
  const { call, events } = await api(root);
  const before = await film.readProjectFilm(root);
  const shown = await call('POST', 'preview', { mirror: { on: true } });
  const { token } = events.find(({ type }) => type === 'edit-step');
  assert.match(await clipStyle(root), /--pc-flip-x: -1/);
  assert.equal((await call('POST', 'history-step', { token, direction: 'undo' })).revision, before.rev);
  assert.equal(await clipStyle(root), undefined);
  assert.equal((await call('POST', 'history-step', { token, direction: 'redo' })).revision, shown.revision);
  assert.match(await clipStyle(root), /--pc-flip-x: -1/);
  assert.equal((await call('POST', 'preview', { mirror: { on: true } })).revision, shown.revision);
  assert.equal(events.filter(({ type }) => type === 'edit-step').length, 1);
  await inspectorStyle(root, '--pc-flip-x: -1; opacity: 0.5');
  await call('POST', 'preview', { mirror: { on: false } });
  assert.equal(await clipStyle(root), 'opacity: 0.5');
});

test('Apply preserves an inspector edit and applies a previewed look once', async (t) => {
  const root = await fixture(t, undefined, true);
  const { call } = await api(root);
  await mkdir(join(root, 'looks', 'luts'), { recursive: true });
  const path = 'looks/luts/example.cube';
  await writeFile(join(root, path), cube);
  const look = { on: true, path, strength: 100 };
  await call('POST', 'preview', { look });
  const style = await clipStyle(root);
  const [layer] = chainOf(style);
  assert.match(layer, /^looks\/luts\/autocut-/);
  const ownLayer = 'looks/luts/manual.cube';
  await writeFile(join(root, ownLayer), cube);
  await inspectorStyle(root, `${style} url(${ownLayer}); opacity: 0.5`);
  await call('POST', 'apply', { modules: { ...disabled, look } });
  const applied = await clipStyle(root);
  assert.match(applied, /opacity: 0.5/);
  assert.deepEqual(chainOf(applied), [ownLayer, layer]);
});


test('Sound can switch off after a timeline edit without re-cutting and stays off after dialogue is removed', async (t) => {
  const root = await fixture(t, undefined, true);
  const { call } = await api(root);
  await call('POST', 'apply', { modules: disabled });
  const initial = await film.readProjectFilm(root);
  const changed = await film.editProjectFilm(root, initial.rev, [{ op: 'set', clip: 'clip', field: 'volume', value: 0.42 }]);
  const off = await call('POST', 'apply', { modules: { sound: { on: false } } });
  assert.equal(off.modules.sound.on, false);
  const after = await film.readProjectFilm(root);
  assert.deepEqual(after.value, changed.value);
  await film.editProjectFilm(root, after.rev, [{ op: 'remove', clip: 'clip' }]);
  const empty = await film.readProjectFilm(root);
  assert.match(empty.text, /<meta name="promptcut-sound" content="off:medium">/);
  assert.deepEqual(await call('POST', 'live-sound', {}), { changed: false });
});

test('an existing preview snapshot drops legacy preview effects and preserves inspector edits', async (t) => {
  const root = await fixture(t, [{ clips: [{
    id: 'clip', src: source, attrs: { 'data-promptcut-preview-base': 'opacity: 0.9' },
    style: '--pc-flip-x: -1; opacity: 0.5; --pc-lut: url(looks/in-rec709.ctf) url(looks/autocut-aaaaaaaaaaaaaaaaaaaaaaaa.cube) url(looks/out-rec709.ctf)',
  }] }]);
  const { call } = await api(root);
  await call('POST', 'preview', {});
  assert.equal(await clipStyle(root), 'opacity: 0.5');
});

test('placing footage keeps the named and locked tracks, stage, and film styles', async (t) => {
  const root = await fixture(t, [
    { clips: [], locked: true, attrs: { title: 'Locked' } },
    { clips: [], attrs: { title: 'Footage', 'data-section': 'edit' } },
    { clips: [], attrs: { title: 'Spare' } },
  ], true);
  const { text } = await film.readProjectFilm(root);
  await writeFile(join(root, 'film.html'), text.replace('</head>', '<style>@keyframes fade { to { opacity: 0; } }</style>\n</head>'));
  const before = (await film.readProjectFilm(root)).value;
  assert.ok(await placeSource(root, source));
  const after = (await film.readProjectFilm(root)).value;
  assert.deepEqual(after.stage, before.stage);
  assert.deepEqual(after.keyframes, before.keyframes);
  assert.ok(Object.keys(after.keyframes).length);
  assert.deepEqual(after.tracks.map(({ attrs, locked }) => ({ attrs, locked })),
    before.tracks.map(({ attrs, locked }) => ({ attrs, locked })));
  assert.deepEqual(after.tracks.map(({ clips }) => clips.map(({ src }) => src)), [[], [source], []]);
  assert.equal(await placeSource(root, source), false);
});

test('a film without an explicit stage takes the source dimensions', async (t) => {
  const root = await fixture(t, [{ clips: [], attrs: { title: 'Footage' } }], true);
  const { text } = await film.readProjectFilm(root);
  await writeFile(join(root, 'film.html'), text.replace(/<meta name="viewport"[^>]*>\n/, ''));
  assert.ok(await placeSource(root, source));
  const { value } = await film.readProjectFilm(root);
  assert.deepEqual(value.stage, { w: 160, h: 90 });
});

test('film writes serialize and previews during Apply return a busy conflict', async (t) => {
  const root = await fixture(t, undefined, true);
  let latePreview;
  const { call, events } = await api(root, (event) => {
    if (!latePreview && event.type === 'progress' && event.requestId === 'apply') {
      latePreview = assert.rejects(call('POST', 'preview', { mirror: { on: false } }),
        { status: 409, message: /already working.*previewing/ });
    }
  });
  const first = call('POST', 'preview', { mirror: { on: true } });
  const applied = call('POST', 'apply', { requestId: 'apply', modules: disabled });
  await first;
  assert.equal((await applied).clipId, 'clip');
  assert.ok(latePreview);
  await latePreview;
  assert.equal(events[0].type, 'edit-step');
  assert.ok(events.some(({ type, requestId, operation, status }) =>
    type === 'run' && requestId === 'apply' && operation === 'apply' && status === 'done'));
  const updated = await call('PUT', 'modules', { requestId: 'change', modules: { mirror: { on: true } } });
  assert.equal(updated.modules.mirror.on, true);
  assert.ok(events.some(({ type, requestId, operation }) => type === 'run' && requestId === 'change' && operation === 'modules'));
});

test('Start reports its background operation and holds the write gate through completion', async (t) => {
  const root = await fixture(t, [{ clips: [], attrs: { title: 'Footage' } }], true);
  const done = Promise.withResolvers();
  const { call, events } = await api(root, (event) => {
    if (event.type === 'run' && event.requestId === 'start') done.resolve(event);
  });
  assert.deepEqual(await call('POST', 'start', { source, requestId: 'start', modules: disabled }), { requestId: 'start' });
  const during = await call('GET', 'modules');
  assert.deepEqual(during.running, { requestId: 'start', operation: 'apply', startedAt: during.running.startedAt, steps: during.running.steps, length: null });
  assert.ok(Number.isFinite(during.running.startedAt));
  assert.equal((await film.readProjectFilm(root)).value.tracks[0].clips[0].src, source);
  await assert.rejects(call('POST', 'preview', { mirror: { on: true } }), { status: 409, message: /already working/ });
  assert.deepEqual(await done.promise, { type: 'run', requestId: 'start', operation: 'apply', status: 'done' });
  assert.ok(events.filter(({ type }) => type === 'progress').every(({ operation }) => operation === 'apply'));
  const after = await call('GET', 'modules');
  assert.equal(after.running, null);
  assert.equal(after.lastRun.operation, 'apply');
  /* nothing going on: nothing to stop */
  assert.deepEqual(await call('POST', 'stop', {}), { stopped: false });
});

test('read-only plan and verify progress identifies its operation without opening an edit run', async (t) => {
  const root = await fixture(t, undefined, true);
  const { call, events } = await api(root);
  const before = await film.readProjectFilm(root);
  for (const operation of ['plan', 'verify']) {
    await call('POST', operation, { requestId: operation, clipId: 'clip' });
    const progress = events.filter(({ requestId }) => requestId === operation);
    assert.ok(progress.length);
    assert.ok(progress.every((event) => event.type === 'progress' && event.operation === operation));
  }
  assert.equal((await call('GET', 'modules')).lastRun, null);
  assert.equal((await film.readProjectFilm(root)).rev, before.rev);
});

test('look stills and hover clips respect two trims of the same file and handle a quoted LUT path', async (t) => {
  const root = await fixture(t, [{ clips: [{ id: 'first', src: source, time: [1, 3] },
    { id: 'second', src: source, at: 2, time: [3, 4] }] }], true);
  const lib = join(root, "a:b's library");
  await mkdir(join(lib, 'luts'), { recursive: true });
  await writeFile(join(lib, 'index.json'), JSON.stringify({ items: [{ id: 'luts/golden-room', kind: 'look', lut: 'luts/golden-room.cube' }] }));
  await writeFile(join(lib, 'luts', 'golden-room.cube'), cube);
  const old = process.env.PROMPTCUT_BUILT_IN_LIBRARY;
  process.env.PROMPTCUT_BUILT_IN_LIBRARY = lib;
  t.after(() => { if (old === undefined) delete process.env.PROMPTCUT_BUILT_IN_LIBRARY; else process.env.PROMPTCUT_BUILT_IN_LIBRARY = old; });
  const { call } = await api(root);
  const still = (clipId, t) => call('GET', 'look-previews', null, { clipId, ...(t === undefined ? {} : { t }) });
  const [first, second] = await Promise.all([still('first'), still('second')]);
  assert.equal(first.at, 1.6);
  assert.equal(second.at, 3.3);
  assert.match(first.stills['golden-room'], /^data:image\/jpeg;base64,/);
  assert.notEqual(first.stills.original, second.stills.original);
  assert.equal((await still('first', -10)).at, 1);
  assert.equal((await still('second', 100)).at, 3.8);
  const durations = [];
  for (const [clipId, at] of [['first', 1.6], ['second', 3.3]]) {
    const chunks = [];
    const res = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
    res.writeHead = (status, headers) => {
      assert.equal(status, 200);
      assert.equal(headers['content-type'], 'video/mp4');
    };
    await call('GET', 'look-clip', null, { clipId, t: at, look: 'golden-room' }, res);
    const path = join(root, `${clipId}.mp4`);
    await writeFile(path, Buffer.concat(chunks));
    const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path]);
    durations.push(Number(stdout));
  }
  assert.deepEqual(durations, [1.4, 0.7]);
});

test('look cache deduplicates pending encodes, caps workers, evicts least recently used entries and cleans failures', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'autocut-cache-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { makePreviewCache } = await import('../server.mjs');
  const cache = makePreviewCache(dir, 2);
  const twoStarted = Promise.withResolvers(), release = Promise.withResolvers();
  let active = 0, peak = 0;
  const renders = [];
  const get = (name) => cache(name, async (out) => {
    peak = Math.max(peak, ++active);
    renders.push(name);
    if (renders.length === 2) twoStarted.resolve();
    await release.promise;
    await writeFile(out, name);
    active--;
  }, (out) => readFile(out, 'utf8'));
  const requests = ['one.jpg', 'one.jpg', 'two.jpg', 'three.jpg'].map(get);
  await twoStarted.promise;
  assert.deepEqual([...renders].sort(), ['one.jpg', 'two.jpg']);
  release.resolve();
  assert.deepEqual(await Promise.all(requests), ['one.jpg', 'one.jpg', 'two.jpg', 'three.jpg']);
  assert.equal(peak, 2);
  assert.deepEqual([...renders].sort(), ['one.jpg', 'three.jpg', 'two.jpg']);
  assert.deepEqual((await readdir(dir)).sort(), ['three.jpg', 'two.jpg']);
  await get('two.jpg');
  await get('four.jpg');
  assert.deepEqual((await readdir(dir)).sort(), ['four.jpg', 'two.jpg']);
  await assert.rejects(cache('broken.jpg', async (out) => {
    await writeFile(out, 'incomplete');
    throw new Error('encoding failed');
  }, readFile), /encoding failed/);
  assert.deepEqual((await readdir(dir)).sort(), ['four.jpg', 'two.jpg']);
  assert.equal(await get('broken.jpg'), 'broken.jpg');
});

test('an ordinary timeline edit does not opt into Sound, an explicitly enabled project still balances', async t => {
  const root = await fixture(t);
  await exec('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=160x90:r=30:d=3',
    '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:d=3',
    '-af', 'volume=0.05', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', join(root, source)]);
  const { call, events } = await api(root);
  const path = join(root, 'film.html');
  const text = await readFile(path, 'utf8');
  assert.deepEqual(await call('POST', 'live-sound', {}), { changed: false });
  assert.equal(await readFile(path, 'utf8'), text);
  assert.deepEqual(events, []);
  const { withSoundSetting } = await import('../sound.mjs');
  await writeFile(path, withSoundSetting(film, text, { on: true, music: 'medium' }));
  const enabled = await readFile(path, 'utf8');
  assert.deepEqual(await call('POST', 'live-sound', { revision: 'older-film' }), { changed: false });
  assert.equal(await readFile(path, 'utf8'), enabled);
  assert.deepEqual(events, []);
  const revision = (await film.readProjectFilm(root)).rev;
  const result = await call('POST', 'live-sound', { revision });
  const mixed = await film.readProjectFilm(root);
  assert.notEqual(mixed.rev, revision);
  assert.deepEqual(result, { changed: true, revision: mixed.rev });
  assert.ok(events.some(e => e.operation === 'sound' && e.status === 'running'));
  assert.equal(events.filter(e => e.label === 'Balance sound').length, 1);
  assert.deepEqual(await call('POST', 'live-sound', {}), { changed: false });
});

test('a look put on a cut never balances its sound behind it, even a project never balanced here: its Undo is the last step', async (t) => {
  const root = await fixture(t);
  /* a take with a voice in it (a tone where words would be) */
  await exec('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=6', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:d=6',
    '-af', 'volume=0.05', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', join(root, source)]);
  await mkdir(join(root, 'looks', 'luts'), { recursive: true });
  await writeFile(join(root, 'looks/luts/example.cube'), cube);
  const first = await api(root);
  await first.call('POST', 'apply', { modules: disabled });
  await first.call('POST', 'live-sound', {});
  /* a project from before, never balanced (its levels as they came), opened by a Promptcut that never balanced it */
  await film.changeProjectFilm(root, (value) => {
    for (const track of value.tracks) track.clips = track.clips.map(({ volume: _, attrs: { 'data-sound-mix': __, ...attrs } = {}, ...clip }) => ({ ...clip, attrs }));
    return { value };
  });
  await rm(join(root, '.promptcut', 'cache', 'sound-mixed.json'), { force: true });
  const fresh = await api(root);
  await fresh.call('POST', 'apply', { modules: { look: { on: true, path: 'looks/luts/example.cube', strength: 100 } } });
  /* the check the editor asks for after any change of the film */
  assert.deepEqual(await fresh.call('POST', 'live-sound', {}), { changed: false });
  assert.deepEqual(fresh.events.filter(({ type }) => type === 'edit-step').map(({ label }) => label), ['Auto Cut'], 'the look, alone');
});

test('Home gets acceptance separately from failure and a late Stop cannot cancel a different copy', { timeout: 10000 }, async (t) => {
  const root = await fixture(t, []);
  const before = await film.readProjectFilm(root);
  const ended = Promise.withResolvers();
  const { call } = await api(root, (event) => {
    if (event.type === 'run' && event.requestId === 'copy-1') ended.resolve(event);
  });
  const input = { requestId: 'copy-1', reference: 'assets/inspiration/gone.mp4' };
  await assert.rejects(call('POST', 'like-video', { ...input, reference: '' }, { start: '1' }));
  assert.deepEqual(await call('POST', 'like-video', input, { start: '1' }), { requestId: 'copy-1', started: true });
  assert.deepEqual(await call('POST', 'stop', { requestId: 'previous' }), { stopped: false });
  assert.equal((await ended.promise).status, 'failed');
  const state = await call('GET', 'modules');
  assert.equal(state.running, null);
  assert.equal(state.lastRun.operation, 'like-video');
  assert.equal(state.lastRun.requestId, input.requestId);
  assert.equal(state.lastRun.status, 'failed');
  assert.ok(state.lastRun.error);
  await assert.rejects(call('POST', 'like-video', { ...input, requestId: 'copy-2' }));
  assert.equal((await film.readProjectFilm(root)).rev, before.rev);
});

test('a cancelled or stale reel cannot replace later changes even with replacement enabled', async (t) => {
  const { writeReel } = await import('../reel/build.mjs');
  const root = await fixture(t);
  const before = await film.readProjectFilm(root);
  await inspectorStyle(root, 'opacity: 0.75');
  const manual = await film.readProjectFilm(root);
  const built = { value: before.value, vtt: 'WEBVTT\n' };
  await assert.rejects(writeReel(root, built, { replace: true, expectedRev: before.rev }), /timeline changed/i);
  await assert.rejects(writeReel(root, built, { replace: true, expectedRev: manual.rev,
    signal: AbortSignal.abort(new Error('Stopped.')) }), /Stopped/);
  assert.equal((await film.readProjectFilm(root)).text, manual.text);
  await assert.rejects(readdir(join(root, 'captions')), { code: 'ENOENT' });
});

test('Launch on Home confirms acceptance, preserves validation and keeps errors available to the editor', { timeout: 10000 }, async (t) => {
  const root = await fixture(t, []);
  const ended = Promise.withResolvers();
  const { call } = await api(root, (event) => {
    if (event.type === 'run' && event.requestId === 'launch-1') ended.resolve(event);
  });
  const input = { requestId: 'launch-1', source: 'assets/missing.mp4' };
  await assert.rejects(call('POST', 'launch', { ...input, source: '' }, { start: '1' }));
  assert.deepEqual(await call('POST', 'launch', input, { start: '1' }), { requestId: 'launch-1', started: true });
  assert.equal((await ended.promise).status, 'failed');
  const state = await call('GET', 'modules');
  assert.equal(state.lastRun.operation, 'launch');
  assert.equal(state.lastRun.status, 'failed');
  assert.ok(state.lastRun.error);
  await assert.rejects(call('POST', 'launch', { ...input, requestId: 'launch-2' }));
});

test('Stop before the first frame settles the pending Home request and leaves the film intact', { timeout: 3500 }, async (t) => {
  const root = await fixture(t, [], true);
  const before = await film.readProjectFilm(root);
  const { call } = await api(root);
  const requestId = 'cancel-at-start';
  const start = call('POST', 'start', { source, requestId, modules: disabled });
  const stopped = await call('POST', 'stop', { requestId });
  assert.equal(stopped.stopped, true);
  assert.deepEqual(await start, { requestId, stopped: true });
  assert.equal((await film.readProjectFilm(root)).rev, before.rev);
  assert.equal((await call('GET', 'modules')).running, null);
});

test('a late Home request cannot start a cut over a populated timeline', async (t) => {
  const root = await fixture(t, undefined, true);
  const { call } = await api(root);
  const before = await film.readProjectFilm(root);
  await assert.rejects(call('POST', 'start', { source, requestId: 'late-start', modules: disabled }), { status: 409 });
  assert.equal((await film.readProjectFilm(root)).rev, before.rev);
  assert.equal((await call('GET', 'modules')).running, null);
});

test('Start asked only to place puts the whole clip on an empty timeline and runs nothing; a populated one is left alone', async (t) => {
  const root = await fixture(t, [], true);
  const { call } = await api(root);
  assert.deepEqual(await call('POST', 'start', { source, place: true }), { placed: true });
  const placed = await film.readProjectFilm(root);
  const clips = placed.value.tracks.flatMap((track) => track.clips);
  assert.equal(clips.length, 1);
  assert.equal(clips[0].src, source);
  assert.equal(clips[0].time, undefined, 'no part of it picked');
  assert.equal((await call('GET', 'modules')).running, null);
  /* asked again (a second window, a retry): nothing changes */
  assert.deepEqual(await call('POST', 'start', { source, place: true }), { placed: false });
  assert.equal((await film.readProjectFilm(root)).rev, placed.rev);
  await assert.rejects(call('POST', 'start', { place: true }), { status: 400 });
});
