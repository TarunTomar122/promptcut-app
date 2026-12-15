import { currentLibraryPath } from 'promptcut/kernel/brand-compat';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { HttpError, library, readable } from 'promptcut/plugin-server';
import { readAssetSource, restrictions } from 'promptcut/kernel/server/asset-sources';
import { isAnimatedStill } from 'promptcut/kernel/still-media';
import { checkArgs, runGet } from 'promptcut/kernel/server/get';
import { takeSaved } from 'promptcut/kernel/server/saved';
import { STYLED_TEMPLATES, readBrollStyle, refreshKits, withBrollStyle } from './broll-style.mjs';
import { hash } from './layers.mjs';
import { round } from './planner.mjs';
import { publishBrollAssets, SOURCE_SUFFIX } from './broll-assets.mjs';
import { probeVideo, withScratch } from './speech.mjs';
import { OWNER } from './state.mjs';
import { checkedRange, pictureSpans, wordsForRange } from './broll-words.mjs';

const TRACK = 'data-promptcut-broll';
const KEYS = 'data-promptcut-broll-keys';
const GENERATED_ID = 'data-promptcut-broll-generated-id';
export const BROLL_OWNER = 'data-promptcut-broll-owner';
const HOLD = 2;
const MEDIA_COUNTS = { 'tweet-highlight': 1, 'screenshot-zoom': 1, 'app-icon-pop': 3, 'gif-reaction': 1, 'meme-cut': 1, 'sticker-title': 0, stat: 0, versus: 0, list: 0 };
const FETCH_TEMPLATE = { 'post-shot': 'tweet-highlight', 'web-shot': 'screenshot-zoom', 'app-icon': 'app-icon-pop',
  'gif-search': 'gif-reaction', 'image-search': 'meme-cut', 'video-search': 'meme-cut' };
const PROVIDERS = { 'post-shot': ['web-shots'], 'web-shot': ['web-shots'], 'app-icon': ['itunes'], 'gif-search': ['commons', 'openverse'],
  'image-search': ['commons', 'openverse'], 'video-search': ['commons'] };
const CAPTURES = new Set(['web-shot', 'post-shot']);
const MOVING = /\.(?:mp4|m4v|mov|webm)$/i;
const STILL = /\.(?:png|jpe?g|webp|avif|svg)$/i;
const key = (text) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').trim();
const seconds = (n) => `${round(n)}s`;

function optionsFor(request) {
  const { verb, term, selector, via } = request;
  if (!Object.hasOwn(PROVIDERS, verb) || (via && !PROVIDERS[verb].includes(via))) {
    throw new HttpError(400, 'Choose a public B-roll provider.');
  }
  const args = CAPTURES.has(verb) ? { url: term, ...(selector ? { selector } : {}) } : { prompt: term };
  return { args, via: via ?? PROVIDERS[verb][0] };
}

async function acquire(staged, request, signal, get) {
  const { args, via } = optionsFor(request);
  const folder = await mkdtemp(join(staged, 'asset-'));
  const reply = await get(folder, request.verb, args, { via, signal });
  const at = reply.lastIndexOf('\n{');
  const { images, clips, warning } = JSON.parse(at >= 0 ? reply.slice(at + 1) : reply);
  const item = (images ?? clips)?.[0];
  if (!item?.src) throw new HttpError(422, `${request.verb} returned no usable asset.`);
  const asset = { folder, path: item.src };
  return { asset, warning, pending: [asset, ...(item.poster ? [{ folder, path: item.poster }] : [])] };
}

/**
 * Searches begun before the shot that wants one is made (`begin(request)`, each given its own `limit`), so several
 * are under way at once while shots are still made one after another. The `get` it gives makeBrollClips takes the
 * search begun for the same request (the files it got moved into the folder asked for, its error thrown) or searches
 * then: what is placed is what searching then finds. `end()` stops and throws away the ones never taken.
 */
export function searchAhead(staged, { signal, get = runGet, limit = 8_000 } = {}) {
  const begun = new Map();
  const done = new AbortController();
  const keyOf = (verb, args, via) => JSON.stringify([verb, args, via]);
  const drop = async (job) => {
    const { folder } = await job;
    if (folder) await rm(folder, { recursive: true, force: true });
  };
  return {
    begin(request) {
      const { args, via } = optionsFor(request);
      const key = keyOf(request.verb, args, via);
      if (begun.has(key)) return;
      const stop = AbortSignal.any([AbortSignal.timeout(limit), done.signal, ...(signal ? [signal] : [])]);
      begun.set(key, (async () => {
        let folder;
        try {
          folder = await mkdtemp(join(staged, 'asset-'));
          return { folder, reply: await get(folder, request.verb, args, { via, signal: stop }) };
        } catch (error) { return { folder, error }; }
      })());
    },
    async get(folder, verb, args, options) {
      const key = keyOf(verb, args, options?.via);
      const job = begun.get(key);
      if (!job) return get(folder, verb, args, options);
      begun.delete(key);
      const found = await job;
      if (found.error) {
        await drop(job);
        throw found.error;
      }
      for (const name of await readdir(found.folder)) await rename(join(found.folder, name), join(folder, name));
      await drop(job);
      return found.reply;
    },
    async end() {
      const left = [...begun.values()];
      begun.clear();
      done.abort();
      await Promise.all(left.map(drop));
    },
  };
}

export async function brollSource(root, path, motionAllowed) {
  if (!/^assets\/(?!\.)[^\\?#]+$/iu.test(path) || (!STILL.test(path) && !(motionAllowed && MOVING.test(path)))) {
    throw new HttpError(400, `Choose a compatible image or licensed MP4/MOV/WebM under assets/: ${path}`);
  }
  const file = readable(root, path);
  if (!(await stat(file)).isFile()) throw new HttpError(400, `No such media file: ${path}`);
  let source = null;
  try { source = await readAssetSource(readable(root, path + SOURCE_SUFFIX)); } catch { /* a local import may not have a sidecar */ }
  if (source && (/giphy|klipy/i.test(source.provider)
    || [source.source_url, source.page_url].some((url) => url && /(^|\.)(giphy\.com|klipy\.com)$/i.test(new URL(url).hostname)))) {
    throw new HttpError(400, 'GIPHY and KLIPY results are discovery only. Choose a local or licensed alternative.');
  }
  if (source && (restrictions(source).nd || restrictions(source).nc)) {
    throw new HttpError(400, 'Use media licensed for editing and commercial use in the B-roll kit.');
  }
  if (source?.license === 'unknown' && !['web-shot', 'post-shot', 'screenshot', 'browser-screenshot'].includes(source.kind)) {
    throw new HttpError(400, 'The web asset needs a recorded licence before placing it.');
  }
  return { file, source };
}

async function inspectAsset(root, path, motionAllowed, signal) {
  const { file, source } = await brollSource(root, path, motionAllowed);
  const content = createHash('sha256');
  if (MOVING.test(path)) {
    for await (const chunk of createReadStream(file, { signal })) content.update(chunk);
  } else {
    const bytes = await readFile(file);
    if (isAnimatedStill(bytes)) throw new HttpError(400, 'Animated B-roll images need a seekable MP4 or WebM.');
    content.update(bytes);
  }
  const address = source?.kind === 'post-shot' ? source.page_url : source?.source_url;
  return { path, source, keys: [content.digest('hex').slice(0, 24), ...(address ? [hash(address)] : [])] };
}

function cueAt(words, phrase, cursor, to) {
  if (!words.length) throw new HttpError(422, `There are no spoken words in the selected range to find “${phrase}”. Place the shot with start (film seconds) instead of cue.`);
  const query = key(phrase).split(/\s+/);
  const tokens = words.flatMap((word) => key(word.text).split(/\s+/).filter(Boolean).map((text) => ({ ...word, text })));
  const spot = tokens.findIndex((word, i) => word.start >= cursor && word.start < to
    && query.every((text, k) => {
      const next = tokens[i + k];
      return next?.text === text && (next.anchorId ?? next.clipId) === (word.anchorId ?? word.clipId);
    }));
  if (spot < 0) throw new HttpError(422, `Could not find “${phrase}” in the selected word timings.`);
  return tokens[spot].start;
}

// Only the saved animations need a fixed hold after the last entrance.
function templateOf(shot) {
  const decorated = shot.region || shot.zoom || shot.labels?.length;
  return shot.template ?? (decorated && shot.fetch?.length ? FETCH_TEMPLATE[shot.fetch[0].verb] : undefined);
}

// A source in/out selection (sourceStart + sourceEnd) on a direct video gives the shot its length at normal speed.
function withSourceOut(shot, start) {
  if (shot.sourceEnd == null) return shot;
  const { sourceStart: from, sourceEnd: out } = shot;
  if (!Number.isFinite(from) || !Number.isFinite(out)) throw new HttpError(400, 'A sourceEnd needs a sourceStart on the same video shot.');
  if (round(out) <= round(from)) throw new HttpError(400, 'Set sourceEnd after sourceStart.');
  const end = round(start + round(out) - round(from));
  if (shot.end !== undefined && Math.abs(round(shot.end) - end) > .001) {
    throw new HttpError(400, `The shot end must match its source selection (${seconds(round(out) - round(from))} long). Give end or sourceEnd, not both.`);
  }
  return { ...shot, end };
}

export function planShots(shots, from, to, words) {
  let cursor = from, defaultStart = from;
  const plan = shots.map((given) => {
    if (given.cue !== undefined && given.start !== undefined) throw new HttpError(400, 'Use either cue or start for a shot.');
    const start = given.cue ? cueAt(words, given.cue, cursor, to) : round(given.start ?? defaultStart);
    const shot = withSourceOut(given, start);
    if (!Number.isFinite(start) || start < cursor || start >= to) throw new HttpError(400, 'Shot starts must be ordered within the selected range.');
    cursor = round(shot.end ?? start + .001);
    defaultStart = round(shot.end ?? start + HOLD);
    return { ...shot, start };
  });
  return plan.map((shot, i) => {
    const stop = plan[i + 1]?.start ?? to;
    const end = round(shot.end ?? stop);
    const length = round(end - shot.start);
    if (!Number.isFinite(length) || length <= 0 || end > stop) throw new HttpError(400, 'Give each shot a positive duration inside its range without overlapping the next shot.');
    if (!templateOf(shot) && !shot.emphasis) return { ...shot, end, length, accent: 0 };
    if (length < HOLD) throw new HttpError(400, 'A template or emphasis needs two seconds within its range.');
    const emphasis = shot.emphasis ? cueAt(words, shot.emphasis, shot.start, end) - shot.start : Math.min(.55, length - HOLD);
    if (round(emphasis) > length - HOLD + 1e-7) throw new HttpError(400, 'The emphasis word needs two seconds to hold. Extend the shot or choose an earlier word.');
    return { ...shot, end, length, accent: round(emphasis) };
  });
}

const style = (prop, value) => ({ at: ':root', style: { [prop]: value } });
const wordsAt = (at, text) => ({ at, text });
const urlFrom = (page, asset) => `url("${posix.relative(posix.dirname(page), asset).split('/').map(encodeURIComponent).join('/')}")`;
const clipEnd = (clip) => clip.time?.length === 2
  ? round((clip.at ?? 0) + (clip.time[1] - clip.time[0]) / (clip.speed ?? 1)) : Infinity;
const existsIn = (clip, from, to) => (clip.at ?? 0) < to && clipEnd(clip) > from;
const managed = (track) => track.attrs?.[TRACK] === '1' || Boolean(track.attrs?.[BROLL_OWNER]);

export function brollOccupied(value, from, to) {
  return value.tracks.some((track) => track.clips.some((clip) => {
    const libraryPage = /(?:^|\/)saved\/promptcut\/broll-[\w-]+\//.test(currentLibraryPath(clip.src));
    return (managed(track) || libraryPage || clip.attrs?.[KEYS]) && existsIn(clip, from, to);
  }));
}

export function isAutoBroll(track, clip, owner) {
  const explicit = clip.attrs?.[BROLL_OWNER];
  return explicit ? explicit === owner && clip.attrs[GENERATED_ID] === clip.id
    : track.attrs?.[BROLL_OWNER] === owner && !track.attrs?.['data-promptcut-broll-ownership']
      && Boolean(clip.attrs?.[KEYS]) && /^broll-/.test(clip.id);
}

export function stripAutoBroll(value, owner) {
  value.tracks = value.tracks.flatMap((track) => {
    const clips = track.clips.filter((clip) => !isAutoBroll(track, clip, owner));
    if (!clips.length && !track.clips.length && track.attrs?.[BROLL_OWNER] === owner && !track.locked) return [];
    if (clips.length === track.clips.length) return [track];
    if (track.locked) throw new HttpError(409, 'Unlock the Auto Cut B-roll track before reapplying modules.');
    if (!clips.length && track.attrs?.[BROLL_OWNER] === owner) return [];
    return [{ ...track, clips }];
  });
}

function validateProps(template, shot) {
  const label = shot.label ?? '';
  if (shot.region && !['tweet-highlight', 'screenshot-zoom'].includes(template)) throw new HttpError(400, 'Region is for a post or screenshot.');
  if (shot.region) {
    const { x, y, w, h } = shot.region;
    if (!(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 100 && y + h <= 100)) {
      throw new HttpError(400, 'The highlight region must be inside the original image (0–100%).');
    }
  }
  if (template === 'stat' && (!Number.isFinite(shot.value) || !shot.source?.trim() || !label.trim())) {
    throw new HttpError(400, 'A stat needs a value, label and source.');
  }
}

function overridesFor(template, shot, page, assets) {
  const overrides = [style('--accent-at', seconds(shot.accent)), style('--last-entry', seconds(shot.length - HOLD))];
  const label = shot.label ?? '';
  const labels = shot.labels ?? [];
  if (template === 'app-icon-pop') {
    for (let i = 0; i < 3; i++) {
      overrides.push({ at: `#media${i + 1}`, style: { 'backgroundImage': assets[i] ? urlFrom(page, assets[i].path) : 'none' } });
      overrides.push(wordsAt(`#label${i + 1}`, labels[i] ?? (i === 0 ? label : '')));
    }
  } else {
    if (assets[0]) {
      const asset = assets[0].path;
      const property = MOVING.test(asset) ? '--motion' : 'backgroundImage';
      overrides.push({ at: '#media1', style: { [property]: urlFrom(page, asset) } });
    }
    overrides.push(wordsAt('#label', label || labels[0] || ''));
    if (['sticker-title', 'versus', 'list'].includes(template)) overrides.push(wordsAt('#label2', labels[1] ?? ''));
    if (template === 'list') overrides.push(wordsAt('#label3', labels[2] ?? ''));
  }
  if (shot.region) {
    const { x, y, w, h } = shot.region;
    overrides.push({ at: ':root', style: { '--x': `${x}%`, '--y': `${y}%`, '--w': `${w}%`, '--h': `${h}%` } });
  } else if (['tweet-highlight', 'screenshot-zoom'].includes(template)) {
    overrides.push({ at: ':root', style: { '--w': '0%', '--h': '0%', '--zoom': '1' } });
  }
  // Focus the requested region without also cropping the surrounding text or drawing a second pointer.
  // These overrides apply only to newly placed shots, so saved edits keep their original framing.
  if (template === 'screenshot-zoom' && shot.region) {
    overrides.push(style('--zoom', String(shot.zoom ?? 1)), { at: '.arrow', style: { display: 'none' } });
  }
  if (template === 'stat') {
    overrides.push(style('--value', String(shot.value)), style('--suffix', shot.suffix ?? ''), wordsAt('#source', shot.source));
  }
  return overrides;
}

function boxFor(stage, shot) {
  const { w, h } = stage;
  if (shot.placement !== 'pip') return undefined;
  const scale = shot.pipScale ?? (h > w ? .52 : .36);
  const width = Math.round(w * scale), height = Math.round(h * scale);
  const corner = shot.corner ?? 'top-right';
  return { w: width, h: height,
    x: corner.endsWith('right') ? Math.round(w * .94) - width : Math.round(w * .06),
    y: corner.startsWith('top') ? Math.round(h * .08) : Math.round(h * .90) - height };
}

export async function makeBrollClips(root, value, plan, { signal, get = runGet, staged } = {}) {
  // A long take can supply several distinct cutaways. Keep the same content and
  // provenance keys as old projects, checking source intervals for direct video.
  const seen = new Map();
  const remember = (key, range) => {
    if (!seen.has(key)) seen.set(key, []);
    seen.get(key).push(range);
  };
  for (const track of value.tracks) for (const clip of track.clips) {
    for (const key of (clip.attrs?.[KEYS] ?? '').split(' ').filter(Boolean)) {
      remember(key, MOVING.test(clip.src) && clip.time?.length === 2 ? clip.time : null);
    }
  }
  const inspected = new Map(), probes = new Map();
  const direct = new Set(value.tracks.flatMap((track) => track.clips.map((clip) => clip.src)));
  const used = new Set(value.tracks.flatMap((track) => track.clips.map((clip) => clip.id)));
  const clips = [], assets = [], pending = [], warnings = [];
  const saved = new Map();
  let kitStyle;
  const addKeys = (keys, shot, path) => {
    const start = shot?.sourceStart ?? 0;
    const range = path && MOVING.test(path) && !templateOf(shot) ? [start, round(start + shot.length)] : null;
    const repeats = (prior) => !range || !prior || (range[0] < prior[1] && prior[0] < range[1]);
    if (keys.some((item) => seen.get(item)?.some(repeats)) || new Set(keys).size !== keys.length) {
      throw new HttpError(409, 'This B-roll asset or graphic already appears in the film. Choose a different one.');
    }
    for (const item of keys) remember(item, range);
    return keys;
  };
  const prepared = [];
  for (const shot of plan) {
    signal?.throwIfAborted();
    /* a page of the agent's own (an animation it designed for this moment): placed as it is, nothing fetched */
    if (shot.page !== undefined) {
      if (shot.template || shot.assets?.length || shot.fetch?.length || shot.fit || shot.sourceStart != null) throw new HttpError(400, 'A page shot takes no template, assets or fetch.');
      const path = posix.normalize(String(shot.page).replace(/^\.\//, ''));
      if (!/\.html?$/i.test(path) || path === 'film.html') throw new HttpError(400, 'A page shot is an .html page of the project, other than film.html.');
      let file;
      try { file = readable(root, path); } catch (error) { throw new HttpError(400, `${path} is not a file of the project (${error.message}).`); }
      if (!(await stat(file).catch(() => null))?.isFile()) throw new HttpError(404, `There is no page ${path} in the project. Write it first.`);
      if (direct.has(path)) throw new HttpError(409, 'This page already appears in the film.');
      // Read only the header. A page can carry megabytes of embedded media.
      const handle = await open(file, 'r');
      let viewport;
      try {
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(64 * 1024));
        const head = buffer.toString('utf8', 0, bytesRead);
        if (head.includes('/* pc-unfinished-scene */')) throw new HttpError(400, 'Replace the scene contact sheet with your shot in draw() before inserting.');
        viewport = (await library('film')).pageViewport(head);
      } finally { await handle.close(); }
      prepared.push({ shot, page: path, viewport, records: [], keys: addKeys([hash(`page ${path}`)]) });
      continue;
    }
    // Older plans can imply a kit through its drawing instructions. A search alone is just media.
    const template = templateOf(shot);
    if (template && !Object.hasOwn(MEDIA_COUNTS, template)) throw new HttpError(400, 'Unknown B-roll template.');
    if (template && (shot.fit || shot.sourceStart != null)) throw new HttpError(400, 'Use fit or sourceStart on a direct media shot.');
    const max = template ? MEDIA_COUNTS[template] : 1;
    const count = (shot.assets?.length ?? 0) + (shot.fetch?.length ?? 0);
    if (count > max || (max > 0 && count < 1)) throw new HttpError(400, template
      ? `${template} needs ${max === 3 ? 'one to three assets' : 'one asset'}.`
      : 'Supply one asset or search per shot, or design a page for a composition.');
    const labels = shot.labels ?? [];
    if ((!max && template !== 'stat' && !(shot.label || labels[0]))
      || (['list', 'versus'].includes(template) && !labels[1])) throw new HttpError(400, `Supply the words for ${template}.`);
    validateProps(template, shot);
    const motionAllowed = !template || ['gif-reaction', 'meme-cut'].includes(template);
    for (const request of shot.fetch ?? []) {
      const { args } = optionsFor(request);
      await checkArgs(root, request.verb, args);
      if (!motionAllowed && ['gif-search', 'video-search'].includes(request.verb)) throw new HttpError(400, `${template} needs a still image.`);
    }
    const records = await Promise.all((shot.assets ?? []).map((path) => {
      if (direct.has(path) && !(MOVING.test(path) && !template && shot.sourceStart != null)) {
        throw new HttpError(409, 'This asset already appears in the film. For another video excerpt, supply sourceStart.');
      }
      const key = `${motionAllowed}:${path}`;
      if (!inspected.has(key)) inspected.set(key, inspectAsset(root, path, motionAllowed, signal));
      return inspected.get(key);
    }));
    const keys = records.flatMap((record) => record.keys);
    if (!max) keys.push(hash(key([shot.label || labels[0], ...labels.slice(1), shot.value, shot.suffix].filter((item) => item != null).join(' '))));
    addKeys(keys, shot, records[0]?.path);
    prepared.push({ shot, template, motionAllowed, records, keys });
  }
  /* every shot's assets fetched at once (four at a time), each run to its end; then taken shot by shot, request by
     request, so the first error thrown is the one fetching them one after another would have thrown */
  const fetchJobs = prepared.flatMap((item, shotIdx) => (item.shot.fetch ?? []).map((request, reqIdx) => ({ shotIdx, reqIdx, item, request })));
  const fetchedByShot = prepared.map(() => []);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, fetchJobs.length) }, async () => {
    while (next < fetchJobs.length) {
      const job = fetchJobs[next++];
      try {
        signal?.throwIfAborted();
        const acquired = await acquire(staged, job.request, signal, get);
        const record = await inspectAsset(acquired.asset.folder, acquired.asset.path, job.item.motionAllowed, signal);
        fetchedByShot[job.shotIdx][job.reqIdx] = { acquired, record };
      } catch (error) {
        fetchedByShot[job.shotIdx][job.reqIdx] = { error };
      }
    }
  }));
  for (const [shotIdx, { shot, template, page, viewport, records, keys }] of prepared.entries()) {
    signal?.throwIfAborted();
    if (page) {
      const stage = value.stage ?? { w: 1920, h: 1080 };
      let id = `broll-${posix.basename(page).replace(/\.html?$/i, '').replace(/[^a-z0-9-]+/gi, '-').toLowerCase()}`;
      while (used.has(id)) id += '-2';
      used.add(id);
      // Layout and placement are independent. Fit the complete design, even when
      // window.film reports a different native size once the page has loaded.
      const box = boxFor(stage, shot) ?? { x: 0, y: 0, w: stage.w, h: stage.h };
      clips.push({ id, src: page, at: shot.start, time: [0, shot.length], size: viewport ?? { ...stage }, box,
        attrs: { [KEYS]: keys.join(' '), title: shot.label || posix.basename(page) } });
      continue;
    }
    for (const entry of fetchedByShot[shotIdx]) {
      if (entry.error) throw entry.error;
      const { acquired: { pending: files, warning }, record } = entry;
      keys.push(...addKeys(record.keys, shot, record.path));
      records.push(record);
      pending.push(...files);
      if (warning) warnings.push(warning);
    }
    const stage = value.stage ?? { w: 1920, h: 1080 };
    const signature = hash(JSON.stringify([shot, records.map(({ path }) => path)]));
    let id = `broll-${template ?? 'media'}-${signature.slice(0, 12)}`;
    while (used.has(id)) id += '-2';
    used.add(id);
    const base = { id, at: shot.start, box: boxFor(stage, shot) };
    const attrs = { [KEYS]: keys.join(' '), title: shot.label || template || posix.basename(records[0].path) };
    if (!template) {
      const src = records[0].path;
      const moving = MOVING.test(src);
      const from = shot.sourceStart ?? 0;
      if (!Number.isFinite(from) || from < 0 || (!moving && from)) throw new HttpError(400, 'Only a video can start inside the source.');
      const to = round(from + shot.length);
      if (moving) {
        const folder = fetchedByShot[shotIdx][0]?.acquired.asset.folder ?? root;
        const file = readable(folder, src);
        if (!probes.has(file)) probes.set(file, probeVideo(file));
        const { duration } = await probes.get(file);
        if (to > duration + .001) throw new HttpError(400, `The source ends at ${round(duration)}s. Shorten this shot or choose a longer video.`);
      }
      const fit = shot.fit === 'cover' ? 'cover' : 'contain';
      clips.push({ ...base, src, time: [from, to], ...(moving ? { volume: 0 } : {}),
        style: `object-fit: ${fit}; background-color: black`, attrs });
    } else {
      if (!saved.has(template)) {
        const entry = await takeSaved(root, `promptcut/broll/${template}`);
        if (!entry.clip) throw new HttpError(500, `B-roll kit entry missing: ${template}`);
        await refreshKits(root);
        saved.set(template, entry.clip);
      }
      const entry = saved.get(template);
      const overrides = overridesFor(template, shot, entry.src, records);
      clips.push({ ...entry, ...base, time: [0, shot.length], size: { ...stage },
        attrs: { ...entry.attrs, ...attrs }, overrides: STYLED_TEMPLATES.includes(template)
          ? withBrollStyle(overrides, kitStyle ??= await readBrollStyle(root)) : overrides });
    }
    assets.push(...records.map(({ path, source }) => ({ path, source })));
    for (const { source } of records) {
      if (source?.warning) warnings.push(source.warning);
      else if (source?.provider === 'itunes' && source.license) warnings.push(source.license);
    }
  }
  return { clips, assets, pending, warnings: [...new Set(warnings)] };
}

export function mountBroll(value, clips, owner, previous) {
  if (!clips.length) return;
  const index = value.tracks.findIndex((track) => !track.captions && (!owner || track.attrs?.[TRACK] !== '1'));
  const attrs = owner ? { [BROLL_OWNER]: owner, [OWNER]: owner, 'data-promptcut-broll-ownership': 'clip', title: 'Auto Cut B-roll' } : { [TRACK]: '1', title: 'B-roll' };
  const tagged = clips.map((clip) => ({ ...clip, attrs: { ...clip.attrs, ...(owner ? { [BROLL_OWNER]: owner } : {}), [GENERATED_ID]: clip.id } }));
  const track = owner ? value.tracks.find((row) => row.attrs?.[BROLL_OWNER] === owner) :
    value.tracks.find((row) => row.attrs?.[TRACK] === '1' && !row.locked && !row.hidden
      && clips.every((clip) => row.clips.every((item) => !existsIn(item, clip.at, clipEnd(clip)))));
  if (track) {
    track.clips.push(...tagged);
    if (owner) track.attrs['data-promptcut-broll-ownership'] = 'clip';
  } else value.tracks.splice(index < 0 ? value.tracks.length : index, 0, { ...previous, clips: tagged, attrs: { ...attrs, ...previous?.attrs, ...(owner ? { 'data-promptcut-broll-ownership': 'clip' } : {}) } });
}

function clearRange(value, from, to) {
  const removed = [];
  value.tracks = value.tracks.filter((track) => {
    if (!track.clips.some((clip) => clip.attrs?.[KEYS])) return true;
    track.clips = track.clips.filter((clip) => {
      if (!clip.attrs?.[KEYS] || !existsIn(clip, from, to)) return true;
      if (clip.attrs[GENERATED_ID] && clip.attrs[GENERATED_ID] !== clip.id) return true;
      if (track.locked) throw new HttpError(409, 'Unlock the B-roll track before changing it.');
      if ((clip.at ?? 0) < from || clipEnd(clip) > to) throw new HttpError(409, 'Select the whole B-roll clip before replacing or removing it.');
      removed.push(clip.id);
      return false;
    });
    return track.clips.length > 0 || !managed(track);
  });
  return removed;
}

function checkCoverage(spans, start, end) {
  let covered = start;
  for (const span of [...spans].sort((a, b) => a.at - b.at)) {
    if (span.at > covered + .001) break;
    covered = Math.max(covered, span.end);
  }
  if (covered + .001 < end) throw new HttpError(400, 'Choose a range over existing video. The B-roll overlays the footage without extending the film.');
}

export async function previewBroll(root, film, times, timeline) {
  try {
    const { look } = await film.drawing();
    const result = await look([root, ...times.map(String)], { root, timeline, offline: true });
    const contactSheet = result.files?.find((path) => path.endsWith('.png'));
    if (!result.ok || !contactSheet) return { reviewError: result.lines.join('\n') };
    return { contactSheet, sampleTimes: times, review: result.lines };
  } catch (error) {
    return { reviewError: error.message };
  }
}

function sampleTimes(plan) {
  // Show every shot. For short sequences include the exit as well, when
  // captions or an animation can differ substantially from the opening.
  return [...new Set(plan.flatMap(({ start, end, length, accent }) => {
    const at = (offset) => Math.min(round(end - .001), round(start + offset));
    const middle = at(Math.max(length / 2, accent ? accent + .4 : 0));
    if (plan.length > 3) return [middle];
    const late = at(length - Math.min(.12, length / 5));
    return plan.length === 1 ? [at(Math.min(.10, length / 5)), middle, late] : [middle, late];
  }))];
}

export async function changeBroll(root, input, operation, options = {}) {
  const edit = (signal = options.signal) => withScratch((staged) => changeRange(root, input, operation, { ...options, signal, staged }));
  // The read-only review must not hold the project's edit queue or block Undo.
  const result = await (options.edit ? options.edit(edit) : edit());
  if (result.stopped) throw new HttpError(409, 'B-roll stopped. Leave this section as it is.');
  if (!result.receipt) return result;
  const { receipt, samples, timeline, film } = result;
  const review = samples.length ? await (options.preview ?? previewBroll)(root, film, samples, timeline) : {};
  // Rendering doesn't lock the timeline. An undo or another edit takes
  // precedence over this snapshot, even when the renderer succeeded.
  const stale = samples.length > 0 && (await film.readProjectFilm(root)).rev !== receipt.revision;
  if (stale) receipt.warnings.push('The timeline changed during review. These frames show an earlier edit. Read the current timeline and respect any undo. Do not repeat this action.');
  return { ...receipt, ...review, ...(stale ? { stale: true } : {}),
    ...(receipt.warnings.length ? { review: [...(review.review ?? []), ...receipt.warnings] } : {}) };
}

async function changeRange(root, input, operation, options) {
  options.signal?.throwIfAborted();
  const [from, to] = checkedRange(input);
  const film = await library('film');
  const current = await film.readProjectFilm(root);
  if (!current.value || current.problems.length) throw new HttpError(409, 'Open a valid film with video first.');
  const value = structuredClone(current.value);
  const removed = operation === 'add' ? [] : clearRange(value, from, to);
  if (operation === 'replace' && !removed.length) throw new HttpError(404, 'No B-roll clip in the selected range. Use broll-add.');
  let batch = { clips: [], assets: [], pending: [], warnings: [] };
  let plan = [];
  if (operation !== 'remove') {
    const needsWords = input.shots.some(({ cue, emphasis }) => cue || emphasis);
    const words = needsWords ? (await wordsForRange(root, input, current, options.signal)).words : [];
    plan = planShots(input.shots, from, to, words);
    if (plan.some(({ start, end }) => brollOccupied(value, start, end))) {
      throw new HttpError(409, 'There is B-roll here already. Select the complete clips to replace or choose a free range.');
    }
    const spans = await pictureSpans(root, film, value, { from, to });
    for (const { start, end } of plan) checkCoverage(spans, start, end);
    batch = await makeBrollClips(root, value, plan, options);
    mountBroll(value, batch.clips);
  }
  if (!removed.length && !batch.clips.length) return { from, to, removed, revision: current.rev };
  const next = film.readFilmFile(film.filmHtml(value, current.text));
  if (!next.value || next.problems.length) throw new HttpError(422, next.problems.join('\n'));
  options.signal?.throwIfAborted();
  const commit = await publishBrollAssets(root, batch.pending, () => film.changeProjectFilm(root, (_, latest) => {
    options.signal?.throwIfAborted();
    if (current.rev !== latest.rev) throw new HttpError(409, 'The film changed during B-roll preparation. Retry on the current edit.');
    options.onCommit?.();
    return { value: next.value };
  }));
  if (commit.rev !== commit.current.rev) options.onHistory?.({ before: commit.current, after: { text: commit.text, rev: commit.rev } });
  const samples = plan.length ? sampleTimes(plan) : [];
  const receipt = { from, to, removed, revision: commit.rev,
    added: batch.clips.map((clip, i) => ({ id: clip.id, link: `film.html#${clip.id}`, from: clip.at, to: clipEnd(clip),
      ...(templateOf(plan[i]) ? { template: templateOf(plan[i]) } : plan[i].page ? { page: clip.src }
        : { src: clip.src, ...(MOVING.test(clip.src) ? { sourceStart: clip.time[0], sourceEnd: clip.time[1] } : {}) }) })),
    assets: batch.assets, warnings: batch.warnings };
  return { receipt, samples, timeline: commit.text, film };
}
