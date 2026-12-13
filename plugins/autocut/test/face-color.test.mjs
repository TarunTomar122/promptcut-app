import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { library, readable } from 'promptcut/plugin-server';
import { applyModules } from '../edit.mjs';
import { takeLook, takeMatte } from '../grade-fit.mjs';
import { STATE, STORE } from '../state.mjs';
import { chainOf } from 'promptcut/color';
import { gradeSoon } from 'promptcut/kernel/seekable';

const film = await library('film');
const off = { cuts: { on: false }, captions: { on: false }, broll: { on: false }, look: { on: false }, mirror: { on: false } };
/* the identity, 9 points: a look that changes nothing, fitted to the take (its white balance before it) */
const IDENTITY = (() => {
  const rows = [];
  for (let b = 0; b < 9; b++) for (let g = 0; g < 9; g++) for (let r = 0; r < 9; r++) rows.push([r, g, b].map((v) => (v / 8).toFixed(6)).join(' '));
  return `LUT_3D_SIZE 9\n${rows.join('\n')}\n`;
})();
/* a face finder that finds the box in the middle of each frame, and the person there (white in the middle) */
const finder = {
  drawing: async () => ({
    withFaceTracking: async (_dir, use) => use(async (names) => names.map(() => [[0.4, 0.2, 0.6, 0.6]]),
      async (names) => names.map(() => ({ w: 32, h: 18, data: Buffer.from(Array.from({ length: 576 }, (_, i) => (i % 32 >= 12 && i % 32 < 20 ? 255 : 0))).toString('base64') }))),
  }),
};

/**
 * A cut of a take whose face is lit cooler than the warm wall behind it (the room needs a balance of its own, so face
 * color has something to fix), with the take measured and its matte made already (as a person's face finder would).
 */
async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-face-color-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  await mkdir(join(root, 'looks/luts'), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xd1ad80:size=320x180:rate=30,format=yuv420p,drawbox=x=128:y=36:w=64:h=72:color=0x8c6e63:t=fill,noise=c0s=24:c0f=t',
    '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=48000', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(root, 'assets/source.mp4')]);
  await writeFile(join(root, 'film.html'), '<!doctype html><meta name="viewport" content="width=320,height=180"><section><video id="host" src="assets/source.mp4#t=0,4"></video></section>');
  await writeFile(join(root, 'looks/luts/plain.cube'), IDENTITY);
  await applyModules(root, { clipId: 'host', modules: off });
  const file = readable(root, 'assets/source.mp4');
  const take = await takeLook(finder, root, file, undefined, [0, 4]);
  assert.ok(take?.skin && take.neutral, 'the take has a face and a room');
  assert.ok(await takeMatte(finder, root, file, { duration: 4 }), 'its matte made');
  return root;
}

const lutOf = async (root) => /--pc-lut:\s*url\(([^)]+)\)/.exec((await film.readProjectFilm(root)).value.tracks[0].clips[0].style ?? '')?.[1];
const look = { on: true, path: 'looks/luts/plain.cube', strength: 90 };

test('a look picked never builds or uses the person matte: its fitted LUT alone, even with a matte there to use', async (t) => {
  const root = await project(t);
  const steps = [];
  const done = await applyModules(root, { clipId: 'host', modules: { look } }, { progress: (e) => steps.push(e.step) });
  assert.equal(done.restyled, true);
  assert.ok(!steps.includes('matte'), 'no matte step');
  const lut = await lutOf(root);
  assert.match(lut, /^looks\/luts\/autocut-[0-9a-f]{24}\.cube$/);
  assert.doesNotMatch(await readFile(join(root, lut), 'utf8'), /promptcut-mix/);
  assert.equal(done.modules.look.faceColor, false);
  assert.equal(done.said, undefined, 'nothing said for a look');
});

test('face color turned on mixes the person and the room by the matte, said with its Undo; off puts back the plain look, and on again is the same', async (t) => {
  const root = await project(t);
  await applyModules(root, { clipId: 'host', modules: { look } });
  const plain = await lutOf(root);
  const history = [];
  const on = await applyModules(root, { clipId: 'host', modules: { look: { faceColor: true } } }, { onHistory: (step) => history.push(step.label) });
  assert.equal(on.modules.look.faceColor, true);
  assert.deepEqual([on.title, on.undo], ['Face color fixed', 'Fix face color']);
  assert.deepEqual(history, ['Fix face color']);
  const mixed = await lutOf(root);
  assert.notEqual(mixed, plain);
  const line = /^# promptcut-mix matte="([^"]+)" source="[^"]+" mixer="([^"]+)"\n/.exec(await readFile(join(root, mixed), 'utf8'));
  assert.ok(line, 'the mix line');
  assert.ok(await stat(join(root, 'looks/luts', line[1])), 'its matte, from the LUT\'s folder');
  /* the same fitted LUT under it */
  assert.equal((await readFile(join(root, mixed), 'utf8')).slice(line[0].length), await readFile(join(root, plain), 'utf8'));
  /* its picture made before the film was written: the clip's preview plays the take's graded copy from its first frame
     (asked as the film's page asks), never its LUT alone, never a copy that swaps in later */
  const asked = await gradeSoon(join(root, 'assets/source.mp4'), [join(root, mixed)], root, [0, 4]);
  assert.ok(asked && 'key' in asked, `its copy there already: ${JSON.stringify(asked)}`);
  
  const off = await applyModules(root, { clipId: 'host', modules: { look: { faceColor: false } } });
  assert.equal(off.modules.look.faceColor, false);
  assert.equal(await lutOf(root), plain, 'the plain look back');
  assert.equal(off.undo, undefined);
  /* the matte kept: on again at once, the same file */
  const steps = [];
  await applyModules(root, { clipId: 'host', modules: { look: { faceColor: true } } }, { progress: (e) => steps.push(e.step) });
  assert.equal(await lutOf(root), mixed);
  assert.ok(!steps.includes('matte'), 'not made again');
});

test('face color on a take with no face: said so, and left off', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-face-color-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  await mkdir(join(root, 'looks/luts'), { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xd1ad80:size=320x180:rate=30,format=yuv420p,noise=c0s=24:c0f=t',
    '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(root, 'assets/source.mp4')]);
  await writeFile(join(root, 'film.html'), '<!doctype html><meta name="viewport" content="width=320,height=180"><section><video id="host" src="assets/source.mp4#t=0,2"></video></section>');
  await writeFile(join(root, 'looks/luts/plain.cube'), IDENTITY);
  await applyModules(root, { clipId: 'host', modules: off });
  const nobody = { drawing: async () => ({ withFaceTracking: async (_dir, use) => use(async (names) => names.map(() => [])) }) };
  assert.equal((await takeLook(nobody, root, readable(root, 'assets/source.mp4'), undefined, [0, 2]))?.skin, null);
  await applyModules(root, { clipId: 'host', modules: { look } });
  const plain = await lutOf(root);
  const steps = [];
  const done = await applyModules(root, { clipId: 'host', modules: { look: { faceColor: true } } }, { progress: (e) => steps.push(e.step) });
  assert.equal(done.modules.look.faceColor, false, 'left off');
  assert.deepEqual([done.title, done.said, done.undo], ['Face color', 'No face was found to fix here.', undefined]);
  assert.ok(!steps.includes('matte'));
  assert.equal(await lutOf(root), plain, 'the look as it was');
});

/** The cut saved as one from before the switch: its look mixed by itself, no faceColor in its modules. */
async function older(root) {
  const { value: now } = await film.readProjectFilm(root);
  const state = JSON.parse(await readFile(join(root, STORE, `${now.tracks[0].clips[0].attrs[STATE]}.json`), 'utf8'));
  delete state.modules.look.faceColor;
  const text = JSON.stringify(state), pointer = createHash('sha256').update(text).digest('hex').slice(0, 24);
  await writeFile(join(root, STORE, `${pointer}.json`), text);
  await film.changeProjectFilm(root, (value) => {
    const clip = value.tracks[0].clips[0];
    clip.attrs = { ...clip.attrs, [STATE]: pointer };
    return { value };
  });
}
const ownLayers = async (root) => chainOf((await film.readProjectFilm(root)).value.tracks[0].clips[0].style ?? '').filter((name) => /autocut-/.test(name));

test('an older cut whose look mixed by itself: Original takes the grade off, another look takes its place, and the switch says what the grade does', async (t) => {
  const root = await project(t);
  await applyModules(root, { clipId: 'host', modules: { look } });
  await applyModules(root, { clipId: 'host', modules: { look: { faceColor: true } } });
  const mixed = await lutOf(root);
  await older(root);
  /* another strength: one layer, the new one, in the mixed one's place; the switch as the grade has it */
  const other = await applyModules(root, { clipId: 'host', modules: { look: { strength: 60 } } });
  const [layer, ...more] = await ownLayers(root);
  assert.deepEqual(more, [], 'one look');
  assert.notEqual(layer, mixed);
  assert.equal(other.modules.look.faceColor, (await readFile(join(root, layer), 'utf8')).startsWith('# promptcut-mix '));
  await older(root);
  /* Original: the look taken off */
  const original = await applyModules(root, { clipId: 'host', modules: { look: { on: false } } });
  assert.deepEqual(await ownLayers(root), [], 'no look left');
  assert.equal(original.modules.look.faceColor, false);
});

test('Fix face color stopped while its picture is made: answered as stopped, the film as it was to the byte, nothing run after it, and asked again it is made', async (t) => {
  const root = await project(t);
  await applyModules(root, { clipId: 'host', modules: { look } });
  const before = await film.readProjectFilm(root);
  const { default: routes } = await import('../server.mjs');
  const events = [];
  let stop = null;
  const endpoints = routes({
    project: async () => ({ path: root }),
    emit: (_root, event) => {
      events.push(event);
      /* stopped as the picture is begun (the matte is made already) */
      if (event.type === 'progress' && event.step === 'matte' && event.fraction >= 0.8 && !stop) stop = call('POST', 'stop', {});
    },
  });
  const call = (method, endpoint, body) => endpoints[`${method} /projects/:id/${endpoint}`]({
    params: { id: 'project' }, url: new URL('http://localhost/'), res: new EventEmitter(), req: [Buffer.from(JSON.stringify(body ?? {}))],
  });
  const answer = await call('POST', 'apply', { requestId: 'face', clipId: 'host', modules: { look: { faceColor: true } } });
  assert.deepEqual(await stop, { stopped: true, operation: 'apply' });
  assert.deepEqual(answer, { requestId: 'face', stopped: true }, 'an answer, never a failure');
  assert.deepEqual(events.filter((e) => e.type === 'run').map((e) => [e.requestId, e.status]), [['face', 'stopped']]);
  assert.equal((await film.readProjectFilm(root)).text, before.text, 'the film as it was');
  /* nothing after it: no sound balanced, no step to undo */
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(!events.some((e) => e.operation === 'sound' || e.type === 'edit-step'), JSON.stringify(events.filter((e) => e.operation === 'sound' || e.type === 'edit-step')));
  /* asked again: done, its picture there */
  stop = 'no more';
  const done = await call('POST', 'apply', { requestId: 'again', clipId: 'host', modules: { look: { faceColor: true } } });
  assert.equal(done.modules.look.faceColor, true);
  const mixed = await lutOf(root);
  assert.ok('key' in (await gradeSoon(join(root, 'assets/source.mp4'), [join(root, mixed)], root, [0, 4]) ?? {}));
});

test('a take measured while stopped is never kept as one with no face; a project moved keeps what it measured', async (t) => {
  const root = await project(t);
  const file = readable(root, 'assets/source.mp4');
  /* another span: measured afresh, stopped as its faces are looked for */
  const controller = new AbortController();
  const stopping = { drawing: async () => ({ withFaceTracking: async () => { controller.abort(new Error('Stopped.')); throw new Error('the finder ended'); } }) };
  await assert.rejects(takeLook(stopping, root, file, controller.signal, [1, 3]), /stopped|ended/i);
  const kept = await readdir(join(root, '.promptcut/cache/grade-fit'));
  assert.equal((await Promise.all(kept.map((name) => readFile(join(root, '.promptcut/cache/grade-fit', name), 'utf8')))).filter((text) => /"skin":null/.test(text)).length, 0, 'no face-less take kept');
  assert.ok((await takeLook(finder, root, file, undefined, [1, 3]))?.skin, 'measured again: its face');
  /* the project somewhere else: its take and its matte found there, nothing measured or made again */
  const moved = await mkdtemp(join(tmpdir(), 'promptcut-face-color-moved-'));
  t.after(() => rm(moved, { recursive: true, force: true }));
  /* (copied as Finder copies: its times to the sub-millisecond, which node's own copy rounds) */
  execFileSync('cp', ['-pR', `${root}/.`, moved]);
  const never = { drawing: async () => { throw new Error('measured again'); } };
  assert.ok((await takeLook(never, moved, readable(moved, 'assets/source.mp4'), undefined, [0, 4]))?.skin);
  assert.ok(await takeMatte(never, moved, readable(moved, 'assets/source.mp4'), { build: false }), 'its matte found');
});

test('a recut whose face color matte is gone makes it again where its LUT looks for it; an Auto Cut layer named -2 is still its own', async (t) => {
  const root = await project(t);
  await applyModules(root, { clipId: 'host', modules: { look } });
  await applyModules(root, { clipId: 'host', modules: { look: { faceColor: true } } });
  const mixed = await lutOf(root);
  /* its LUT naming a matte that is not there (made under an older name of the cache's): the matte there is copied where
     the LUT looks for it, never made under the cache's name alone */
  const text = await readFile(join(root, mixed), 'utf8');
  const [, matte] = /^# promptcut-mix matte="([^"]+)"/.exec(text);
  const older = matte.replace(/[0-9a-f]{24}\.mp4$/, 'f'.repeat(24) + '.mp4');
  await writeFile(join(root, mixed), text.replace(matte, older));
  const target = join(root, mixed, '..', older);
  const steps = [];
  await applyModules(root, { clipId: 'host', modules: {} }, { progress: (e) => steps.push([e.step, e.status]) });
  assert.ok((await stat(target)).isFile(), 'made where the LUT names it');
  assert.ok(steps.some(([step, status]) => step === 'matte' && status === 'done') && !steps.some(([step, status]) => step === 'matte' && status === 'error'), JSON.stringify(steps));
  assert.equal((await applyModules(root, { clipId: 'host', modules: {} })).modules.look.faceColor, true);
  /* the LUT kept under a numbered name (a copy's): its switch still read from it */
  const numbered = mixed.replace(/\.cube$/, '-2.cube');
  await cp(join(root, mixed), join(root, numbered));
  await film.changeProjectFilm(root, (value) => {
    const clip = value.tracks[0].clips[0];
    clip.style = clip.style.replace(mixed, numbered);
    return { value };
  });
  const { getModules } = await import('../edit.mjs');
  assert.equal((await getModules(root, { clipId: 'host' })).modules.look.faceColor, true, 'read from the grade');
  /* the grade made plain by hand (the inspector): the switch follows the film, not what was saved */
  await film.changeProjectFilm(root, (value) => {
    const clip = value.tracks[0].clips[0];
    clip.style = clip.style.replace(numbered, 'looks/luts/plain.cube');
    return { value };
  });
  assert.equal((await getModules(root, { clipId: 'host' })).modules.look.faceColor, false);
});

test('a take measured for an open Look panel and stopped as it closes: a look clicked meanwhile still gets it, measured once more', async (t) => {
  const root = await project(t);
  const file = readable(root, 'assets/source.mp4');
  // Wait until the panel actually owns the finder. Frame extraction can take longer than the
  // old fixed delay, in which case the test cancelled the panel before its first measurement.
  const started = Promise.withResolvers();
  const panel = new AbortController();
  let runs = 0;
  const slow = { drawing: async () => ({ withFaceTracking: async (dir, use, signal) => {
    runs++;
    if (runs === 1) {
      started.resolve();
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      signal.throwIfAborted();
    }
    return finder.drawing().then(f => f.withFaceTracking(dir, use));
  } }) };
  const reading = takeLook(slow, root, file, panel.signal, [0.5, 3.5]);
  await Promise.race([started.promise, reading.then(() => assert.fail('panel skipped face analysis'))]);
  const clicked = takeLook(slow, root, file, undefined, [0.5, 3.5]);
  await stat(file);
  panel.abort(new Error('The Look panel closed.'));
  await assert.rejects(reading, /stopped/);
  const take = await clicked;
  assert.ok(take?.skin, 'the click has its take');
  assert.equal(runs, 2, 'begun again once for the click');
});

test('the Look panel open reads the takes its looks are fitted to (no film written); closed, it stops and keeps nothing', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-look-read-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xd1ad80:size=320x180:rate=30,format=yuv420p,noise=c0s=24:c0f=t',
    '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(root, 'assets/source.mp4')]);
  await writeFile(join(root, 'film.html'), '<!doctype html><meta name="viewport" content="width=320,height=180"><section><video id="host" src="assets/source.mp4#t=0,4"></video></section>');
  await applyModules(root, { clipId: 'host', modules: off });
  const before = (await film.readProjectFilm(root)).text;
  const { default: routes } = await import('../server.mjs');
  const endpoints = routes({ project: async () => ({ path: root }), emit: () => {} });
  const read = (body) => endpoints['POST /projects/:id/look-read']({ params: { id: 'project' }, url: new URL('http://localhost/'), res: new EventEmitter(), req: [Buffer.from(JSON.stringify(body))] });
  const kept = () => readdir(join(root, '.promptcut/cache/grade-fit')).then((names) => names.filter((n) => n.endsWith('.json')), () => []);
  /* opened and closed at once: stopped, nothing kept */
  assert.deepEqual(await read({ clipId: 'host' }), { reading: true });
  assert.deepEqual(await read({ stop: true }), { reading: false });
  await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual(await kept(), [], 'a stopped measure is never kept');
  /* open, asked every second as the panel does, until it is read */
  let said;
  for (let i = 0; i < 60 && (said = await read({ clipId: 'host' })).reading; i++) await new Promise((r) => setTimeout(r, 1000));
  assert.deepEqual(said, { reading: false });
  assert.equal((await kept()).length, 1, 'its take measured');
  assert.equal((await film.readProjectFilm(root)).text, before, 'nothing written');
  /* asked again (the panel opened again): read already, said at once */
  assert.deepEqual(await read({ clipId: 'host' }), { reading: false });
});

test('a settings update equal to the saved look cannot turn into a recut, even after normalization', async (t) => {
  const root = await project(t);
  const applied = await applyModules(root, { clipId: 'host', modules: { look } });
  const before = await readFile(join(root, 'film.html'), 'utf8');
  const work = [];
  for (const modules of [{}, { look }, { look: { strength: 90 } }]) {
    const result = await applyModules(root, { clipId: 'host', modules, updateOnly: true },
      { progress: step => work.push(step), onHistory: step => work.push(step) });
    assert.equal(result.unchanged, true);
    assert.equal(result.revision, applied.revision);
  }
  assert.deepEqual(work, []);
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), before);
  await assert.rejects(applyModules(root, { clipId: 'host', modules: { look: { path: 'looks/luts/gone.cube' } }, updateOnly: true },
    { progress: step => work.push(step) }));
  assert.ok(work.every(step => step.step === 'look'), 'a broken grade must not start cut analysis or create history');
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), before);
  const explicit = await applyModules(root, { clipId: 'host', modules: {} });
  assert.ok(!explicit.unchanged, 'explicit recut remains available');
});

test('switching a look back on reuses the saved LUT and strength, including a custom LUT', async (t) => {
  const root = await project(t);
  await applyModules(root, { clipId: 'host', modules: { look } });
  const original = await lutOf(root);
  assert.ok(original);
  const { default: routes } = await import('../server.mjs');
  const endpoints = routes({ project: async () => ({ path: root }), emit: () => {} });
  const change = (on) => endpoints['POST /projects/:id/apply']({
    params: { id: 'project' }, url: new URL('http://localhost/'), res: new EventEmitter(),
    req: [Buffer.from(JSON.stringify({ clipId: 'host', updateOnly: true, modules: { look: { on } } }))],
  });
  assert.equal((await change(false)).modules.look.on, false);
  const restored = await change(true);
  assert.equal(restored.modules.look.path, look.path);
  assert.equal(restored.modules.look.strength, look.strength);
  assert.equal(await lutOf(root), original);
  assert.equal((await change(true)).unchanged, true);
});

test('the face switch takes the current grade as its starting point after a separate inspector change', async t => {
  const root = await project(t);
  const apply = faceColor => applyModules(root, { clipId: 'host', updateOnly: true, modules: { look: { faceColor } } });
  await applyModules(root, { clipId: 'host', modules: { look: { ...look, strength: 45 } } });
  const plain = await lutOf(root);
  assert.equal((await apply(true)).modules.look.faceColor, true);
  const mixed = await lutOf(root);
  // Change only the applied grade, leaving the saved Auto Cut pointer untouched.
  await film.changeProjectFilm(root, value => {
    const clip = value.tracks[0].clips[0];
    clip.style = clip.style.replace(mixed, plain);
    return { value };
  });
  assert.equal(await lutOf(root), plain);
  const retried = await apply(true);
  assert.equal(retried.modules.look.faceColor, true);
  assert.equal(await lutOf(root), mixed);
  assert.equal((await apply(false)).modules.look.faceColor, false);
  assert.equal(await lutOf(root), plain);
});
