import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, open, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { bringIn, HttpError, PROMPTCUT_BIN } from 'promptcut/plugin-server';
import { nodeProgram } from 'promptcut/node-program';
import { projectAround } from 'promptcut/kernel/project-folder';
import { applyModules, getModules, inspectPlan } from './edit.mjs';
import { importLook } from './layers.mjs';
import { changeBroll } from './broll.mjs';
import { wordsForRange } from './broll-words.mjs';
import { findSpots } from './spots.mjs';
import { makeReel } from './reel/index.mjs';
import { makeLaunchFilm } from './launch/index.mjs';
import { makeLikeVideo } from './like-video/index.mjs';
import { findFootage } from './footage.mjs';
import { footageIndex } from './footage-index.mjs';
import { makeMoments } from './moments.mjs';
import { recordingCache } from './recordings.mjs';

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
    return run(context.project, input);
  });
}

export const brollWords = brollAction(wordsForRange);
export const brollAdd = brollAction((root, input) => changeBroll(root, input, 'add'));
export const brollReplace = brollAction((root, input) => changeBroll(root, input, 'replace'));
export const brollRemove = brollAction((root, input) => changeBroll(root, input, 'remove'));

export const spots = (input, context) => action(() => findSpots(context.project ?? context.cwd, { agent: input.agent !== false }));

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

export const localFootage = recordingAction(async (root, { background, ...input }, options) => {
  if (!background) return footageIndex(root, input, options);
  const dir = await mkdtemp(join(await recordingCache(root), 'index-job-'));
  const log = join(dir, 'progress.log');
  try {
    const file = await open(log, 'wx', 0o600);
    try {
      const node = nodeProgram();
      const child = spawn(node.command, [node.file(PROMPTCUT_BIN), 'footage', 'index', '--json', JSON.stringify(input)], {
        cwd: root, env: { ...node.env, PROMPTCUT_PLUGIN: 'autocut' },
        detached: true, stdio: ['ignore', file.fd, file.fd],
      });
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
      child.unref();
    } finally { await file.close(); }
    return { status: 'indexing', progress: relative(root, log) };
  } catch (error) {
    await rm(dir, { force: true, recursive: true });
    throw error;
  }
});
export const moments = recordingAction(makeMoments);
