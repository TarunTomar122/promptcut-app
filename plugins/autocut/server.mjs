import { publicUrl } from 'promptcut/kernel/public-network';
import { checkPicture, fetchVideo } from './like-video/reference.mjs';
import { trackSettings, changeTrack } from './track.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { checkJson } from 'promptcut/kernel/json-schema';
import { HttpError, library, readable, readJson } from 'promptcut/plugin-server';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, relative, sep } from 'node:path';
import { Worker } from 'node:worker_threads';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { LOOK_NAMES, LOOKS, RECIPES } from './recipes.mjs';
import { probeVideo } from './speech.mjs';
import { findSpots } from './spots.mjs';
import { bundledLook } from 'promptcut/kernel/server/library';
import { applyModules, captionsNow, getModules, inspectPlan, placeSource, previewLayers, readTakes } from './edit.mjs';
import { mixSound, saidMix, soundSetting, soundSignature } from './sound.mjs';
import { customPrompt, customSpec, isBrollStyle, readBrollStyle, readCustomStyle, refreshKits, styledClip, stylesOf, withBrollStyle, withBrollStyleMeta, writeCustomStyle } from './broll-style.mjs';
import { directionState } from 'promptcut/kernel/broll-direction';
import { directions, changeDirection } from './directions.mjs';
import { studyDirection } from './study-direction.mjs';
import { getReference } from './reel/reference.mjs';
import { askAgent } from './agent.mjs';

/** ffmpeg, its answer awaited. */
const runFfmpeg = (args) => promisify(execFile)('ffmpeg', args, { windowsHide: true, timeout: 60_000 });
import { stepOnto } from './step-onto.mjs';
import { arrangeBroll, arrangeStatus } from './arrange.mjs';
import { installLook, withLookFile } from './looks.mjs';
import { cuttableVideos, readAutoCutState } from './state.mjs';
import { makeReel, readReel, REEL_INPUT, TalkingHead } from './reel/index.mjs';
import { makeLaunchFilm } from './launch/index.mjs';
import { LIKE_VIDEO_INPUT, makeLikeVideo, readLikeVideo, SAVED as LIKE_VIDEO_SAVED } from './like-video/index.mjs';
import { listenFile, MUSIC_TRACK, pickMusic, shownChoices } from './like-video/music-pick.mjs';

const LAUNCH_INPUT = Object.freeze({
  type: 'object',
  properties: {
    screenRecordings: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 4096 }, maxItems: 20 },
    name: { type: 'string', minLength: 1, maxLength: 80 },
    logo: { type: 'string', minLength: 1, maxLength: 4096 },
    source: { type: 'string', minLength: 1, maxLength: 4096 },
    fresh: { type: 'boolean' },
  },
  additionalProperties: false,
});
import manifest from './plugin.json' with { type: 'json' };
export { history } from './history.mjs';

const actions = manifest.extensions['dev.promptcut'].actions;
const selection = { clipId: actions.plan.input.properties.clipId, source: actions.plan.input.properties.source };
const using = (properties) => ({ type: 'object', properties, additionalProperties: false });
const writing = using({ ...selection, modules: actions.apply.input.properties.modules, verify: { type: 'boolean' }, updateOnly: { type: 'boolean' }, replaceEdits: { type: 'boolean' } });

const OWNER = 'data-promptcut-owner';
/** The film's own video clips (not those Auto Cut made), to pick the one to cut. */
async function projectVideos(root) {
  const film = await library('film');
  const current = await film.readProjectFilm(root);
  const tracks = current.value?.tracks ?? [];
  const clips = cuttableVideos(film.kindOf, tracks);
  /* every video but Auto Cut's own pieces: what a clip id or source may name */
  const all = tracks.flatMap((track) => track.clips).filter((clip) => film.kindOf(clip) === 'video' && !clip.attrs?.[OWNER]);
  return { film, clips, all, current };
}

async function videoClips(root) {
  const { clips } = await projectVideos(root);
  return clips.map((clip) => ({ id: clip.id, src: clip.src, at: clip.at ?? 0 }));
}

/** Every word heard in the cut clip (its saved analysis), in the source's seconds: the Auto edit tab's transcript. Read only. */
async function transcriptOf(root, { clipId, source } = {}) {
  const { clips, all } = await projectVideos(root);
  const matches = (clipId || source ? all : clips).filter((clip) => (!clipId || clip.id === clipId) && (!source || clip.src === source));
  if (matches.length !== 1) throw new HttpError(matches.length ? 400 : 404, matches.length ? 'Choose the source video by clipId.' : 'No such video clip in the film.');
  const saved = await readAutoCutState(root, matches[0]);
  const ms = (v) => Math.round(Number(v) * 1000) / 1000;
  const words = (Array.isArray(saved?.analysis?.words) ? saved.analysis.words : [])
    .filter((w) => w && typeof w.text === 'string' && w.text.trim() && Number.isFinite(Number(w.start)) && Number.isFinite(Number(w.end)))
    .map((w) => ({ text: w.text.trim(), start: ms(w.start), end: ms(w.end) }));
  return { clipId: matches[0].id, words };
}

function validate(input, schema) {
  const problems = checkJson(input, schema);
  if (problems.length) throw new HttpError(400, problems.join('\n'));
  return input;
}

/*
 * The looks shown on the person's own footage (the Auto edit tab's swatches): a frame of the clip being cut, through each
 * bundled look, as small JPEGs; and on hover a few seconds of it as a small MP4. Made with ffmpeg once per frame and
 * look, kept in the system's temporary folder by what they are made of.
 */
const run = promisify(execFile);
export function makePreviewCache(dir, limit = 128) {
  const entries = new Map(), removing = new Map();
  let loaded, active = 0;
  const waiting = [];
  async function load() {
    await mkdir(dir, { recursive: true });
    const files = await readdir(dir, { withFileTypes: true });
    const found = await Promise.all(files.filter((file) => file.isFile()).map(async ({ name }) => {
      const info = await stat(join(dir, name)).catch((error) => { if (error.code !== 'ENOENT') throw error; });
      return { name, touched: info?.mtimeMs ?? 0, size: info?.size ?? 0 };
    }));
    for (const { name, size } of found.sort((a, b) => a.touched - b.touched)) {
      if (size > 0) entries.set(name, { users: 0, ready: Promise.resolve() });
    }
  }

  async function render(name, make) {
    if (active === 2) await new Promise((resume) => waiting.push(resume));
    else active++;
    try {
      const work = await mkdtemp(join(dir, '.work-'));
      try {
        const part = join(work, name);
        await make(part, work);
        if (!(await stat(part)).size) throw new Error('The look preview did not contain a frame.');
        await rename(part, join(dir, name));
      } finally {
        await rm(work, { recursive: true, force: true });
      }
    } finally {
      const resume = waiting.shift();
      if (resume) resume();
      else active--;
    }
  }

  // Keep files in use by a dependent encode or response until that consumer finishes.
  return async (name, make, consume) => {
    await (loaded ??= load());
    while (removing.has(name)) await removing.get(name);
    const entry = entries.get(name) ?? { users: 0, ready: render(name, make) };
    entries.delete(name);
    entries.set(name, entry);
    entry.users++;
    try {
      await entry.ready.catch((error) => {
        if (entries.get(name) === entry) entries.delete(name);
        throw error;
      });
      return await consume(join(dir, name));
    } finally {
      entry.users--;
      const evictions = [];
      let idle = [...entries.values()].filter(({ users }) => users === 0).length;
      for (const [stale, cached] of entries) {
        if (idle <= limit) break;
        if (cached.users) continue;
        entries.delete(stale);
        idle--;
        const done = rm(join(dir, stale), { force: true }).finally(() => removing.delete(stale));
        removing.set(stale, done);
        evictions.push(done);
      }
      await Promise.all(evictions);
    }
  };
}

const made = makePreviewCache(join(tmpdir(), 'promptcut-look-previews-v2'));
const lutOf = (id) => (LOOKS.includes(id) ? bundledLook(id)?.path ?? null : null);
const lutFilter = 'lut3d=file=look.cube';
const lutKeyOf = (bytes) => bytes ? createHash('sha256').update(bytes).digest('hex').slice(0, 12) : 'none';
async function previewSource(root, clipId) {
  const { film, clips } = await projectVideos(root);
  const clip = clips.find((c) => c.id === clipId) ?? clips[0];
  if (!clip) throw new HttpError(404, 'There is no video to show the looks on yet.');
  const file = readable(root, clip.src);
  const [media, info] = await Promise.all([probeVideo(file), stat(file)]);
  const span = film.clipSpan(clip, media.duration, clip.id);
  const from = Math.max(0, span.from), to = Math.min(span.to, media.duration);
  if (to <= from) throw new HttpError(400, 'The source clip is empty.');
  const key = createHash('sha256').update(JSON.stringify([file, info.size, info.ino, info.mtimeMs])).digest('hex').slice(0, 24);
  return { file, from, to, key };
}
function atOf({ from, to }, t) {
  const span = to - from;
  const at = Number.isFinite(t) ? t : from + span * 0.3;
  return Math.max(from, Math.min(at, to - Math.min(0.2, span / 2)));
}
async function encode(out, cwd, args, lut) {
  if (lut) await writeFile(join(cwd, 'look.cube'), lut);
  await run('ffmpeg', ['-v', 'error', ...args, '-y', out], { cwd });
}
async function lookStills(root, { clipId, t, mirror }) {
  const source = await previewSource(root, clipId);
  const at = atOf(source, t);
  const frameKey = `${source.key}-${at}-${source.to}${mirror ? '-m' : ''}`;
  return made(`frame-${frameKey}.png`, (out, cwd) => encode(out, cwd, [
    '-ss', String(at), '-i', source.file, '-t', String(source.to - at), '-frames:v', '1', '-vf', `scale=480:-2${mirror ? ',hflip' : ''}`,
  ]), async (frame) => {
    const stills = {};
    const still = async (id, path) => {
      const lut = path ? await readFile(path) : null;
      stills[id] = await made(`${id}-${lutKeyOf(lut)}-${frameKey}.jpg`, (out, cwd) => encode(out, cwd, [
        '-i', frame, ...(lut ? ['-vf', lutFilter] : []), '-q:v', '4',
      ], lut), async (out) => `data:image/jpeg;base64,${(await readFile(out)).toString('base64')}`);
    };
    const results = await Promise.allSettled([still('original', null), ...LOOKS.map((id) => {
      const lut = lutOf(id);
      return lut && still(id, lut);
    })]);
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
    return { at, stills, names: LOOK_NAMES, order: LOOKS };
  });
}
async function lookClip(root, { clipId, t, look, mirror }, res) {
  const source = await previewSource(root, clipId);
  const path = look === 'original' ? null : lutOf(look);
  if (look !== 'original' && !path) throw new HttpError(404, `No look called "${look}".`);
  const lut = path ? await readFile(path) : null;
  const at = atOf(source, t), duration = Math.min(3, source.to - at);
  const filters = ['scale=480:-2', ...(mirror ? ['hflip'] : []), ...(lut ? [lutFilter] : []), 'format=yuv420p'].join(',');
  const name = `${look}-${lutKeyOf(lut)}-${source.key}-${at}-${duration}${mirror ? '-m' : ''}.mp4`;
  return made(name, (out, cwd) => encode(out, cwd, [
    '-ss', String(at), '-i', source.file, '-t', String(duration), '-an', '-vf', filters,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-movflags', '+faststart',
  ], lut), async (out) => {
    const { size } = await stat(out);
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': size, 'cache-control': 'private, max-age=3600' });
    await pipeline(createReadStream(out), res);
  });
}
const previewInput = (url) => ({ clipId: url.searchParams.get('clipId') || undefined, t: url.searchParams.get('t')?.trim() ? Number(url.searchParams.get('t')) : NaN,
  mirror: url.searchParams.get('mirror') === '1', look: url.searchParams.get('look') ?? '' });

export default function routes(studio) {
  const steps = new Map();
  /* the sound as last balanced, per project (a hash of what is heard): kept in the project too, so a change that leaves
     the sound as it is (a look, the mirror, a caption, a B-roll picture) never balances it again, nor does opening the
     app again */
  const mixedSignatures = new Map();
  const mixedFile = (root) => join(root, '.promptcut', 'cache', 'sound-mixed.json');
  /* the signature's own version: one read the old way is never compared (it is checked quietly, as never balanced) */
  /* 3: a picture's own sound is the voice, effects sit under it (every film balanced again once, at its next check) */
  const MIX_VERSION = 3;
  const digest = (signature) => createHash('sha1').update(`${MIX_VERSION}\0${signature}`).digest('hex');
  const rememberMix = (root, signature) => {
    const sum = digest(signature);
    mixedSignatures.delete(root);
    mixedSignatures.set(root, sum);
    if (mixedSignatures.size > 64) mixedSignatures.delete(mixedSignatures.keys().next().value);
    void mkdir(join(root, '.promptcut', 'cache'), { recursive: true })
      .then(() => writeFile(mixedFile(root), JSON.stringify({ version: MIX_VERSION, signature: sum }))).catch(() => {});
  };
  /** 'same' as last balanced, 'changed' since, or 'unknown' (never balanced here yet). */
  const mixedAlready = async (root, signature) => {
    if (!mixedSignatures.has(root)) {
      const kept = await readFile(mixedFile(root), 'utf8').then((text) => {
        const got = JSON.parse(text);
        return got?.version === MIX_VERSION ? got.signature : null;
      }, () => null);
      if (typeof kept === 'string') mixedSignatures.set(root, kept);
    }
    if (!mixedSignatures.has(root)) return 'unknown';
    return mixedSignatures.get(root) === digest(signature) ? 'same' : 'changed';
  };
  /* one run of Auto Cut per project at a time (a second is refused, not raced), and how the last one ended */
  const running = new Map();
  const lastRun = new Map();
  const reviews = new Map();
  const writes = new Map();
  const serialize = (root, job) => {
    const next = (writes.get(root) ?? Promise.resolve()).then(job);
    const settled = next.catch(() => {});
    writes.set(root, settled);
    void settled.then(() => { if (writes.get(root) === settled) writes.delete(root); });
    return next;
  };
  /* one sound balance at a time per project (one asked meanwhile runs after it, on the film as it is then), stopped
     when an Auto edit begins */
  const sounds = new Map();
  const balancing = (root, job) => {
    const was = sounds.get(root);
    const controllers = new Set(was?.controllers ?? []);
    const controller = new AbortController();
    controllers.add(controller);
    const done = (was?.done ?? Promise.resolve()).catch(() => {}).then(() => job(controller.signal));
    const entry = { done, controllers };
    sounds.set(root, entry);
    void done.catch(() => {}).then(() => { controllers.delete(controller); if (sounds.get(root) === entry) sounds.delete(root); });
    return done;
  };
  const rejectWhileRunning = (root, action) => {
    if (running.has(root)) throw new HttpError(409, `Auto Cut is already working on this project. Wait for it to finish before ${action}.`);
  };
  /* a run going on: what it is, its stop (`controller`), and each step as last told (so a page opened mid-run, or
     reopened, shows where it is: what it is on, the words it heard last, how far through) */
  /** @type {Map<string, { controller: AbortController, lastAsked: number, done: Promise<void> }>} takes measured for an open Look panel, by project and clip */
  const reading = new Map();
  const READ_UNASKED_MS = 2500;
  /** @type {ReturnType<typeof setInterval> | null} */
  let readWatch = null;
  const watchReading = () => {
    readWatch ??= setInterval(() => {
      for (const [id, job] of reading) if (Date.now() - job.lastAsked > READ_UNASKED_MS) { job.controller.abort(new Error('The Look panel closed.')); reading.delete(id); }
      if (!reading.size && readWatch) { clearInterval(readWatch); readWatch = null; }
    }, 500);
    readWatch.unref?.();
  };
  const begin = (root, requestId, operation, controller) => {
    rejectWhileRunning(root, 'starting another edit');
    for (const controller of sounds.get(root)?.controllers ?? []) controller.abort(new Error('An Auto edit began.'));
    running.set(root, { requestId, operation, startedAt: Date.now(), controller, steps: {}, length: null, stopped: false });
  };
  /** A run as the page reads it (its stop left out). */
  const shown = (run) => run && { requestId: run.requestId, operation: run.operation, startedAt: run.startedAt, steps: run.steps, length: run.length,
    ...(run.stopped ? { stopping: true } : run.committing ? { finishing: true } : {}) };
  /** The progress events of one run: told to the pages and kept on the run. */
  const tell = (root, requestId, operation) => (event) => {
    const run = running.get(root);
    if (run?.requestId === requestId && event.step) {
      if (run.operation === 'reel' && operation === 'like-video') {
        run.operation = operation;
        run.steps = {};
      }
      const was = run.steps[event.step];
      const finished = ['done', 'skipped', 'error'].includes(event.status);
      run.steps[event.step] = { ...was, ...event, at: was?.at ?? Date.now(), ...(finished ? { doneAt: Date.now() } : {}),
        ...(event.fraction === 0 ? { fromAt: Date.now() } : {}) };
      if (Number.isFinite(event.length)) run.length = event.length;
    }
    studio.emit(root, { type: 'progress', requestId, operation, ...event });
  };
  const end = (root, requestId, operation, error, result) => {
    const active = running.get(root);
    const stopped = active?.requestId === requestId && active.stopped;
    if (running.get(root)?.requestId === requestId) operation = running.get(root).operation;
    if (running.get(root)?.requestId === requestId) running.delete(root);
    const status = stopped ? 'stopped' : error ? 'failed' : 'done';
    /* a reel whose reference was someone talking was made like a talking-head video: said as that */
    if (typeof result?.madeAs === 'string') operation = result.madeAs;
    /* a run that went on by itself says what it did (`said` on its result: B-roll placed; face color fixed, its `title`
       and the step its Undo takes back); one that only restyled the film says so (nothing to wait for on the timeline) */
    const said = status === 'failed' ? { error: String(error.message ?? error) } : {
      ...(typeof result?.said === 'string' ? { said: result.said } : {}), ...(typeof result?.title === 'string' ? { title: result.title } : {}),
      ...(typeof result?.undo === 'string' ? { undo: result.undo } : {}), ...(result?.restyled ? { restyled: true } : {}) };
    if (stopped && active.committed && ['like-video', 'reel'].includes(operation)) {
      said.keptCut = true;
      said.stoppedAt = Object.keys(active.steps).reverse().find(key => active.steps[key].status !== 'done');
    }
    if (status === 'done' && ['like-video', 'reel'].includes(operation)
      && [result?.styleBy, result?.recipeBy, result?.by, result?.arranged?.by].some(by => by === 'rules' || by === 'local')) said.approximate = true;
    if (!['broll', 'framing', 'track'].includes(operation)) lastRun.set(root, { requestId, operation, status, ...said, at: Date.now() });
    studio.emit(root, { type: 'run', requestId, operation, status, ...said });
  };
  /**
   * The sound balanced after a change (live-sound, and after each Auto run): heard and measured outside the project's
   * queue, written in it if the film is still as it was. `quiet`: said only if it sets a level (after an Auto run: a
   * look change never reads as sound work).
   */
  /* the sound as it was when the picture alone last changed, per project: not balanced for that change, nor later
     while what is heard is still as it was then */
  const pictureOnly = new Map();
  const liveSound = (root, { quiet = false, picture = false, revision } = {}) => {
    if (running.has(root)) return Promise.resolve({ changed: false });
    return balancing(root, async (signal) => {
      const film = await library('film');
      const before = await film.readProjectFilm(root);
      /* no film, or one that cannot be read right now (being written): nothing to balance */
      if (!before.value || (revision != null && before.rev !== revision)) return { changed: false };
      // Opening or trimming an ordinary film must not adopt the recipe's default mix.
      const setting = soundSetting(before, null);
      if (!setting) return { changed: false };
      const signature = soundSignature(film, before.value, setting);
      if (!setting?.on) {
        rememberMix(root, signature);
        return { changed: false };
      }
      if (picture) { pictureOnly.set(root, signature); return { changed: false }; }
      const known = await mixedAlready(root, signature);
      if (known === 'same' || pictureOnly.get(root) === signature) return { changed: false };
      /* said on the timeline's toolbar as it goes (the timeline free) and what it set once done, never a level
         that changes by itself with nothing said */
      const requestId = `sound-${randomUUID()}`;
      const told = !quiet;
      /* nothing said once it is stopped (an Auto run began: its card is not to be replaced by this) */
      const say = !told ? () => {} : (event) => { if (!signal.aborted) studio.emit(root, { type: 'progress', requestId, operation: 'sound', step: 'mix', ...event }); };
      say({ status: 'running' });
      let changes = [];
      try {
        const value = await mixSound(root, before.value, setting, signal, {
          onStep: (message) => say({ status: 'running', message }), onChanges: (got) => { changes = got; },
        });
        signal.throwIfAborted();
        const change = value && await serialize(root, () => film.changeProjectFilm(root, (_, latest) => latest.rev === before.rev && !signal.aborted ? { value } : null));
        if (change) {
          rememberMix(root, soundSignature(film, change.value, setting));
          record(root, { before: change.current, after: { text: change.text, rev: change.rev } }, 'Balance sound');
        } else if (!value) rememberMix(root, signature);
        studio.emit(root, { type: 'run', requestId, operation: 'sound', status: 'done', ...(change ? { said: saidMix(changes) } : {}) });
        return change && revision != null ? { changed: true, revision: change.rev } : { changed: Boolean(change) };
      } catch (error) {
        /* stopped for an Auto edit: it balances the sound itself */
        const stopped = signal.aborted;
        /* said only for a balance that was said to be going; one that fails is not tried again on every edit (the
           next change of what is heard tries it) */
        if (told) studio.emit(root, { type: 'run', requestId, operation: 'sound', status: stopped ? 'done' : 'failed', ...(stopped ? {} : { error: String(error.message ?? error) }) });
        if (stopped) return { changed: false };
        rememberMix(root, signature);
        return { changed: false };
      }
    });
  };
  /**
   * The project's B-roll style picked: its templates' stylesheets brought up to date (never one the person changed),
   * the pick and every shot made restyled in one write of the film (one step to undo; a write that fails says so).
   */
  const applyBrollStyle = async (root, style) => {
    const { kept } = await refreshKits(root);
    const film = await library('film');
    let restyled = 0, skipped = 0;
    const change = await film.changeProjectFilm(root, (value) => {
      for (const track of value.tracks) track.clips = track.clips.map((clip) => {
        if (!String(clip.src ?? '').startsWith('saved/promptcut/broll-')) return clip;
        if (!styledClip(clip)) { skipped++; return clip; }
        const overrides = withBrollStyle(clip.overrides, style);
        if (JSON.stringify(overrides) === JSON.stringify(clip.overrides ?? [])) return clip;
        restyled++;
        return { ...clip, overrides };
      });
      return { value };
    }, { format: (text) => withBrollStyleMeta(film, text, style) });
    if (change && change.text !== change.current?.text) record(root, { before: change.current, after: { text: change.text, rev: change.rev } }, 'B-roll style');
    studio.emit(root, { type: 'edit-state' });
    return { style, restyled, skipped, kept };
  };
  /** One run at a time per project: `job(signal)`, stopped by the person (POST stop) or by `controller`'s owner. */
  const runEdit = (root, requestId, operation, job, controller = new AbortController()) => {
    begin(root, requestId, operation, controller);
    return serialize(root, async () => {
      let restyled = false, completed = false;
      try {
        controller.signal.throwIfAborted();
        const result = await job(controller.signal);
        restyled = Boolean(result?.restyled);
        completed = !controller.signal.aborted;
        end(root, requestId, operation, undefined, result);
        return result;
      } catch (error) {
        /* stopped by the person: an answer, not a failure (the film put back as it was; the page told by its `run`) */
        const stopped = controller.signal.aborted && running.get(root)?.requestId === requestId && running.get(root).stopped;
        end(root, requestId, operation, error);
        if (stopped) return { requestId, stopped: true };
        throw error;
      } finally {
        /* the sound checked once a run is done (from what is measured already: quick), quietly. Never after a stopped
           or failed one (it leaves nothing changed behind it), nor after a look, the mirror or the captions alone: what
           is heard is as it was, and nothing is balanced behind a change of the picture (its Undo the last step) */
        if (completed && !['broll', 'framing', 'track'].includes(operation)) void liveSound(root, { quiet: true, picture: restyled }).catch(() => {});
      }
    });
  };
  // Home opens the editor once begin() accepts the run. end() retains any later
  // failure for panels that open after the run has finished.
  const startFromHome = (url, root, requestId, operation, job) => {
    const completion = runEdit(root, requestId, operation, job);
    if (url?.searchParams.get('start') !== '1') return completion;
    void completion.catch(() => {}); // already saved and emitted by runEdit
    return { requestId, started: true };
  };
  const record = (root, { before, after }, label = 'Auto Cut') => {
    const token = randomUUID();
    const run = running.get(root);
    if (run) run.committed = true;
    steps.set(token, { root, before: { text: before.text, rev: before.rev }, after });
    if (steps.size > 64) steps.delete(steps.keys().next().value);
    studio.emit(root, { type: 'edit-step', token, label });
  };
  // The editor can stop an analysis up to the guarded write. Afterwards its
  // history event is what lets the user undo that precise change.
  for (const [name, label, message] of [
    ['punch-in', 'Punch-ins', 'Checking framing at the cuts'],
    ['screen-zoom', 'Screen zoom', 'Finding details on screen'],
    ['speed-loading', 'Speed up waits', 'Finding pauses in the recording'],
  ]) {
    studio.onAction?.(name, (root) => {
      const id = randomUUID();
      return {
        edit: (job) => runEdit(root, id, 'framing', (signal) => {
          tell(root, id, 'framing')({ step: 'prepare', status: 'running', message });
          return job(AbortSignal.any([signal, AbortSignal.timeout(180_000)]));
        }),
        onCommit: () => {
          const run = running.get(root);
          if (run?.requestId === id) run.committing = true;
        },
        onHistory: (step) => record(root, step, label),
      };
    });
  }
  // Run through Studio’s film writer. An isolated write after a redo can
  // otherwise be merged as a competing edit and resurrect the previous shot.
  for (const [name, label] of [['broll-add', 'Add B-roll'], ['broll-replace', 'Replace B-roll'], ['broll-remove', 'Remove B-roll'], ['spots', 'Find B-roll ideas']]) {
    studio.onAction?.(name, (root) => {
      const id = randomUUID();
      return {
        edit: (job) => runEdit(root, id, 'broll', (signal) => {
          tell(root, id, 'broll')({ step: 'prepare', status: 'running', message: name === 'spots' ? 'Finding ideas' : 'Preparing clips' });
          return job(signal);
        }),
        onCommit: () => {
          const run = running.get(root);
          if (run?.requestId === id) run.committing = true;
        },
        onMarkers: () => studio.emit(root, { type: 'markers' }),
        onHistory: (step) => record(root, step, label),
        preview: async (_root, _film, times, timeline) => {
          reviews.set(id, root);
          studio.emit(root, { type: 'broll-review', id, active: true });
          try {
            return await new Promise((resolve, reject) => {
              const worker = new Worker(new URL('./broll-review-worker.mjs', import.meta.url), { workerData: { root, times, timeline } });
              worker.once('message', resolve);
              worker.once('error', reject);
              worker.once('exit', () => reject(new Error('Preview closed before drawing the contact sheet.')));
            });
          } catch (error) {
            return { reviewError: error.message };
          } finally {
            reviews.delete(id);
            studio.emit(root, { type: 'broll-review', id, active: false });
          }
        },
      };
    });
  }
  /* the cut's B-roll spots marked on the timeline (spots.mjs), the pages told to read the markers again */
  const markSpots = async (root, progress = () => {}, options = {}) => {
    progress({ step: 'spots', status: 'running' });
    try {
      const found = await findSpots(root, options);
      progress({ step: 'spots', status: 'done' });
      studio.emit(root, { type: 'markers' });
      return found;
    } catch (error) {
      progress({ step: 'spots', status: 'error', message: error.message });
      throw error;
    }
  };
  /* the person's own clips in Media arranged on the film (arrange.mjs), a step of its own: the cut stands if it fails */
  const arrange = async (root, progress = () => {}, signal, fresh = false, expectedRevision) => {
    progress({ step: 'arrange', status: 'running' });
    try {
      const done = await arrangeBroll(root, { signal, fresh, expectedRevision });
      if (done.change) record(root, { before: done.change.current, after: { text: done.change.text, rev: done.change.rev } }, 'Arrange B-roll');
      progress({ step: 'arrange', status: 'done' });
      const { change: _, ...result } = done;
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      progress({ step: 'arrange', status: 'error', message: error.message });
      return null;
    }
  };
  /** Whether Arrange B-roll is on for the film's cut (the saved modules). */
  /** Whether any clip of the film plays cleaned dialogue (the film plugin's voice edits). */
  const voiceCleaned = async (root) => {
    const { value } = await (await library('film')).readProjectFilm(root).catch(() => ({ value: null }));
    return Boolean(value?.tracks.some((track) => track.clips.some((clip) => clip.attrs?.['data-voice-edits'])));
  };
  /** The cut's sounding clips whose source no cleaned piece covers yet (a new pace plays some the old one did not). */
  const voiceGaps = async (root) => {
    const { value } = await (await library('film')).readProjectFilm(root).catch(() => ({ value: null }));
    const owned = value?.tracks.filter((track) => track.attrs?.[OWNER] && !track.captions).flatMap((track) => track.clips) ?? [];
    return owned.filter((clip) => clip.sound === true && clip.volume !== 0 && !clip.disabled && Array.isArray(clip.time)).filter((clip) => {
      let regions = [];
      try { regions = JSON.parse(clip.attrs?.['data-voice-edits'] ?? 'null')?.regions ?? []; } catch { regions = []; }
      let at = clip.time[0];
      for (const r of [...regions].sort((x, y) => x.from - y.from)) { if (r.from > at + 0.02) break; at = Math.max(at, r.to); }
      return at < clip.time[1] - 0.02;
    }).map((clip) => clip.id);
  };
  const handle = (name, schema, run) => async ({ req, res, params }) => {
    const project = await studio.project(params.id);
    const body = await readJson(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected a JSON object.');
    const { requestId = randomUUID(), ...input } = body;
    if (typeof requestId !== 'string' || !requestId || requestId.length > 120) throw new HttpError(400, 'Invalid requestId.');
    const controller = new AbortController();
    res.once('close', () => { if (!res.writableEnded) controller.abort(); });
    const progress = tell(project.path, requestId, name);
    const perform = async () => {
      controller.signal.throwIfAborted();
      // A partial switch-on should reuse the saved grade. Resolve the default only
      // after apply has read the current settings under the edit lock.
      const resumeLook = input.updateOnly && input.modules?.look?.on && !input.modules.look.preset && !input.modules.look.path;
      if (input.modules && !resumeLook) input.modules = await withLookFile(project.path, input.modules);
      validate(input, schema);
      /* a film whose voice was cleaned keeps it clean: the cut's new clips are cleaned again */
      const cleaned = name === 'apply' || name === 'modules' ? await voiceCleaned(project.path) : false;
      const result = await run(project.path, input, { progress, signal: controller.signal, onHistory: (step) => record(project.path, step, step.label) });
      /* the look, the mirror or the captions put on the film as it is: nothing else runs after (no voice cleaned again,
         no B-roll placed again) */
      if (result?.restyled) return { requestId, ...result };
      const gaps = cleaned ? await voiceGaps(project.path) : [];
      if (gaps.length) {
        progress({ step: 'voice', status: 'running', message: `Cleaning ${gaps.length === 1 ? 'the one clip' : `the ${gaps.length} clips`} not cleaned yet` });
        await (await library('film')).cleanVoice(project.path, { clips: gaps }, controller.signal, (step) => record(project.path, step, 'Clean Voice')).then(
          () => progress({ step: 'voice', status: 'done' }),
          (error) => progress({ step: 'voice', status: 'error', message: error.message }));
      }
      return { requestId, ...result };
    };
    return name === 'apply' || name === 'modules' ? runEdit(project.path, requestId, name, perform, controller) : perform();
  };
  return {
    /* Preview the new words before saving the edit. Never write a second, delayed history entry. */
    'POST /projects/:id/captions-now': async ({ params, req }) => {
      const seconds = { type: 'number', minimum: 0 };
      const timing = using({
        at: seconds, time: { type: 'array', items: seconds, minItems: 1, maxItems: 2 },
        speed: { type: 'number', minimum: 0.01, maximum: 100 }, reverse: { type: 'boolean' }, disabled: { type: 'boolean' },
      });
      const input = validate(await readJson(req), { ...using({
        src: { type: 'string', minLength: 1 }, text: { type: 'string' },
        clips: { type: 'array', items: timing, minItems: 1 },
      }), required: ['src', 'text', 'clips'] });
      return captionsNow((await studio.project(params.id)).path, input.src, input);
    },
    'GET /projects/:id/captions-now': async ({ params, url }) => {
      const src = url.searchParams.get('src') ?? '';
      if (!src) throw new HttpError(400, 'Which caption track?');
      return captionsNow((await studio.project(params.id)).path, src);
    },
    // The toolbar needs only active work. Reading module settings here would
    // probe the media again every time an editor opens or reconnects.
    'GET /projects/:id/activity': async ({ params }) => {
      const { path } = await studio.project(params.id);
      return { running: shown(running.get(path)) ?? null,
        reviews: [...reviews].filter(([, root]) => root === path).map(([id]) => id) };
    },
    'POST /projects/:id/track': async ({ req, params }) => {
      const { path: root } = await studio.project(params.id);
      const input = await readJson(req);
      if (typeof input?.requestId !== 'string' || !/^track-[a-z0-9-]{1,64}$/.test(input.requestId)) throw new HttpError(400, 'Invalid track request.');
      return runEdit(root, input.requestId, 'track', signal => changeTrack(root, input, signal,
        step => record(root, step, 'Auto · ' + input.key), () => { running.get(root).committing = true; }));
    },
    'GET /projects/:id/modules': async ({ params, url }) => {
      const project = await studio.project(params.id);
      const input = Object.fromEntries(url.searchParams);
      validate(input, using(selection));
      const run = { running: shown(running.get(project.path)) ?? null, lastRun: lastRun.get(project.path) ?? null };
      try {
        return { ...(await getModules(project.path, input)), ...run };
      } catch (error) {
        /* no clip to cut yet, or several to choose from: said as a state, with the clips to pick from */
        if (!(error instanceof HttpError) || ![400, 404].includes(error.status ?? error.statusCode)) throw error;
        const { film, clips: videos, current } = await projectVideos(project.path);
        const clips = videos.map(c => ({ id: c.id, src: c.src, at: c.at ?? 0 }));
        const main = clips.length > 1 && !input.clipId && !input.source ? trackSettings(film, current) : null;
        return { applied: false, main, modules: null, report: null, problem: clips.length > 1 ? 'ambiguous' : 'empty', message: error.message, clips, ...run };
      }
    },
    /* the words of the cut clip, for the transcript in the Auto edit tab (read only) */
    'GET /projects/:id/transcript': async ({ params, url }) => {
      const project = await studio.project(params.id);
      const input = Object.fromEntries(url.searchParams);
      validate(input, using(selection));
      return transcriptOf(project.path, input);
    },
    'GET /projects/:id/clips': async ({ params }) => ({ clips: await videoClips((await studio.project(params.id)).path) }),
    'GET /creator-styles': async () => (await import('./creator-styles.mjs')).savedCreators(),
    'DELETE /creator-styles/:id': async ({ params }) => (await import('./creator-styles.mjs')).removeCreator(params.id),
    'POST /creator-styles': async ({ req, res }) => {
      const { studyCreator } = await import('./creator-styles.mjs');
      const link = (await readJson(req, 8192))?.link;
      const cancel = new AbortController();
      const stop = () => cancel.abort();
      res.once('close', stop);
      const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(180000)]);
      try { return await studyCreator(link, { signal }); }
      catch (err) {
        if (cancel.signal.aborted) return;
        if (signal.aborted) throw new HttpError(504, 'Study took too long. Try a direct video link.');
        throw err;
      } finally { res.off('close', stop); }
    },
    'GET /recipes': async () => ({ recipes: RECIPES, looks: LOOKS, lookNames: LOOK_NAMES }),
    /* a template's picture on the home page (templates/<name>.jpg beside this plugin) */
    'GET /templates/:file': async ({ req, params, res }) => {
      const name = String(params.file ?? '');
      if (!/^[a-z0-9-]{1,40}\.(jpg|mp4)$/.test(name)) throw new HttpError(404, 'No such template picture.');
      const file = new URL(`./templates/${name}`, import.meta.url);
      const info = await stat(file).catch(() => null);
      if (!info?.isFile()) throw new HttpError(404, 'No such template picture.');
      /* a picture, or a short loop (a B-roll style's sample, shown bigger on hover) */
      /* asked again each time (a picture changed shows at once), sent again only when it did change */
      const stamp = new Date(Math.floor(info.mtimeMs / 1000) * 1000).toUTCString();
      if (req.headers['if-modified-since'] === stamp) { res.writeHead(304, { 'last-modified': stamp, 'cache-control': 'no-cache' }); res.end(); return; }
      res.writeHead(200, { 'content-type': name.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg', 'content-length': info.size, 'cache-control': 'no-cache', 'last-modified': stamp });
      await pipeline(createReadStream(file), res);
    },
    'GET /projects/:id/look-previews': async ({ params, url }) => lookStills((await studio.project(params.id)).path, previewInput(url)),
    'GET /projects/:id/look-clip': async ({ params, url, res }) => lookClip((await studio.project(params.id)).path, previewInput(url), res),
    /* the start of a project made from Promptcut's start (DropStart): the cut runs here, whatever page is open; the
       Auto edit tab follows it by its request id (GET modules `running`, the `run` and `progress` events) */
    'POST /projects/:id/start': async ({ req, params }) => {
      const project = await studio.project(params.id);
      const body = await readJson(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected a JSON object.');
      const { requestId = randomUUID(), recipe, overrides, place, ...rest } = body;
      if (typeof requestId !== 'string' || !requestId || requestId.length > 120) throw new HttpError(400, 'Invalid requestId.');
      /* opened without a cut (the start's "Just open it"): the footage on the empty timeline, whole, and nothing run.
         `placed` false: the film had something on it already, left as it was */
      if (place === true) {
        if (typeof rest.source !== 'string' || !rest.source || rest.source.length > 4096) throw new HttpError(400, 'Expected the footage to place.');
        rejectWhileRunning(project.path, 'placing footage');
        return serialize(project.path, async () => ({ placed: Boolean(await placeSource(project.path, rest.source)) }));
      }
      const known = typeof recipe === 'string' && Object.hasOwn(RECIPES, recipe) ? RECIPES[recipe] : null;
      let modules = rest.modules ?? (known ? structuredClone(known.modules) : undefined);
      /* an edit carried over (Lite's .promptcut file, DropStart): its choices over the recipe's, a module at a time */
      if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
        modules = { ...(modules ?? {}) };
        /* only the modules the apply action knows (never __proto__ and the like); the schema checks their fields */
        const named = actions.apply.input.properties.modules.properties ?? {};
        for (const [key, value] of Object.entries(overrides)) {
          if (!Object.hasOwn(named, key) || !value || typeof value !== 'object' || Array.isArray(value)) continue;
          modules[key] = { ...(Object.hasOwn(modules, key) ? modules[key] : {}), ...value };
        }
      }
      const placed = Promise.withResolvers();
      const progress = tell(project.path, requestId, 'apply');
      // A queued run can be stopped before placement. runEdit resolves in that
      // case, so settle the waiting Home request on either completion path.
      void runEdit(project.path, requestId, 'apply', async (signal) => {
        const input = { ...rest, ...(modules ? { modules: await withLookFile(project.path, modules) } : {}) };
        validate(input, writing);
        // This route starts a new project. Never turn a placement conflict into
        // permission to re-cut a take someone just edited in another window.
        let expectedRevision;
        if (typeof input.source === 'string') {
          expectedRevision = await placeSource(project.path, input.source, { signal });
          if (!expectedRevision) throw new HttpError(409, 'The timeline changed. Open the project to review it before cutting.');
        }
        signal.throwIfAborted();
        if (typeof known?.loudness === 'number') await (await library('film')).patchProjectSettings(project.path, { loudness: known.loudness }).catch(() => {});
        signal.throwIfAborted();
        placed.resolve({ requestId });
        const applied = await applyModules(project.path, input, { progress, signal, expectedRevision, onHistory: (step) => record(project.path, step) });
        expectedRevision = applied.revision;
        signal.throwIfAborted();
        /* the voice cleaned (a step of its own: the cut stands if it fails) */
        if (known?.voice) {
          progress({ step: 'voice', status: 'running' });
          await (await library('film')).cleanVoice(project.path, { expectedRevision }, signal, (step) => {
            expectedRevision = step.after.rev;
            record(project.path, step, 'Clean Voice');
          }).then(
            () => progress({ step: 'voice', status: 'done' }),
            (error) => progress({ step: 'voice', status: 'error', message: error.message }));
        }
        signal.throwIfAborted();
        if (known?.spots) await markSpots(project.path, progress, { signal, expectedRevision }).catch(() => null);
        signal.throwIfAborted();
        if (input.modules?.arrange?.on) await arrange(project.path, progress, signal, false, expectedRevision);
      }).then(placed.resolve, placed.reject);
      return placed.promise;
    },
    /* a look or mirror shown on a clip not cut yet (the cut keeps the clip as it was underneath) */
    'POST /projects/:id/preview': async ({ req, params }) => {
      const project = await studio.project(params.id);
      const body = await readJson(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected a JSON object.');
      // A preview already queued finishes before the run reads the film. New previews receive a busy response.
      rejectWhileRunning(project.path, 'previewing changes');
      return serialize(project.path, async () => {
        const { look, mirror, clipId } = body;
        const modules = await withLookFile(project.path, { look: look && typeof look === 'object' ? look : { on: false } });
        const strength = Math.max(0, Math.min(100, Math.round(Number(modules.look.strength ?? 100))));
        return previewLayers(project.path, {
          ...(typeof clipId === 'string' ? { clipId } : {}),
          look: { on: Boolean(modules.look.on), path: modules.look.path ?? null, strength }, mirror: { on: Boolean(mirror?.on) },
        }, { onHistory: (step) => record(project.path, step) });
      });
    },
    /* B-roll spots found again for the film as it is now (the spots before are replaced, other markers kept) */
    'POST /projects/:id/spots': async ({ params }) => {
      const project = await studio.project(params.id);
      rejectWhileRunning(project.path, 'finding B-roll spots');
      return serialize(project.path, () => markSpots(project.path));
    },
    /* Arrange B-roll: what there is to arrange (the person's clips, and whether they are all arranged), and arranging
       them now (the panel asks when new clips land in Media while the module is on) */
    'GET /projects/:id/arrange': async ({ params }) => arrangeStatus((await studio.project(params.id)).path),
    /* the project's B-roll style (broll-style.mjs): read, and picked (every B-roll shot already made restyled at once,
       one step in the history) */
    'GET /projects/:id/directions/current': async ({ params }) => directionState((await studio.project(params.id)).path),
    'GET /projects/:id/directions': async ({ params }) => directions((await studio.project(params.id)).path),
    'POST /projects/:id/directions': async ({ req, params }) =>
      changeDirection((await studio.project(params.id)).path, await readJson(req, 2 << 20)),
    'POST /projects/:id/directions/study': async ({ req, params }) => {
      await studio.project(params.id);
      return studyDirection(await readJson(req, 2 << 20));
    },
    'GET /projects/:id/broll-style': async ({ params }) => {
      const { path: root } = await studio.project(params.id);
      return { style: await readBrollStyle(root), styles: await stylesOf(root) };
    },
    'PUT /projects/:id/broll-style': async ({ req, params }) => {
      const { path: root } = await studio.project(params.id);
      const { style } = validate(await readJson(req), { ...using({ style: { type: 'string' } }), required: ['style'] });
      if (!isBrollStyle(style) || (style === 'custom' && !(await readCustomStyle(root)))) throw new HttpError(400, `Pick one of ${(await stylesOf(root)).map((s) => s.id).join(', ')}.`);
      rejectWhileRunning(root, 'changing the B-roll style');
      return serialize(root, () => applyBrollStyle(root, style));
    },
    /* Your own: a B-roll style made from the person's words, an example video (a link or a file of the project: a few of
       its frames looked at) or a picture, by their agent; kept for the project and picked */
    'POST /projects/:id/broll-style/custom': async ({ req, params }) => {
      const { path: root } = await studio.project(params.id);
      const input = validate(await readJson(req), using({ prompt: { type: 'string', maxLength: 600 }, link: { type: 'string', maxLength: 500 }, image: { type: 'string', maxLength: 300 } }));
      const words = input.prompt?.trim() ?? '', link = input.link?.trim() ?? '', image = input.image?.trim() ?? '';
      if (!words && !link && !image) throw new HttpError(400, 'Describe the look, or give an example video or a picture.');
      rejectWhileRunning(root, 'making a B-roll style');
      const dir = await mkdtemp(join(tmpdir(), 'promptcut-style-'));
      try {
        const pictures = [];
        if (image) {
          const file = readable(root, image);
          const to = join(dir, `example${extname(file).toLowerCase() || '.jpg'}`);
          await copyFile(file, to);
          pictures.push(to);
        }
        if (link) {
          const got = await getReference(root, link);
          const { duration } = await probeVideo(got.file);
          for (const [i, at] of [0.2, 0.4, 0.6, 0.8].entries()) {
            const to = join(dir, `frame-${i + 1}.jpg`);
            await runFfmpeg(['-v', 'error', '-y', '-ss', String(Math.max(0, (duration || 10) * at)), '-i', got.file, '-frames:v', '1', '-vf', 'scale=960:-2', to]);
            pictures.push(to);
          }
        }
        const answer = await askAgent(customPrompt(words, pictures.map((p) => basename(p))), (text) => {
          const at = text.indexOf('{'), end = text.lastIndexOf('}');
          if (at < 0 || end <= at) return null;
          try { return customSpec(JSON.parse(text.slice(at, end + 1))); } catch { return null; }
        }, { images: pictures });
        if (!answer.value) throw new HttpError(502, `The AI didn't make a style: ${answer.why || 'no answer'}`);
        await writeCustomStyle(root, answer.value);
        return { ...(await serialize(root, () => applyBrollStyle(root, 'custom'))), custom: answer.value };
      } finally { await rm(dir, { recursive: true, force: true }); }
    },

    'POST /projects/:id/arrange': async ({ req, params }) => {
      const project = await studio.project(params.id);
      const body = (await readJson(req).catch(() => null)) ?? {};
      const requestId = typeof body.requestId === 'string' && body.requestId ? body.requestId.slice(0, 120) : randomUUID();
      const progress = tell(project.path, requestId, 'arrange');
      return runEdit(project.path, requestId, 'arrange', async (signal) => {
        const done = await arrange(project.path, progress, signal, body.fresh === true);
        const placed = done?.placed?.length ?? 0;
        return { requestId, ...done, said: done && placed ? `${placed} ${placed === 1 ? 'clip' : 'clips'} placed as B-roll` : undefined };
      });
    },
    /* Make it like this reel (reel/index.mjs): the project's clips cut into a vertical reel in the style of an
       inspiration reel (a link or a project file), to its song, with the brief. Answers when the reel is made; the
       steps (reference, clips, plan, build) are told as `progress` events meanwhile. The last one made: GET. */
    'GET /projects/:id/reel': async ({ params }) => readReel((await studio.project(params.id)).path),
    'POST /projects/:id/reel': async ({ req, params, url }) => {
      const project = await studio.project(params.id);
      const body = await readJson(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected a JSON object.');
      const { requestId = randomUUID(), ...input } = body;
      if (typeof requestId !== 'string' || !requestId || requestId.length > 120) throw new HttpError(400, 'Invalid requestId.');
      validate(input, REEL_INPUT);
      const progress = tell(project.path, requestId, 'reel');
      return startFromHome(url, project.path, requestId, 'reel', async (signal) => {
        try {
          const { result, change } = await makeReel(project.path, input, { progress, signal });
          if (change) record(project.path, { before: change.current, after: { text: change.text, rev: change.rev } }, 'Make it like this reel');
          return { requestId, ...result };
        } catch (error) {
          if (!(error instanceof TalkingHead)) throw error;
          /* a talking-head reference: edited like a talking-head video, its steps told as that run's */
          return { requestId, madeAs: 'like-video', ...(await makeLikeVideo(project.path, { reference: error.reference, ...(input.mirror != null ? { mirror: input.mirror } : {}) }, {
            progress: tell(project.path, requestId, 'like-video'), signal, fetched: error.fetched,
            reelOptions: { ...(input.brief ? { brief: input.brief } : {}), ...(input.briefFile ? { briefFile: input.briefFile } : {}),
              ...(input.length ? { length: input.length } : {}) },
            onHistory: (step) => record(project.path, step, 'Make it like this video'),
            onMarkers: () => studio.emit(project.path, { type: 'markers' }),
          })) };
        }
      });
    },
    /* Make it like this video (like-video/index.mjs): a long-form talking-head edit in the style of a YouTube video (a
       link or a project file), from the project's clips: which is the talking head, which B-roll, which music, each
       said with why; then Auto Cut's modules as the video's style maps to them, the voice cleaned, the B-roll arranged
       and the music laid under the voice. Answers when it is made; the steps (reference, clips, edit with Auto Cut's own
       steps inside, voice, spots, arrange, music) are told as `progress` events meanwhile. The last one made: GET. */
    'GET /projects/:id/like-video': async ({ params }) => readLikeVideo((await studio.project(params.id)).path),
    'GET /projects/:id/dialogue-proposal': async ({ params }) => {
      const { path } = await studio.project(params.id);
      const { suggestionSummary } = await import('./dialogue-review.mjs');
      return { suggestion: await suggestionSummary(path) };
    },
    'POST /projects/:id/review-shots': async ({ params, req, res }) => {
      const { path } = await studio.project(params.id);
      const input = await readJson(req, 1 << 20);
      const ctrl = new AbortController();
      const stop = () => ctrl.abort();
      res.once('close', stop);
      try {
        const { reviewShots, checkShots } = await import('./review-shots.mjs');
        if (input?.shots !== undefined) {
          await checkShots(path, input.shots, { signal:ctrl.signal });
          return { checked:true };
        }
        return await reviewShots(path, input?.file, { signal:ctrl.signal });
      } catch (error) {
        if (ctrl.signal.aborted) return;
        throw error;
      } finally { res.off('close', stop); }
    },
    'POST /projects/:id/review-lines': async ({ req, res, params }) => {
      const { path } = await studio.project(params.id);
      return (await import('./review-lines.mjs')).reviewLines(path, req, res);
    },
    'POST /projects/:id/check-reference': async ({ req, res, params }) => {
      const project = await studio.project(params.id);
      const reference = (await readJson(req))?.reference;
      if (typeof reference !== 'string' || !reference || reference.length > 8192) throw new HttpError(400, 'Choose a video or public link.');
      if (!reference.startsWith('assets/inspiration/')) {
        try { publicUrl(reference); } catch { throw new HttpError(400, 'Choose a public video link.'); }
        if (!/^https?:\/\/\S+$/i.test(reference)) throw new HttpError(400, 'Choose a public video link.');
      }
      const controller = new AbortController();
      const stop = () => controller.abort();
      res?.once('close', stop);
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]);
        const { file } = await fetchVideo(project.path, reference, { signal });
        await checkPicture(file, signal);
        return { readable: true, local: relative(project.path, file).split(sep).join('/') };
      } finally { res?.off('close', stop); }
    },
    'POST /projects/:id/like-video': async ({ req, params, url }) => {
      const project = await studio.project(params.id);
      const body = await readJson(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected a JSON object.');
      const { requestId = randomUUID(), ...input } = body;
      if (typeof requestId !== 'string' || !requestId || requestId.length > 120) throw new HttpError(400, 'Invalid requestId.');
      validate(input, LIKE_VIDEO_INPUT);
      const progress = tell(project.path, requestId, 'like-video');
      return startFromHome(url, project.path, requestId, 'like-video', async (signal) => ({ requestId, ...(await makeLikeVideo(project.path, input, {
        progress, signal,
        onHistory: (step) => record(project.path, step, 'Make it like this video'),
        onMarkers: () => studio.emit(project.path, { type: 'markers' }),
      })) }));
    },
    /* Music for a video made like another (like-video/music-pick.mjs): the free tracks like its music and its own, to
       pick from; the pick fetched (its progress told as `music-fetch` events), put in the project and laid under the
       voice, one step of the history. */
    'GET /projects/:id/music-choices': async ({ params }) => {
      const root = (await studio.project(params.id)).path;
      const offer = shownChoices(await readLikeVideo(root));
      if (!offer.picked) return offer;
      const { value } = await (await library('film')).readProjectFilm(root);
      const active = value?.tracks.some((track) => track.attrs?.[MUSIC_TRACK] && track.clips.some((clip) => clip.src === offer.music));
      return active ? offer : { ...offer, picked: null, music: null };
    },
    'POST /projects/:id/music-choice': async ({ req, params }) => {
      const root = (await studio.project(params.id)).path;
      const body = await readJson(req);
      const pick = body?.pick;
      if (typeof pick !== 'string' || !pick || pick.length > 80) throw new HttpError(400, 'Expected { pick }.');
      rejectWhileRunning(root, 'picking music');
      /* a sound balance going on (one starts as a run ends) stopped: the pick mixes the sound itself; and queued as
         one, so none starts on the film while the pick lays its music */
      for (const controller of sounds.get(root)?.controllers ?? []) controller.abort();
      let told = 0;
      try {
        return await balancing(root, async (signal) => {
          rejectWhileRunning(root, 'picking music');
          const film = await library('film');
          const done = await pickMusic(root, pick, {
            saved: LIKE_VIDEO_SAVED, signal,
            progress: (fraction) => {
              if (fraction - told < 0.05 && fraction < 1) return;
              told = fraction;
              studio.emit(root, { type: 'music-fetch', pick, fraction });
            },
            write: (job) => serialize(root, job),
            onHistory: (step) => record(root, step, 'Music'),
          });
          if (done.change) rememberMix(root, soundSignature(film, done.change.value, soundSetting({ value: done.change.value, text: done.change.text })));
          return { picked: done.picked, path: done.path, clips: done.clips };
        });
      } catch (error) {
        if (error?.name === 'AbortError' || (error instanceof Error && /aborted/i.test(error.message) && !(error instanceof HttpError))) {
          throw new HttpError(409, 'An Auto edit started, so the music was not added. Pick it again when it finishes.');
        }
        throw error;
      }
    },
    /* a catalogue track to listen to in the picker: a bundled one's preview, a fetched one fetched now (when played);
       a part of it for a Range, so the player can seek */
    'GET /music-listen/:pick': async ({ req, params, res }) => {
      const file = await listenFile(String(params.pick ?? ''));
      const { size } = await stat(file);
      const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
      let start = 0, end = size - 1;
      if (range && (range[1] || range[2])) {
        if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); }
        else start = Math.max(0, size - Number(range[2]));
        if (start > end || start >= size) {
          res.writeHead(416, { 'content-range': `bytes */${size}`, 'cache-control': 'no-store' });
          res.end();
          return;
        }
        res.writeHead(206, { 'content-type': 'audio/mp4', 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=3600' });
      } else res.writeHead(200, { 'content-type': 'audio/mp4', 'content-length': size, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=3600' });
      /* the player stopping it partway (a pause, another track) is not a failure */
      await pipeline(createReadStream(file, { start, end }), res).catch((error) => { if (!res.destroyed && error?.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error; });
    },
    /* The Launch film (launch/index.mjs): the talking head cut, with archive montages, the person's screen recordings
       and their face on the key lines, ending on the product's name. Steps: cut, voice, plan, archive, screens, build. */
    'POST /projects/:id/launch': async ({ req, params, url }) => {
      const project = await studio.project(params.id);
      const body = (await readJson(req)) ?? {};
      if (typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected a JSON object.');
      const { requestId = randomUUID(), ...input } = body;
      if (typeof requestId !== 'string' || !requestId || requestId.length > 120) throw new HttpError(400, 'Invalid requestId.');
      validate(input, LAUNCH_INPUT);
      const progress = tell(project.path, requestId, 'launch');
      return startFromHome(url, project.path, requestId, 'launch', async (signal) => {
        const film = await library('film');
        const before = await film.readProjectFilm(project.path);
        const result = await makeLaunchFilm(project.path, { ...input, progress, signal });
        const after = await film.readProjectFilm(project.path);
        if (after.text !== before.text) record(project.path, { before, after: { text: after.text, rev: after.rev } }, 'Launch film');
        return { requestId, ...result };
      });
    },
    /* the run going on stopped by the person: what it finished is kept (a stopped edit is picked up again from Auto,
       hearing only what it had not heard yet); answers whether there was one */
    'POST /projects/:id/stop': async ({ params, req }) => {
      const project = await studio.project(params.id);
      const { requestId } = await readJson(req);
      const run = running.get(project.path);
      if (!run || (requestId !== undefined && requestId !== run.requestId)) return { stopped: false };
      if (run.committing) return { stopped: false, finishing: true };
      if (run.stopped) return { stopped: true, operation: run.operation };
      run.stopped = true;
      studio.emit(project.path, { type: 'stopping', requestId: run.requestId, operation: run.operation });
      run.controller.abort(new Error('Stopped.'));
      return { stopped: true, operation: run.operation };
    },
    'POST /projects/:id/plan': handle('plan', actions.plan.input, inspectPlan),
    'POST /projects/:id/verify': handle('verify', actions.verify.input, (root, input, opts) => inspectPlan(root, input, { ...opts, force: true })),
    'POST /projects/:id/apply': handle('apply', writing, applyModules),
    'PUT /projects/:id/modules': handle('modules', { ...writing, required: ['modules'] }, applyModules),
    /* the sound balanced after an edit: heard and measured outside the project's queue (an Auto edit asked meanwhile
       never waits on it: it stops it, and balances the sound itself), written in it if the film is still as it was */
    'POST /projects/:id/live-sound': async ({ params, req }) => {
      const { revision } = await readJson(req);
      return liveSound((await studio.project(params.id)).path, { revision });
    },
    'GET /projects/:id/sound-effects': async ({ params, url, res }) => {
      const { path } = await studio.project(params.id);
      const drawer = await (await library('film')).soundDrawer();
      const preview = url.searchParams.get('preview');
      if (!preview) return drawer.soundChoices(path);
      const wav = await drawer.previewEffect(path, preview, AbortSignal.timeout(20000));
      res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length, 'cache-control': 'private, no-store' });
      res.end(wav);
    },
    'POST /projects/:id/sound-effects': async ({ req, params }) => {
      const { path } = await studio.project(params.id);
      const input = await readJson(req);
      const drawer = await (await library('film')).soundDrawer();
      return serialize(path, async () => {
        rejectWhileRunning(path, 'changing effects');
        try {
          return await drawer.placeEffect(path, input, AbortSignal.timeout(45000),
            step => record(path, step, input.replace ? 'Replace sound effect' : 'Add sound effect'));
        } catch (error) { throw new HttpError(409, error.message); }
      });
    },
    'POST /projects/:id/history-step': async ({ req, params }) => {
      const project = await studio.project(params.id);
      const { token, direction } = validate(await readJson(req), {
        ...using({ token: { type: 'string' }, direction: { enum: ['undo', 'redo'] } }), required: ['token', 'direction'],
      });
      rejectWhileRunning(project.path, 'undoing or redoing an Auto Cut edit');
      return serialize(project.path, async () => {
        const step = steps.get(token);
        if (!step || step.root !== project.path) throw new HttpError(404, 'This Auto Cut edit is no longer in the undo history.');
        const [from, to] = direction === 'undo' ? [step.after, step.before] : [step.before, step.after];
        const film = await library('film');
        let revision = await film.restoreProjectFilmText(project.path, from.rev, to.text).catch((error) => {
          if (error instanceof film.EditError) return null;
          throw error;
        });
        /* the film changed since (a title the chat added, a clip moved): only what this step changed is turned back,
           clip by clip, on the film as it is now; refused only where a later change touched the same clip */
        if (revision == null) {
          const latest = await film.readProjectFilm(project.path);
          const value = latest.value && stepOnto(film.readFilmFile(from.text).value, film.readFilmFile(to.text).value, latest.value);
          if (!value) throw new HttpError(409, 'A later change touched the same clips, so this step was left as it is. Undo that change first.');
          const change = await film.changeProjectFilm(project.path, (_, now) => (now.rev === latest.rev ? { value } : null));
          if (!change) throw new HttpError(409, 'The film changed just then. Try again.');
          revision = change.rev;
          const current = await film.readProjectFilm(project.path);
          rememberMix(project.path, soundSignature(film, current.value, soundSetting(current)));
          studio.emit(project.path, { type: 'edit-state' });
          return { revision };
        }
        const { value } = film.readFilmFile(to.text);
        rememberMix(project.path, soundSignature(film, value, soundSetting({ value, text: to.text })));
        studio.emit(project.path, { type: 'edit-state' });
        return { revision };
      });
    },
    /* the Look panel open: its takes measured meanwhile (readTakes), so a look picked is only fitted. Asked again every
       second while the panel is open (`reading`: still measuring); stopped once it is not asked for READ_UNASKED_MS,
       or at once with `stop` (the panel closed) */
    'POST /projects/:id/look-read': async ({ req, params }) => {
      const project = await studio.project(params.id);
      const body = await readJson(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected a JSON object.');
      const clipId = typeof body.clipId === 'string' && body.clipId.length <= 200 ? body.clipId : undefined;
      const id = `${project.path}\0${clipId ?? ''}`;
      if (body.stop === true) {
        for (const [at, job] of reading) if (at.startsWith(`${project.path}\0`)) { job.controller.abort(new Error('The Look panel closed.')); reading.delete(at); }
        return { reading: false };
      }
      let job = reading.get(id);
      if (!job) {
        const controller = new AbortController();
        const made = { controller, lastAsked: Date.now(), done: /** @type {Promise<void>} */ (Promise.resolve()) };
        made.done = readTakes(project.path, { clipId }, { signal: controller.signal }).then(() => {}, () => {}).finally(() => { if (reading.get(id) === made) reading.delete(id); });
        reading.set(id, job = made);
        watchReading();
      }
      job.lastAsked = Date.now();
      /* done at once (measured before): said so now, nothing shown */
      const finished = await Promise.race([job.done.then(() => true), new Promise((r) => setTimeout(() => r(false), 150))]);
      return { reading: !finished };
    },
    /* one of Promptcut's bundled looks, put in the project as the Look module reads it (looks/luts/<id>.cube, at full
       strength: the module mixes its strength itself) */
    'POST /projects/:id/look-preset': async ({ req, params }) => {
      const project = await studio.project(params.id);
      const body = await readJson(req);
      return { path: await installLook(project.path, typeof body?.id === 'string' ? body.id : '') };
    },
  };
}
