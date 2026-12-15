import { mkdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { bringIn, HttpError } from 'promptcut/plugin-server';
import { projectAround } from 'promptcut/kernel/project-folder';
import { applyModules, getModules, inspectPlan } from './edit.mjs';
import { importLook } from './layers.mjs';
import { selectedDirection, directionNote } from 'promptcut/kernel/broll-direction';
import { prepareScene } from './broll-scene.mjs';
import { changeBroll } from './broll.mjs';
import { wordsForRange } from './broll-words.mjs';
import { findSpots } from './spots.mjs';
import { makeReel } from './reel/index.mjs';
import { makeLaunchFilm } from './launch/index.mjs';
import { publicUrl } from 'promptcut/kernel/public-network';
import { fetchVideo, STUDIED, WHOLE } from './like-video/reference.mjs';
import { makeLikeVideo } from './like-video/index.mjs';
import { findFootage } from './footage.mjs';
import { footageIndex } from './footage-index.mjs';
import { referenceShots as studyShots } from './reference-shots.mjs';
import { makeMoments } from './moments.mjs';
import { footageJobs, runFootageJob, startFootageJob } from './footage-jobs.mjs';

const answer = (data) => ({ ok: true, data, lines: [JSON.stringify(data)] });
const progressTo = (say) => ({ step, status, reason, message }) => say(`autocut ${step}: ${status}${reason || message ? ` (${reason ?? message})` : ''}`);

async function action(job) {
  try { return answer(await job()); }
  catch (error) {
    return { ok: false, usage: error instanceof HttpError && error.status === 400, lines: [`autocut: ${error.message}`] };
  }
}

async function resolveTarget(input, context) {
  if (!input.target) return { root: context.project ?? context.cwd, source: input.source };
  const target = resolve(context.cwd, input.target);
  const info = await stat(target);
  if (info.isDirectory()) return { root: await realpath(target), source: input.source };
  if (basename(target) === 'film.html') return { root: await realpath(dirname(target)), source: input.source };
  const project = projectAround(dirname(target));
  if (project) return { root: await realpath(project), source: relative(project, target).split(sep).join('/') };
  const root = join(dirname(target), `${basename(target, extname(target))}-edit`);
  await mkdir(root, { recursive: true });
  const [source] = await bringIn(root, 'assets', [target], 'link');
  return { root: await realpath(root), source };
}

export const plan = (input, context) => action(() => inspectPlan(context.project ?? context.cwd, input, { progress: progressTo(context.say) }));

export const verify = (input, context) => action(() => inspectPlan(context.project ?? context.cwd, input,
  { force: true, progress: progressTo(context.say) }));

export const modules = (input, context) => action(() => input.modules
  ? applyModules(context.project ?? context.cwd, input, { progress: progressTo(context.say) })
  : getModules(context.project ?? context.cwd, input));

export const apply = (input, context) => action(async () => {
  const { root, source } = await resolveTarget(input, context);
  const modules = structuredClone(input.modules ?? {});
  if (input.pace) modules.cuts = { ...modules.cuts, on: true, pace: input.pace };
  if (input.mirror !== undefined) modules.mirror = { ...modules.mirror, on: input.mirror };
  if (input.captions) modules.captions = { ...modules.captions, on: true, style: input.captions };
  if (input.look) {
    const file = isAbsolute(input.look) ? input.look : resolve(context.cwd, input.look);
    modules.look = { ...modules.look, on: true, path: await importLook(root, file) };
  }
  const result = await applyModules(root, { ...input, source, modules, verify: input.noVerify ? false : input.verify },
    { progress: progressTo(context.say) });
  return { project: root, ...result };
});

function brollAction(run) {
  return (input, context) => action(() => {
    if (!context.project) throw new HttpError(400, 'Run this from the film project.');
    return run(context.project, input, context.studio);
  });
}

export const brollScene = (input, context) => action(() => {
  if (!context.project) throw new HttpError(400, 'Run this from the film project.');
  return prepareScene(context.project, input, { signal: context.signal ?? context.studio?.signal });
});
export const brollWords = brollAction((root, input) => wordsForRange(root, input));
export const brollAdd = brollAction((root, input, options) => changeBroll(root, input, 'add', options));
export const brollReplace = brollAction((root, input, options) => changeBroll(root, input, 'replace', options));
export const brollRemove = brollAction((root, input, options) => changeBroll(root, input, 'remove', options));

// Reuse the downloader without running speech analysis, classification or an edit.
export const referenceVideo = (input, context) => action(async () => {
  const root = context.project ?? context.cwd;
  let url;
  try { url = publicUrl(input.url).href; }
  catch { throw new HttpError(400, 'Give a public video link without credentials.'); }
  const { file, length } = await fetchVideo(root, url, { signal: context.signal });
  return {
    file: relative(root, file).split(sep).join('/'),
    sourceSeconds: length,
    ...(length > WHOLE ? { excerptSeconds: STUDIED } : {}),
  };
});

export const referenceShots = (input, context) => action(() =>
  studyShots(context.project ?? context.cwd, input.file, { signal: context.signal }));

export const direction = (_input, context) => action(async () => ({
  direction: directionNote(await selectedDirection(context.project ?? context.cwd)) || 'Auto',
}));

export const spots = (input, context) => action(async () => {
  const find = (signal) => findSpots(context.project ?? context.cwd, { agent: input.agent !== false, signal, onCommit: context.studio?.onCommit });
  const found = await (context.studio ? context.studio.edit(find) : find());
  if (found.stopped) throw new HttpError(409, 'Stopped finding B-roll ideas. Leave the markers as they are.');
  context.studio?.onMarkers();
  return found;
});

/* a reel made, or revised from the person's note; its shots' graded copies are left to the preview */
export const reel = (input, context) => action(async () => (await makeReel(context.project ?? context.cwd, input,
  { progress: progressTo(context.say), warm: false })).result);

export const launch = (input, context) => action(() => makeLaunchFilm(context.project ?? context.cwd, { ...input, progress: progressTo(context.say) }));

/* an edit like a long-form video: the project's clips sorted (talking head, B-roll, music) and cut in its style */
export const likeVideo = (input, context) => action(() => makeLikeVideo(context.project ?? context.cwd, input, { progress: progressTo(context.say) }));

export const footage = (input, context) => action(() => findFootage(context.project ?? context.cwd, { ...input, progress: progressTo(context.say) }));

function recordingAction(run) {
  return (input, context) => action(() => {
    if (!context.project) throw new HttpError(400, 'Run this from a Promptcut project with media.');
    return run(context.project, input, { progress: progressTo(context.say) });
  });
}

export const destockd = recordingAction(async (root, input, options) =>
  (await import('./destockd.mjs')).destockd(root, input, options));

export const suggestCuts = recordingAction(async (root, input, options) =>
  (await import('./dialogue-review.mjs')).suggestCuts(root, input, options));

export const assembleCut = (input, context) => action(async () => {
  if (!context.project) throw new HttpError(400, 'Run this from the film project.');
  const { firstCut } = await import('./first-cut.mjs');
  const run = signal => firstCut(context.project, input, {
    signal, progress: progressTo(context.say), onCommit: context.studio?.onCommit, onHistory: context.studio?.onHistory,
  });
  return context.studio && input.apply ? context.studio.edit(run) : run();
});

export const dialogue = recordingAction(async (root, _input, options) => (await import('./rushes.mjs')).editedDialogue(root, options));

export const overview = recordingAction(async (root, input, options) => (await import('./rushes.mjs')).rushes(root, input, options));

export const localFootage = recordingAction(async (root, { background, status, stop, job, ...input }, options) => {
  if ([background, status, stop].filter(Boolean).length > 1 || (job && !status && !stop))
    throw new HttpError(400, 'Use one of --background, --status or --stop. --job limits status or stop to one job.');
  if (status || stop) {
    if (Object.keys(input).length) throw new HttpError(400, 'Use --job to select a background job.');
    return footageJobs(root, { stop, job });
  }
  if (background) return startFootageJob(root, input);
  const worker = process.env.PROMPTCUT_FOOTAGE_JOB;
  return worker ? runFootageJob(root, worker, input, options) : footageIndex(root, input, options);
});
export const moments = recordingAction(makeMoments);

function timelineEdit(mode) {
  return (input, context) => action(async () => {
    if (!context.project) throw new HttpError(400, 'Run this from the film project.');
    const { editTimeline } = await import('./timeline-edits.mjs');
    const run = signal => editTimeline(context.project, mode, input, {
      signal, progress: progressTo(context.say), onCommit: context.studio?.onCommit, onHistory: context.studio?.onHistory,
    });
    const result = await (context.studio ? context.studio.edit(run) : run());
    if (result.stopped) throw new HttpError(409, 'Stopped. The timeline was left unchanged.');
    return result;
  });
}

export const punchIn = timelineEdit('punch-in');
export const screenZoom = timelineEdit('screen-zoom');
export const speedLoading = timelineEdit('speed-loading');
