// Trust only receipts this Studio wrote: held in memory, or kept in Studio's own
// home for the same build. A project cannot nominate an arbitrary output to
// copy. Any uncertain input means a normal render.
import { lstat, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { homedir, release, version as osVersion } from 'node:os';
import { fileURLToPath } from 'node:url';
import { signature } from '../lib/render-resume.mjs';

const facts = info => [info.dev, info.ino, info.mode, info.size, info.mtimeNs, info.ctimeNs].join('/');

async function stamp(path) {
  const info = await lstat(path, { bigint: true });
  if (!info.isFile()) throw new Error('Nonregular file');
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/');
}

// A small input (timeline, captions, page, links) is known by its bytes, so an
// undo or an identical save gives the same key again. Footage, and anything
// past the reading budget, is known by its identity and times. Beside the key,
// every file's identity and times as they were measured: an edit and its undo
// while a render reads the files give the same bytes but other times.
const SMALL = 2 ** 20, READ_BUDGET = 64 * 2 ** 20;
async function inputMark(path, budget) {
  const info = await lstat(path, { bigint: true });
  if (!info.isFile()) throw new Error('Nonregular file');
  const size = Number(info.size), meta = facts(info);
  if (size > SMALL || budget.left < size) return [[info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/'), meta];
  budget.left -= size;
  const data = await readFile(path);
  return [`sha256/${data.length}/${createHash('sha256').update(data).digest('hex')}`, meta];
}

// Include audio-only inputs (which need not be requested by a browser),
// LUTs, captions and new files. Skip volatile app state and validate the
// renderer's concrete dependencies separately, including missing paths.
// `key`: what the export is made of, across runs. `meta`: the generation of
// those files (and folders, and the omitted caption file) for this run only.
export async function inputState(root, ask, timeline, omit = null) {
  if (!timeline || /(?:^|[\s/"'=(])\.(?:promptcut|git)\//i.test(timeline) || ask.kind !== 'video' || !['h264','hevc'].includes(ask.codec ?? 'h264') ||
      ask.clip || ask.cover || ask.sidecar || ask.burnSubtitles) return null;
  try {
    const at = BigInt(Date.now()) * 1000000n;
    const { name, label, ...settings } = ask;
    const hash = createHash('sha256').update(JSON.stringify([root, settings, timeline]));
    const meta = createHash('sha256');
    let count = 0;
    const files = [], budget = { left: READ_BUDGET };
    async function walk(dir) {
      const entries = await readdir(dir,{withFileTypes:true});
      // The project folder changes when Studio makes its own .promptcut: its
      // other names then. A file that came and went is caught as a dependency.
      meta.update(JSON.stringify([dir, dir === root ? entries.map(e => e.name).filter(n => n !== '.promptcut' && n !== '.git').sort()
        : facts(await lstat(dir, { bigint: true }))]));
      for (const item of entries.sort((a,b)=>a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
        if (dir === root && (item.name === '.promptcut' || item.name === '.git')) continue;
        if (++count > 4000) throw new Error('Large project');
        const file = join(dir, item.name);
        if (item.isDirectory()) await walk(file);
        else if (item.isFile()) { if(file !== omit) files.push(file); }
        else throw new Error('Nonregular file');
      }
    }
    await walk(root);
    // These two app-managed inputs can change the picture or sound without
    // changing the timeline. Only descend through real directories.
    async function optionalStat(path) {
      return lstat(path, { bigint: true }).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
    }
    async function directory(path) {
      const info = await optionalStat(path);
      if (info && !info.isDirectory()) throw new Error('Nonregular directory');
      return !!info;
    }
    const state = join(root, '.promptcut');
    if (await directory(state)) {
      const links = join(state, 'media-links.json');
      if (await optionalStat(links)) files.push(links);
      const cache = join(state, 'cache'), masks = join(cache, 'matte');
      if (await directory(cache) && await directory(masks)) await walk(masks);
    }
    if (omit) { const info = await optionalStat(omit); meta.update(JSON.stringify(['omit', omit, info ? facts(info) : 'none'])); }
    // Bound outstanding filesystem requests and keep the digest in traversal
    // order even if metadata for a later asset arrives first.
    for (let i = 0; i < files.length; i += 32) {
      const batch = files.slice(i, i + 32);
      const stats = await Promise.all(batch.map(file => inputMark(file, budget)));
      batch.forEach((file, j) => { hash.update(JSON.stringify([file, stats[j][0]])); meta.update(JSON.stringify([file, stats[j][1]])); });
    }
    return { key: hash.digest('hex'), meta: meta.digest('hex'), at, paths: new Set(omit ? [...files, omit] : files) };
  } catch { return null; }
}

export async function inputStamp(root, ask, timeline, omit = null) {
  return (await inputState(root, ask, timeline, omit))?.key ?? null;
}

// A dependency outside the measured files (linked footage, a LUT elsewhere)
// was read by the render at some moment we did not see: it must not have been
// changed since shortly before the measurement (ctime cannot be set back).
const SETTLED_NS = 2000000000n;
// Whether the inputs stayed exactly as measured from `state` until now: same
// bytes and same generation, so no edit (even one undone) reached the render.
export async function steady(state, root, ask, timeline, sources = [], omit = null, settled = SETTLED_NS) {
  if (!state) return false;
  const now = await inputState(root, ask, timeline, omit);
  if (!now || now.key !== state.key || now.meta !== state.meta) return false;
  try {
    for (const [file] of sources) {
      if (state.paths.has(file)) continue;
      const info = await lstat(file, { bigint: true });
      if (!info.isFile() || info.ctimeNs > state.at - settled || info.mtimeNs > state.at - settled) return false;
    }
    return true;
  } catch { return false; }
}

// What draws and encodes here. A receipt is only used by the same code, the
// same tools and browser and the same fonts on the same system, and only while
// the files on disk are still the ones this process loaded: an app update, a
// dev edit, a new ffmpeg or font, or anything that cannot be read means no
// reuse (null) until Studio starts again with them.
//   Every file is known by its device, inode, mode, size and times (ctime
// cannot be set back), so the check reads no contents. A packaged app is known
// by its archive file and every file unpacked or bundled beside it; libraries
// in node_modules by their versioned real path and manifest.
const LIMIT = 60000;
// Electron shows app.asar as a folder; its own file is what an update replaces.
function raw(read) {
  const was = process.noAsar;
  process.noAsar = true;
  try { return read(); } finally { process.noAsar = was; }
}
const APP = /^(.*[\\/]Resources)[\\/]app\.asar(?:\.unpacked)?(?:[\\/]|$)/i;

export async function buildFacts({ here = dirname(fileURLToPath(import.meta.url)), env = process.env, home = homedir() } = {}) {
  const items = [], seen = new Set();
  const put = (path, ...item) => { if (items.push([path, ...item]) > LIMIT) throw new Error('Too many build files'); };
  const fact = async (path, optional = false) => {
    try { const info = await lstat(path, { bigint: true }); put(path, facts(info)); return info; }
    catch (error) { if (!optional || error.code !== 'ENOENT') throw error; put(path, 'none'); return null; }
  };
  const film = join(here, '..');
  const kernel = dirname(dirname(fileURLToPath(import.meta.resolve('promptcut/kernel/brand-compat'))));
  const resources = (APP.exec(film) ?? APP.exec(kernel))?.[1];
  const archive = resources && join(resources, 'app.asar');
  const inArchive = path => !!archive && (path + sep).startsWith(archive + sep);
  const tree = async (dir, depth = Infinity) => {
    if (inArchive(dir)) return;
    const real = await realpath(dir);
    if (seen.has(real) || inArchive(real)) return;
    seen.add(real);
    if (!(await fact(real)).isDirectory()) return;
    await Promise.all((await readdir(real, { withFileTypes: true })).map(async item => {
      const path = join(real, item.name);
      if (item.name === '.git') return;
      if (item.name === 'node_modules') return modules(path);
      if (item.isSymbolicLink()) { put(path + ' ->', await readlink(path)); return fact(path); }
      if (item.isDirectory() && depth > 0) return tree(path, depth - 1);
      return fact(path);
    }));
  };
  // Libraries: a versioned store path and its manifest; a workspace link in full.
  const modules = async dir => {
    if (!(await fact(dir, true))?.isDirectory()) return;
    await Promise.all((await readdir(dir, { withFileTypes: true })).map(async item => {
      if (item.name.startsWith('.')) return;
      const path = join(dir, item.name);
      if (item.name.startsWith('@')) return modules(path);
      const real = await realpath(path);
      if (inArchive(real)) return;
      if (real.includes(`${sep}node_modules${sep}`)) { put(path + ' ->', real); return fact(join(real, 'package.json'), true); }
      return tree(real);
    }));
  };
  put('system', process.platform, process.arch, release(), osVersion(), process.versions);
  const tools = async () => {
    // The encoders and probes on PATH, as the renderer starts them.
    for (const tool of ['ffmpeg', 'ffprobe']) {
      const names = process.platform === 'win32' ? [tool + '.exe', tool + '.cmd', tool + '.bat'] : [tool];
      let found;
      for (const path of (env.PATH ?? '').split(delimiter).filter(Boolean).flatMap(dir => names.map(name => join(dir, name)))) {
        if (await stat(path).then(info => info.isFile(), () => false)) { found = path; break; }
      }
      if (!found) throw new Error(`No ${tool}`);
      const real = await realpath(found);
      put(tool, found, real);
      await fact(real);
    }
  };
  // The browser pages are drawn in: Playwright's version is in its library; its builds here.
  const browsers = async () => {
    const dir = env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== '0' ? env.PLAYWRIGHT_BROWSERS_PATH
      : process.platform === 'darwin' ? join(home, 'Library', 'Caches', 'ms-playwright')
      : process.platform === 'win32' ? join(env.LOCALAPPDATA ?? home, 'ms-playwright') : join(home, '.cache', 'ms-playwright');
    if (!(await fact(dir, true))?.isDirectory()) return;
    await Promise.all((await readdir(dir, { withFileTypes: true })).map(item =>
      /^chrom/i.test(item.name) && item.isDirectory() ? tree(join(dir, item.name), 1) : fact(join(dir, item.name))));
  };
  // Caption and page fonts come from this machine.
  const fonts = process.platform === 'darwin'
    ? ['/System/Library/Fonts', '/Library/Fonts', join(home, 'Library', 'Fonts')]
    : process.platform === 'win32' ? [join(env.WINDIR ?? 'C:\\Windows', 'Fonts'), join(env.LOCALAPPDATA ?? '', 'Microsoft', 'Windows', 'Fonts')]
    : ['/usr/share/fonts', '/usr/local/share/fonts', join(home, '.fonts'), join(home, '.local', 'share', 'fonts'), '/etc/fonts'];
  const app = async () => {
    if (!resources) return;
    // The archive is one file: another file is another app.
    const info = raw(() => lstatSync(archive, { bigint: true }));
    if (!info.isFile()) throw new Error('Unknown app archive');
    put(archive, facts(info));
    for (const dir of ['app.asar.unpacked', 'runtime']) if (await fact(join(resources, dir), true)) await tree(join(resources, dir));
  };
  await Promise.all([app(), realpath(process.execPath).then(path => fact(path)), tree(film), tree(kernel), tools(), browsers(),
    ...fonts.map(async dir => { if ((await fact(dir, true))?.isDirectory()) await tree(dir, 3); })]);
  put('env', Object.entries(env).filter(([name]) => /^(?:PLAYWRIGHT_|FONTCONFIG_|PROMPTCUT_MAC_CAPTIONS_|PROMPTCUT_LIBRARY$|PROMPTCUT_PLUGINS$)/.test(name)).sort());
  const hash = createHash('sha256');
  for (const item of items.sort((x, y) => x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)) hash.update(JSON.stringify(item, (_, v) => typeof v === 'bigint' ? String(v) : v));
  return hash.digest('hex');
}

// Taken as Studio starts, beside the code it loads. Render workers read the
// files again, so every use checks that nothing moved since.
const loaded = buildFacts().catch(() => null);
export async function buildStamp() {
  const first = await loaded;
  if (!first) return null;
  return await buildFacts().catch(() => null) === first ? first : null;
}

const pairs = value => Array.isArray(value) && value.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(text => typeof text === 'string' && text));

// A few kilobytes in Studio's home: which finished exports and drawn sections
// this build made from which inputs. Never media. Every use checks the build,
// the inputs, the dependencies and the finished files again. `file` unset:
// memory only. `build`: a stamp, or how to take it now (null: no reuse at all).
/** @param {string | null | undefined} file @param {string | null | (() => Promise<string | null>)} [build] */
export function receiptFile(file, build = buildStamp) {
  const now = async () => typeof build === 'function' ? await build() : build;
  const read = stamp => {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      return data && data.version === 2 && data.build === stamp ? data : {};
    } catch { return {}; }
  };
  return {
    build: now,
    // `stamp`: the build the caller has just checked.
    load(name, stamp) { return file && stamp ? read(stamp)[name] : undefined; },
    save(name, value, stamp) {
      if (!file || !stamp) return;
      const text = JSON.stringify({ ...read(stamp), version: 2, build: stamp, [name]: value });
      const temp = `${file}.${process.pid}.tmp`;
      try {
        if (text.length > 2 ** 20) throw new Error('Large receipt');
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(temp, text, { mode: 0o600 });
        renameSync(temp, file);
      } catch {
        // Without a current file nothing stale can be read back later.
        for (const path of [temp, file]) try { rmSync(path, { force: true }); } catch { /* memory only */ }
      }
    },
  };
}

export function recentExports(store = receiptFile()) {
  let kept, keptFor;
  const all = stamp => {
    if (kept && keptFor === stamp) return kept;
    kept = new Map(); keptFor = stamp;
    const saved = store.load('exports', stamp);
    for (const item of Array.isArray(saved) ? saved.slice(-16) : []) {
      const { key, job, sources, files } = item ?? {};
      if (typeof key === 'string' && pairs(sources) && sources.length && pairs(files) && files.length &&
          Array.isArray(job?.outputs) && job.outputs.length === files.length && job.outputs.every((out, i) => out === files[i][0])) {
        kept.set(key, { job: { outputs: job.outputs, encoder: job.encoder ?? null, alpha: job.alpha ?? null, ...(job.colorSkipped ? { colorSkipped: true } : {}) }, sources, files });
      }
    }
    return kept;
  };
  const keep = stamp => store.save('exports', [...all(stamp)].map(([key, { job, sources, files }]) => ({ key, sources, files,
    job: { outputs: job.outputs, encoder: job.encoder, alpha: job.alpha, colorSkipped: job.colorSkipped } })), stamp);
  const valid = async receipt => {
    try {
      for (const [path, before] of receipt.sources) if (signature(path) !== before) return false;
      for (const [file, before] of receipt.files) if (await stamp(file) !== before) return false;
      return true;
    } catch { return false; }
  };
  return {
    async get(key) {
      const build = key && await store.build();
      // Another build on disk than the one running: nothing is reused.
      if (!build) return null;
      const receipt = all(build).get(key);
      if (!receipt) return null;
      if (await valid(receipt)) return receipt.job;
      // Deleted, moved or altered: the person's file is no longer this export.
      if (all(build).get(key) === receipt) { all(build).delete(key); keep(build); }
      return null;
    },
    // Only after the caller checked the inputs stayed as measured (steady).
    async remember(key, job, sources) {
      const build = key && await store.build();
      if (!build || !key || !sources?.length || !job.outputs.length || sources.some(([,sig]) => !sig)) return;
      try {
        const files = await Promise.all(job.outputs.map(async file => [file, await stamp(file)]));
        const receipt = { job, sources, files };
        if (await valid(receipt)) {
          all(build).delete(key);
          all(build).set(key, receipt);
          if (all(build).size > 16) all(build).delete(all(build).keys().next().value);
          keep(build);
        }
      } catch { /* The user may have moved the finished file. */ }
    },
  };
}

// Only the latest render in this Studio can skip drawing unchanged overlays.
// Check the entire project and concrete dependencies again. The one omitted
// VTT file is always redrawn and each part includes its actual caption pixels.
export function captionReceipts(store = receiptFile(), settled = SETTLED_NS) {
  let previous, loadedFor;
  const shaped = entry => typeof entry?.key === 'string' && pairs(entry.sources) && Array.isArray(entry.parts) &&
    entry.parts.every(part => typeof part?.base === 'string' && typeof part?.key === 'string');
  return async (root, ask, timeline, src) => {
    if (typeof src !== 'string' || !/^captions\/[^/\\]+\.vtt$/i.test(src)) return null;
    const omit = join(root,src);
    const build = await store.build();
    const state = build ? await inputState(root,ask,timeline,omit) : null;
    if (!state) return null;
    const { key } = state;
    if (loadedFor !== build) {
      loadedFor = build;
      previous = undefined;
      const saved = store.load('sections', build);
      if (shaped(saved)) previous = { key: saved.key, sources: saved.sources, parts: saved.parts.map(({ base, key }) => ({ base, key })) };
    }
    const valid = entry => entry?.key===key && entry.sources.every(([file,was])=>was && signature(file)===was);
    const prior = valid(previous) ? previous : null;
    return {
      parts: prior?.parts,
      async remember(result) {
        if (!result.cacheable || !result.videoParts || !result.dependencySignatures) return;
        const inputs = new Map([...(prior?.sources ?? []), ...result.dependencySignatures]);
        inputs.delete(omit);
        const receipt = {key, sources:[...inputs], parts:result.videoParts};
        // The same build, and the files exactly as measured, start to end.
        if (await store.build() === build && await steady(state,root,ask,timeline,[...inputs, ...result.dependencySignatures],omit,settled) && valid(receipt)) {
          previous=receipt;
          store.save('sections', shaped(receipt) ? receipt : null, build);
        }
      }
    };
  };
}
