import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { signature } from '../lib/render-resume.mjs';
import { recentExports, inputStamp, inputState, steady, captionReceipts, receiptFile, buildFacts, buildStamp } from './repeat-export.mjs';

// One Studio in memory, for one build.
const memory = (build = 'test-build') => receiptFile(null, build);

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'repeat-video-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'film');
  await mkdir(root);
  const src = join(root, 'mic.wav'), out = join(dir, 'first.mp4');
  await writeFile(src, 'one');
  await writeFile(out, 'before');
  const ask = { kind: 'video', codec: 'h264', cameraFinish: { track: 1, mode: 'clean' } };
  return { root, src, out, ask, key: await inputStamp(root, ask, 'cut') };
}

test('different names can reuse an export, different settings, cuts and audio cannot', async t => {
  const { root, src, ask, key } = await fixture(t);
  assert.ok(key);
  assert.equal(await inputStamp(root, {...ask,name:'copy',label:'another'},'cut'), key);
  assert.notEqual(await inputStamp(root, ask,'other'), key);
  for (const change of [{ audio:false },{range:[1,3]},{cameraFinish:{track:1,mode:'bright'}},{fps:60}]) {
    assert.notEqual(await inputStamp(root, {...ask,...change},'cut'),key);
  }
  await writeFile(src,'two');
  assert.notEqual(await inputStamp(root,ask,'cut'),key);
});

test('unknown dependencies, sidecars, covers and hidden project media bypass reuse',async t => {
  const { root, src, ask } = await fixture(t);
  for (const change of [{kind:'project'},{clip:'c'},{cover:'1'},{sidecar:'vtt'},{codec:'vp9'}]) {
    assert.equal(await inputStamp(root,{...ask,...change},'cut'),null);
  }
  assert.equal(await inputStamp(root,ask,'<audio src=".promptcut/demo">'),null);
  await symlink(src,join(root,'alias.wav'));
  assert.equal(await inputStamp(root,ask,'cut'),null);
});

test('only known, unchanged inputs and outputs are reused in this session',async t => {
  const { key, src, out } = await fixture(t);
  const cache=recentExports(memory()), job={outputs:[out]};
  await cache.remember(key,job,[]);
  assert.equal(await cache.get(key),null);
  await cache.remember(key,job,[[src,signature(src)]]);
  assert.equal(await cache.get(key),job);
  assert.equal(await recentExports(memory()).get(key),null);
  await writeFile(out,'edited');
  assert.equal(await cache.get(key),null);
  await cache.remember(key,job,[[src,signature(src)]]);
  await rm(src);
  assert.equal(await cache.get(key),null);
});

test('metadata batches stay ordered and a change past the first batch invalidates reuse', async t => {
  const { root, ask } = await fixture(t);
  const assets = join(root, 'assets');
  await mkdir(assets);
  for (let n=0; n<73; n++) await writeFile(join(assets, String(n)), 'clip');
  const key = await inputStamp(root, ask, 'cut');
  assert.ok(key);
  assert.equal(await inputStamp(root, ask, 'cut'), key);
  await writeFile(join(assets, '72'), 'different');
  assert.notEqual(await inputStamp(root, ask, 'cut'), key);
});

test('face mask creation, replacement and removal affect reuse independently of other caches', async t => {
  const { root, ask, key } = await fixture(t);
  const cache = join(root, '.promptcut', 'cache');
  const folder = join(cache, 'matte');
  const mask = join(folder, 'cd'.repeat(12) + '.mp4');
  await mkdir(folder, { recursive: true });
  await writeFile(join(cache, 'preview'), 'volatile');
  assert.equal(await inputStamp(root, ask, 'cut'), key);
  await writeFile(mask, 'person');
  const first = await inputStamp(root, ask, 'cut');
  assert.ok(first);
  assert.notEqual(first, key);
  await writeFile(join(cache, 'preview'), 'another preview');
  assert.equal(await inputStamp(root, ask, 'cut'), first);
  await writeFile(mask, 'background');
  const revised = await inputStamp(root, ask, 'cut');
  assert.ok(revised);
  assert.notEqual(revised, first);
  await rm(mask);
  assert.equal(await inputStamp(root, ask, 'cut'), key);
  await rm(folder, { recursive: true });
  await symlink(root, folder, 'junction');
  assert.equal(await inputStamp(root, ask, 'cut'), null);
});

test('relinking media invalidates a finished export even if the old source still exists', async t => {
  const { root, ask, key } = await fixture(t);
  const state = join(root, '.promptcut');
  await mkdir(state);
  const manifest = join(state, 'media-links.json');
  await writeFile(manifest, '[{"name":"assets/music.wav","to":"first.wav"}]');
  const first = await inputStamp(root, ask, 'cut');
  assert.ok(first);
  assert.notEqual(first, key);
  await writeFile(manifest, '[{"name":"assets/music.wav","to":"second.wav"}]');
  assert.notEqual(await inputStamp(root, ask, 'cut'), first);
  await rm(manifest);
  assert.equal(await inputStamp(root, ask, 'cut'), key);
});

test('only the redrawable VTT may change between two section receipts in the same queue',async t=>{
  const {root,src,ask,out}=await fixture(t);
  const vtt='captions/words.vtt', file=join(root,vtt), overlay=join(root,'title.html');
  await mkdir(join(root,'captions'));
  await writeFile(file,'hello');
  await writeFile(overlay,'first');
  const sections=captionReceipts(memory(),-(10n**9n));
  const get=()=>sections(root,ask,'cut',vtt);
  const parts=[{base:'captions',key:'pixels'}];
  const result={cacheable:true,videoParts:parts,dependencySignatures:[src,file,out].map(f=>[f,signature(f)])};
  await (await get()).remember(result);
  await writeFile(file,'hello!');
  assert.equal((await get()).parts,parts);
  assert.equal((await captionReceipts(memory(),-(10n**9n))(root,ask,'cut',vtt)).parts,undefined);
  assert.equal((await sections(root,ask,'another film',vtt)).parts,undefined);
  assert.equal((await sections(root,{...ask,fps:60},'cut',vtt)).parts,undefined);
  assert.equal(await sections(root,ask,'cut','captions/../title.html'),null);
  await writeFile(out,'another linked input');
  assert.equal((await get()).parts,undefined);
  await writeFile(out,'before');
  assert.equal((await get()).parts,parts);
  await writeFile(overlay,'new title');
  assert.equal((await get()).parts,undefined);
  const inFlight=await get();
  await writeFile(src,'changed while rendering');
  await inFlight.remember(result);
  assert.equal((await get()).parts,undefined);
});

test('an undo or an identical save of a small input gives the first key again; changed bytes and replaced footage do not', async t => {
  const { root, ask } = await fixture(t);
  const cues = join(root, 'captions.vtt'), big = join(root, 'take.mov');
  await writeFile(cues, 'WEBVTT one');
  await writeFile(big, Buffer.alloc(2 ** 20 + 1, 7));
  const key = await inputStamp(root, ask, 'cut');
  await writeFile(cues, 'WEBVTT two');
  const edited = await inputStamp(root, ask, 'cut');
  assert.notEqual(edited, key);
  await writeFile(cues + '.tmp', 'WEBVTT one');
  await rename(cues + '.tmp', cues);
  assert.equal(await inputStamp(root, ask, 'cut'), key, 'the same bytes under a new inode and time');
  const { atime, mtime } = await stat(cues);
  await writeFile(cues, 'WEBVTT 0ne');
  await utimes(cues, atime, mtime);
  assert.notEqual(await inputStamp(root, ask, 'cut'), key, 'the same size and time with other bytes');
  await writeFile(cues, 'WEBVTT one');
  assert.equal(await inputStamp(root, ask, 'cut'), key);
  await writeFile(big + '.tmp', Buffer.alloc(2 ** 20 + 1, 7));
  await rename(big + '.tmp', big);
  assert.notEqual(await inputStamp(root, ask, 'cut'), key, 'footage is never assumed equal');
});

test('a reopened Studio copies only its own unchanged export: altered, deleted, other builds and changed sources render', async t => {
  const { key, src, out, root } = await fixture(t);
  const file = join(root, '..', 'home', 'export-receipts.json');
  const sources = [[src, signature(src)]];
  const first = recentExports(receiptFile(file, 'build-a'));
  await first.remember(key, { outputs: [out], encoder: 'h264', alpha: null, name: 'kept out' }, sources);
  assert.equal((await lstat(file)).mode & 0o777, 0o600);
  assert.ok((await lstat(file)).size < 4096);
  const reopened = () => recentExports(receiptFile(file, 'build-a'));
  assert.deepEqual(await reopened().get(key), { outputs: [out], encoder: 'h264', alpha: null });
  assert.equal(await reopened().get(key + 'x'), null);
  assert.equal(await recentExports(receiptFile(file, 'build-b')).get(key), null, 'another build draws again');
  assert.equal(await recentExports(receiptFile(file, null)).get(key), null, 'an unknown build keeps nothing');
  assert.equal(await recentExports(memory()).get(key), null);
  // The same bytes written again are not the file this Studio made.
  await writeFile(out, 'before');
  assert.equal(await reopened().get(key), null);
  assert.doesNotMatch(await readFile(file, 'utf8'), new RegExp(key), 'a stale receipt is dropped');
  await first.remember(key, { outputs: [out] }, sources);
  assert.ok(await reopened().get(key));
  await writeFile(src, 'two');
  assert.equal(await reopened().get(key), null, 'a changed dependency');
  await writeFile(src, 'one');
  await first.remember(key, { outputs: [out] }, sources);
  await rm(out);
  assert.equal(await reopened().get(key), null, 'a deleted export');
  for (const text of ['{', '{"version":1,"build":"build-a","exports":[{"key":"k","job":{"outputs":["/etc/hosts"]},"sources":[],"files":[["/etc/hosts","x"]]}]}',
    JSON.stringify({ version: 1, build: 'build-a', exports: [{ key, job: { outputs: [src] }, sources, files: [[out, 'x']] }] })]) {
    await writeFile(file, text);
    assert.equal(await reopened().get(key), null);
    assert.equal(await reopened().get('k'), null);
  }
});

test('section receipts survive a reopened Studio for the same build and only for a caption change', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'repeat-kept-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'film'), file = join(dir, 'home', 'export-receipts.json');
  await mkdir(join(root, 'captions'), { recursive: true });
  const cues = join(root, 'captions/a.vtt'), page = join(root, 'page.html');
  await writeFile(cues, 'one');
  await writeFile(page, 'page');
  const ask = { kind: 'video', codec: 'h264' }, parts = [{ base: 'a', key: 'b' }];
  const result = { cacheable: true, videoParts: parts, dependencySignatures: [[page, signature(page)], [cues, signature(cues)]] };
  await (await captionReceipts(receiptFile(file, 'a'), -(10n ** 9n))(root, ask, 'cut', 'captions/a.vtt')).remember(result);
  await writeFile(cues, 'two');
  const reopened = build => captionReceipts(receiptFile(file, build))(root, ask, 'cut', 'captions/a.vtt');
  assert.deepEqual((await reopened('a')).parts, parts);
  assert.equal((await reopened('b')).parts, undefined);
  assert.equal((await captionReceipts(receiptFile(file, 'a'))(root, { ...ask, fps: 60 }, 'cut', 'captions/a.vtt')).parts, undefined);
  await writeFile(page, 'changed');
  assert.equal((await reopened('a')).parts, undefined);
});

// A render reads the files at moments of its own: an edit and its undo while it
// runs leave the same bytes at both ends, but other times.
test('an edit undone while the render runs is never kept; an undo between runs still is', async t => {
  const { root, ask, src } = await fixture(t);
  const page = join(root, 'title.html');
  await writeFile(page, 'Hi');
  const measured = await inputState(root, ask, 'cut');
  assert.ok(await steady(measured, root, ask, 'cut'), 'nothing changed: kept');
  // in place, the same size
  await writeFile(page, 'Ho');
  await writeFile(page, 'Hi');
  assert.equal(await inputStamp(root, ask, 'cut'), measured.key, 'the same bytes: the same export across runs');
  assert.equal(await steady(measured, root, ask, 'cut'), false, 'but not this render');
  // replaced by an atomic save of the same bytes, the times put back
  const again = await inputState(root, ask, 'cut');
  const { atime, mtime } = await stat(page);
  await writeFile(page + '.tmp', 'Hi');
  await rename(page + '.tmp', page);
  await utimes(page, atime, mtime);
  assert.equal(await steady(again, root, ask, 'cut'), false);
  // a file that came and went in a folder; in the project folder itself only
  // its names are measured (Studio makes .promptcut there): one read is a dependency
  await mkdir(join(root, 'assets'));
  const third = await inputState(root, ask, 'cut');
  await writeFile(join(root, 'assets', 'extra.css'), 'x');
  await rm(join(root, 'assets', 'extra.css'));
  assert.equal(await inputStamp(root, ask, 'cut'), third.key);
  assert.equal(await steady(third, root, ask, 'cut'), false);
  const top = await inputState(root, ask, 'cut');
  await writeFile(join(root, 'extra.css'), 'x');
  const read = [[join(root, 'extra.css'), signature(join(root, 'extra.css'))]];
  await rm(join(root, 'extra.css'));
  assert.equal(await steady(top, root, ask, 'cut', read, null, 0n), false);
  // footage, known by identity, as before
  const fourth = await inputState(root, ask, 'cut');
  await writeFile(src, 'one');
  assert.equal(await steady(fourth, root, ask, 'cut'), false);
  // a cache Studio writes beside the project is not an input
  await mkdir(join(root, '.promptcut'));
  const fifth = await inputState(root, ask, 'cut');
  await mkdir(join(root, '.promptcut', 'cache', 'render'), { recursive: true });
  await writeFile(join(root, '.promptcut', 'cache', 'render', 'part'), 'x');
  assert.ok(await steady(fifth, root, ask, 'cut'));
});

test('a dependency outside the project changed near or after the start is not kept, even with its bytes back', async t => {
  const { root, ask, out } = await fixture(t);
  const measured = await inputState(root, ask, 'cut');
  const deps = [[out, signature(out)]];
  assert.equal(await steady(measured, root, ask, 'cut', deps), false, 'written just now: unknown when the render read it');
  const settled = { ...measured, at: measured.at + 10n ** 9n };
  assert.ok(await steady(settled, root, ask, 'cut', deps, null, 0n), 'unchanged since well before');
  await writeFile(out, 'other');
  await writeFile(out, 'before');
  const late = { ...measured, at: measured.at - 1n };
  assert.equal(await steady(late, root, ask, 'cut', deps, null, 0n), false);
  await rm(out);
  assert.equal(await steady({ ...settled, at: settled.at + 10n ** 9n }, root, ask, 'cut', deps, null, 0n), false, 'gone');
});

test('a whole-export receipt is not remembered by the queue after an edit undone during the render', async t => {
  // exports.mjs: remember only when steady(measured, ...) holds at the end.
  const { root, ask, src, out } = await fixture(t);
  const page = join(root, 'title.html');
  await writeFile(page, 'Hi');
  const cache = recentExports(memory());
  const measured = await inputState(root, ask, 'cut');
  await writeFile(page, 'Ho'); await writeFile(page, 'Hi');
  if (await steady(measured, root, ask, 'cut', [[src, signature(src)]])) await cache.remember(measured.key, { outputs: [out] }, [[src, signature(src)]]);
  assert.equal(await cache.get(measured.key), null);
  const clean = await inputState(root, ask, 'cut');
  assert.equal(clean.key, measured.key);
  if (await steady(clean, root, ask, 'cut', [[src, signature(src)]])) await cache.remember(clean.key, { outputs: [out] }, [[src, signature(src)]]);
  assert.ok(await cache.get(measured.key), 'a clean render of the same bytes is');
});

test('section receipts: an edit undone during the render, of an overlay or of the captions, is not kept', async t => {
  const { root, src, ask } = await fixture(t);
  const vtt = 'captions/words.vtt', file = join(root, vtt), overlay = join(root, 'title.html');
  await mkdir(join(root, 'captions'));
  await writeFile(file, 'hello');
  await writeFile(overlay, 'first');
  const sections = captionReceipts(memory(), -(10n ** 9n));
  const parts = [{ base: 'captions', key: 'pixels' }];
  const result = () => ({ cacheable: true, videoParts: parts, dependencySignatures: [src, file, overlay].map(f => [f, signature(f)]) });
  for (const [path, edit, same] of [[overlay, 'second', 'first'], [file, 'HELLO', 'hello']]) {
    const inFlight = await sections(root, ask, 'cut', vtt);
    await writeFile(path, edit); await writeFile(path, same);
    await inFlight.remember(result());
    assert.equal((await sections(root, ask, 'cut', vtt)).parts, undefined, path);
  }
  const clean = await sections(root, ask, 'cut', vtt);
  await clean.remember(result());
  assert.equal((await sections(root, ask, 'cut', vtt)).parts, parts);
});

test('another build, or one that cannot be told, or one changed while Studio runs, reuses nothing', async t => {
  const { key, src, out } = await fixture(t);
  let build = 'a';
  const store = receiptFile(null, () => build);
  const cache = recentExports(store), sources = [[src, signature(src)]];
  await cache.remember(key, { outputs: [out] }, sources);
  assert.ok(await cache.get(key));
  build = 'b';
  assert.equal(await cache.get(key), null, 'files under it changed: memory too');
  await cache.remember(key, { outputs: [out] }, sources);
  build = null;
  assert.equal(await cache.get(key), null);
  await cache.remember(key, { outputs: [out] }, sources);
  build = 'b';
  assert.ok(await cache.get(key), 'nothing was kept while unknown');
  const sections = captionReceipts(receiptFile(null, () => build), -(10n ** 9n));
  const { root, ask } = await fixture(t);
  await mkdir(join(root, 'captions'));
  await writeFile(join(root, 'captions/a.vtt'), 'x');
  const inFlight = await sections(root, ask, 'cut', 'captions/a.vtt');
  build = 'c';
  await inFlight.remember({ cacheable: true, videoParts: [{ base: 'a', key: 'b' }], dependencySignatures: [[join(root, 'captions/a.vtt'), 'x1']] });
  assert.equal((await sections(root, ask, 'cut', 'captions/a.vtt')).parts, undefined, 'the build changed during the render');
});

test('the build is the code, kernel, packaged app, tools, browser and fonts; unknown is null', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'repeat-build-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const put = async (path, text) => { await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, text); };
  const film = join(dir, 'dev', 'film'), tools = join(dir, 'bin'), browsers = join(dir, 'browsers'), home = join(dir, 'home');
  await put(join(film, 'server', 'x.mjs'), 'a');
  await put(join(film, 'lib', 'render.mjs'), 'r');
  await put(join(tools, 'ffmpeg'), 'f'); await put(join(tools, 'ffprobe'), 'p');
  await put(join(browsers, 'chromium_headless_shell-1', 'INSTALLATION_COMPLETE'), '');
  const env = { PATH: tools, PLAYWRIGHT_BROWSERS_PATH: browsers };
  const facts = (o = {}) => buildFacts({ here: join(film, 'server'), env, home, ...o });
  const first = await facts();
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(await facts(), first, 'the same files: the same build');
  const changes = [
    ['a renderer file edited, its size kept', () => writeFile(join(film, 'lib', 'render.mjs'), 'R')],
    ['a new file beside it', () => put(join(film, 'lib', 'new.mjs'), '')],
    ['another ffmpeg', () => writeFile(join(tools, 'ffmpeg'), 'g')],
    ['another browser build', () => put(join(browsers, 'chromium_headless_shell-2', 'INSTALLATION_COMPLETE'), '')],
    ['a font installed', () => put(join(home, process.platform === 'darwin' ? 'Library/Fonts' : '.fonts', 'Face.ttf'), 'f')],
  ];
  let was = first;
  for (const [why, change] of changes) {
    await change();
    const now = await facts();
    assert.notEqual(now, was, why);
    was = now;
  }
  // an edit and its undo are still another build: ctime cannot go back
  const { atime, mtime } = await stat(join(film, 'lib', 'render.mjs'));
  await writeFile(join(film, 'lib', 'render.mjs'), 'X'); await writeFile(join(film, 'lib', 'render.mjs'), 'R');
  await utimes(join(film, 'lib', 'render.mjs'), atime, mtime);
  assert.notEqual(await facts(), was, 'undone edit');
  await assert.rejects(facts({ env: { ...env, PATH: join(dir, 'none') } }), /No ffmpeg/);
  // A packaged app: its archive file and what is unpacked and bundled beside it.
  const resources = join(dir, 'Promptcut.app', 'Contents', 'Resources');
  const packaged = join(resources, 'app.asar', 'plugins', 'film', 'server');
  await assert.rejects(facts({ here: packaged }), 'no archive: unknown');
  await put(join(resources, 'app.asar'), 'archive');
  await put(join(resources, 'app.asar.unpacked', 'node', 'x.mjs'), 'u');
  await put(join(resources, 'runtime', 'camera', 'mac-export'), 'helper');
  const app = await facts({ here: packaged });
  assert.equal(await facts({ here: packaged }), app);
  for (const [why, change] of [['an update of the archive', async () => { await put(join(resources, 'app.asar.new'), 'archive'); await rename(join(resources, 'app.asar.new'), join(resources, 'app.asar')); }],
    ['an unpacked dependency', () => writeFile(join(resources, 'app.asar.unpacked', 'node', 'x.mjs'), 'v')],
    ['the native renderer', () => writeFile(join(resources, 'runtime', 'camera', 'mac-export'), 'helpe2')]]) {
    const before = await facts({ here: packaged });
    await change();
    assert.notEqual(await facts({ here: packaged }), before, why);
  }
});

test('this checkout has a build stamp, the same each time nothing changes', async () => {
  const path = (process.env.PATH ?? '').split(':');
  if (!path.some(dir => { try { return statSync(join(dir, 'ffmpeg')).isFile(); } catch { return false; } })) return;
  const stampNow = await buildStamp();
  assert.match(stampNow, /^[a-f0-9]{64}$/);
  assert.equal(await buildStamp(), stampNow);
});
