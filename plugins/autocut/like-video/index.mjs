/**
 * "Make it like this video", for long-form YouTube: the person gives a video (a link or a file of the project) and
 * their clips; this works out which clips are the talking head, which are B-roll and which is music, and edits them in
 * the video's style with Auto Cut's own modules, so everything stays changeable in the Auto edit tab afterwards.
 *
 *   reference  fetch and study the video (reference.mjs): its cut, B-roll, captions, music, punch-ins, look
 *   clips      what each of the project's files is (clips.mjs), and why
 *   edit       the takes on the film (several joined in recording order), cut with the modules the recipe maps to
 *              (plan.mjs), as Promptcut's start does it
 *   voice      the voice cleaned
 *   spots      where more B-roll would go, marked, when the video leans on B-roll and the person gave few clips
 *   arrange    the person's B-roll placed where it fits what is said
 *   music      their music under the voice, when the video has music under its own
 *
 * What was made and why is kept in `.promptcut/like-video.json`.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError, library, readable } from 'promptcut/plugin-server';
import { musicSplitReady, splitMusic } from 'promptcut/kernel/music-split';
import { askAgent } from '../agent.mjs';
import { arrangeBroll } from '../arrange.mjs';
import { applyModules, placeSource } from '../edit.mjs';
import { withLookFile } from '../looks.mjs';
import { ffmpegRun, mediaFacts, probeJson } from '../reel/media.mjs';
import { mixSound, soundSetting } from '../sound.mjs';
import { findSpots } from '../spots.mjs';
import { sortClips } from './clips.mjs';
import { modulesFor, musicChoice, musicClips, wantSpots } from './plan.mjs';
import { askStyle, CACHE, describeStudy, fetchVideo, recipeOf, studyVideo } from './reference.mjs';

export const SAVED = '.promptcut/like-video.json';
const MUSIC_TRACK = 'data-promptcut-like-video-music';
export const LIKE_VIDEO_INPUT = Object.freeze({
  type: 'object',
  properties: {
    reference: { type: 'string', minLength: 1, maxLength: 4096 },
    replace: { type: 'boolean' },
    mirror: { type: 'boolean' },
  },
  required: ['reference'],
  additionalProperties: false,
});

const hasClips = (value) => Boolean(value?.tracks?.some((t) => t.clips.length));
const r2 = (v) => Math.round(v * 100) / 100;

/** The last edit made like a video in the project, as kept, or `{ none: true }`. */
export async function readLikeVideo(root) {
  try { return JSON.parse(await readFile(join(root, SAVED), 'utf8')); } catch { return { none: true }; }
}

/** How long the film runs: the end of its last clip. */
export function filmLength(value) {
  let end = 0;
  for (const track of value?.tracks ?? []) for (const clip of track.clips) {
    if (!Array.isArray(clip.time)) continue;
    end = Math.max(end, (clip.at ?? 0) + (clip.time[1] - clip.time[0]) / (clip.speed ?? 1));
  }
  return r2(end);
}

/**
 * Several takes as one recording (`assets/like-video/talk-<hash>.mp4`), in the order given: copied end to end when
 * they were filmed alike (same codecs, size and frame rate), else made again at the first one's size. Kept: joined
 * once for the same takes.
 */
async function joinTakes(root, takes, signal) {
  const files = takes.map((t) => readable(root, t.path));
  const infos = await Promise.all(files.map((f) => stat(f)));
  const key = createHash('sha1').update(JSON.stringify(takes.map((t, i) => [t.path, infos[i].size, infos[i].mtimeMs]))).digest('hex').slice(0, 10);
  const rel = `assets/like-video/talk-${key}.mp4`;
  const out = join(root, rel);
  if (await stat(out).then((s) => s.size > 0, () => false)) return rel;
  await mkdir(join(root, 'assets', 'like-video'), { recursive: true });
  const part = join(root, 'assets', 'like-video', `.talk-${key}.part.mp4`);
  const probes = await Promise.all(files.map((f) => probeJson(f, signal)));
  const shapeOf = (p) => {
    const v = p.streams.find((s) => s.codec_type === 'video'), a = p.streams.find((s) => s.codec_type === 'audio');
    return JSON.stringify([v?.codec_name, v?.width, v?.height, v?.r_frame_rate, v?.pix_fmt, a?.codec_name, a?.sample_rate, a?.channels]);
  };
  try {
    if (probes.every((p) => shapeOf(p) === shapeOf(probes[0]))) {
      const list = join(root, 'assets', 'like-video', `.talk-${key}.txt`);
      await writeFile(list, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'));
      try { await ffmpegRun(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', part], { signal }); }
      finally { await rm(list, { force: true }); }
    } else {
      const first = await mediaFacts(files[0], signal);
      const w = Math.round(first.w / 2) * 2, h = Math.round(first.h / 2) * 2, fps = Math.round(first.fps * 1000) / 1000;
      const fit = files.map((_, i) => `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}[v${i}];` +
        `[${i}:a]aresample=48000,aformat=channel_layouts=stereo[a${i}]`).join(';');
      await ffmpegRun([...files.flatMap((f) => ['-i', f]), '-filter_complex', `${fit};${files.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${files.length}:v=1:a=1[v][a]`,
        '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k',
        '-movflags', '+faststart', part], { signal });
    }
    await rename(part, out);
  } finally {
    await rm(part, { force: true });
  }
  return rel;
}

/**
 * Make the edit (see the top of this file). `progress` is told `{ step, status, message? }` (Auto Cut's own steps
 * pass through inside `edit`); `onHistory` each change to the film, for undo; `onMarkers` when spots are marked.
 * `ask`: the agent (askAgent's shape), for tests. Returns the result for the route.
 */
export async function makeLikeVideo(root, input, { progress = () => {}, signal, ask = askAgent, onHistory = () => {}, onMarkers = () => {} } = {}) {
  if (!input?.reference) throw new HttpError(400, 'Give the video to edit like: a YouTube link or a video file of the project.');
  const film = await library('film');
  const before = await film.readProjectFilm(root);
  if (!before.value && before.text.trim()) throw new HttpError(409, `film.html does not read: ${before.problems.join('; ')}`);
  if (hasClips(before.value) && input.replace !== true) {
    throw new HttpError(409, 'This project already has an edit. Make it in a new project, or ask to replace the edit.');
  }
  const notes = [];
  const step = async (name, job) => {
    progress({ step: name, status: 'running' });
    try {
      const out = await job();
      progress({ step: name, status: 'done', ...(out?.message ? { message: out.message } : {}) });
      return out;
    } catch (error) {
      progress({ step: name, status: 'error', message: String(error.message ?? error).slice(0, 300) });
      throw error;
    }
  };
  const pictures = join(root, CACHE, 'pictures');

  const ref = await step('reference', async () => {
    const got = await fetchVideo(root, input.reference, { signal });
    const study = await studyVideo(got.file, pictures, { signal });
    const seen = await askStyle(study, got, { signal, ask });
    const recipe = recipeOf(study, seen.style);
    const parts = [`${recipe.pace} cut`, recipe.broll.share == null ? null : `${Math.round(recipe.broll.share * 100)} % B-roll`,
      recipe.captions.style === 'none' ? 'no captions' : `${recipe.captions.style} captions`, recipe.music.under ? 'music under the voice' : 'no music',
      recipe.punchIns ? 'punch-ins' : null, `style by ${seen.by}`].filter(Boolean);
    return { got, study, recipe, by: seen.by, why: seen.why, message: parts.join(', ') };
  });
  if (ref.by === 'rules') notes.push(`No AI editor looked at the video (${ref.why ?? 'none answered'}), so its B-roll, captions and punch-ins are guessed: quiet captions, no punch-ins.`);

  const sorted = await step('clips', async () => {
    const out = await sortClips(root, { exclude: [ref.got.path].filter(Boolean), dir: pictures, signal, ask,
      onClip: (n, of) => progress({ step: 'clips', status: 'running', message: `${n} of ${of}` }) });
    if (!out.talk.length) {
      const said = [...out.broll, ...out.music, ...out.unused].map((c) => `${c.path.split('/').pop()}: ${c.why}`).join('; ');
      throw new HttpError(409, `None of the project's clips is a recording of you talking to the camera${said ? ` (${said})` : ''}. Bring your talking-head recording into the project and run it again.`);
    }
    return { ...out, message: `${out.talk.length} talking head${out.talk.length === 1 ? '' : 's'}, ${out.broll.length} B-roll, ${out.music.length} music` };
  });
  if (sorted.by === 'rules' && sorted.why) notes.push('No AI editor looked at your clips, so the talking head was found by its sound alone.');

  const talkSeconds = sorted.talk.reduce((sum, t) => sum + (t.duration || 0), 0);
  const planned = modulesFor(ref.recipe, { broll: sorted.broll.length, mirror: input.mirror === true });
  const spots = wantSpots(ref.recipe, { broll: sorted.broll.length, seconds: talkSeconds });
  let music = musicChoice(ref.recipe, sorted.music);
  if (ref.recipe.captions.style !== 'none' && ref.recipe.captions.position !== 'bottom') notes.push(`Its captions sit at the ${ref.recipe.captions.position}; yours are at the bottom (Auto Cut's captions have no other place yet).`);
  if (ref.recipe.titleCards) notes.push('It cuts to title cards between parts; add your own where you want them (none are made for you yet).');

  const edited = await step('edit', async () => {
    const source = sorted.talk.length === 1 ? sorted.talk[0].path : await joinTakes(root, sorted.talk, signal);
    if (hasClips(before.value)) {
      /* the film started again, at the talking head's shape */
      const facts = await mediaFacts(readable(root, source), signal);
      const change = await film.changeProjectFilm(root, (_, latest) => ({ value: { ...latest.value, stage: { w: Math.round(facts.w / 2) * 2, h: Math.round(facts.h / 2) * 2 }, tracks: [] } }));
      if (change) onHistory({ before: change.current, after: { text: change.text, rev: change.rev } });
    }
    await film.patchProjectSettings(root, { loudness: -14 }).catch(() => {});
    await placeSource(root, source).catch(() => false);
    const modules = await withLookFile(root, planned.modules);
    const result = await applyModules(root, { source, modules, replaceEdits: true }, { progress, signal, onHistory });
    return { source, result, message: `${Math.round(result.duration_after ?? 0) || '?'} s from ${Math.round(result.duration_before ?? talkSeconds)} s` };
  });

  await step('voice', () => film.cleanVoice(root, {}, signal, onHistory)).catch((error) => {
    signal?.throwIfAborted();
    notes.push(`Your voice wasn't cleaned: ${error.message}`);
  });

  if (spots.mark) {
    await step('spots', async () => {
      const found = await findSpots(root, { signal });
      onMarkers();
      return { message: `${found?.spots?.length ?? found?.length ?? 0} places` };
    }).catch((error) => { signal?.throwIfAborted(); notes.push(`The places for more B-roll weren't marked: ${error.message}`); });
  }

  /* files that are never B-roll: the takes (joined into one), the video edited like, sounds not used */
  const notBroll = [...sorted.talk.map((t) => t.path), ...(ref.got.path ? [ref.got.path] : [])];
  let arranged = null;
  if (planned.modules.arrange.on) {
    arranged = await step('arrange', async () => {
      const done = await arrangeBroll(root, { signal, ask, fresh: true, notBroll });
      if (done.change) onHistory({ before: done.change.current, after: { text: done.change.text, rev: done.change.rev } });
      return { placed: done.placed, skipped: done.skipped, by: done.by, message: `${done.placed.length} placed, ${done.skipped.length} left out` };
    }).catch((error) => { signal?.throwIfAborted(); notes.push(`Your B-roll wasn't arranged: ${error.message}`); return null; });
  }

  /* the video has music under its voice and the person gave none: its own music, its voice taken out (src/music-split) */
  if (!music.path && ref.recipe.music.under) {
    if (!musicSplitReady()) notes.push('This video has music under its voice. To put that music under yours, download “Music from a video” in Settings → General (39 MB), then run it again.');
    else {
      const taken = await step('music', async () => {
        const path = `assets/like-video/video-music-${createHash('sha1').update(String(ref.got.url ?? ref.got.path ?? ref.got.file)).digest('hex').slice(0, 10)}.m4a`;
        const out = await splitMusic(ref.got.file, join(root, path), { signal });
        if (out.share < 0.08) throw new HttpError(422, 'there was hardly any music under its voice');
        return { path, message: 'its music, the voice taken out' };
      }).catch((error) => { signal?.throwIfAborted(); notes.push(`Its music couldn't be taken out: ${error.message}`); return null; });
      if (taken) music = { path: taken.path, why: `the video has music under its voice: its own music (the voice taken out) plays under yours, ${ref.recipe.music.level ?? 'medium'}` };
    }
  }

  let musicUsed = null;
  if (music.path) {
    musicUsed = await step('music', async () => {
      const facts = await mediaFacts(readable(root, music.path), signal);
      const current = await film.readProjectFilm(root);
      const length = filmLength(current.value);
      const clips = musicClips(music.path, facts.duration, length);
      if (!clips.length) throw new HttpError(422, `${music.path} is too short to play under the voice.`);
      const value = structuredClone(current.value);
      value.tracks = value.tracks.filter((t) => !t.attrs?.[MUSIC_TRACK]);
      value.tracks.push({ clips, attrs: { [MUSIC_TRACK]: '1', title: 'Music', 'data-sound-role': 'music' } });
      const mixed = (await mixSound(root, value, soundSetting(current), signal)) ?? value;
      const change = await film.changeProjectFilm(root, (_, latest) => {
        if (latest.rev !== current.rev) throw new HttpError(409, 'The film changed meanwhile. Try again.');
        return { value: mixed };
      });
      if (change) onHistory({ before: change.current, after: { text: change.text, rev: change.rev } });
      return { path: music.path, clips: clips.length, message: `${music.path.split('/').pop()} under ${length} s` };
    }).catch((error) => { signal?.throwIfAborted(); notes.push(`The music wasn't laid under the voice: ${error.message}`); return null; });
  }

  const clips = [...sorted.talk, ...sorted.broll, ...sorted.music, ...sorted.unused].map(({ path, role, why }) => ({ path, role, why }));
  const result = {
    reference: { title: ref.got.title, uploader: ref.got.uploader, url: ref.got.url, path: ref.got.path, studied: ref.study.seconds,
      ...(ref.got.length ? { length: ref.got.length } : {}) },
    style: ref.recipe, styleBy: ref.by,
    clips, clipsBy: sorted.by,
    source: edited.source, length: edited.result.duration_after ?? null,
    modules: planned.modules, why: { ...planned.why, spots: spots.why, music: music.why },
    ...(arranged ? { arranged: { placed: arranged.placed, skipped: arranged.skipped } } : {}),
    music: musicUsed ? musicUsed.path : null,
    ...(notes.length ? { notes } : {}),
  };
  const kept = {
    at: new Date().toISOString(),
    input: { reference: input.reference, ...(input.mirror ? { mirror: true } : {}) },
    reference: { ...result.reference, measured: describeStudy(ref.study, ref.got), cuts: ref.study.cuts, look: ref.study.look, sound: ref.study.sound,
      every: ref.study.every },
    recipe: ref.recipe, recipeBy: ref.by, ...(ref.why ? { recipeWhy: ref.why } : {}),
    clips, clipsBy: sorted.by, ...(sorted.why ? { clipsWhy: sorted.why } : {}), heard: sorted.heard,
    modules: planned.modules, why: result.why, source: edited.source, notBroll,
    ...(arranged ? { arranged: { placed: arranged.placed, skipped: arranged.skipped, by: arranged.by } } : {}),
    music: result.music, ...(notes.length ? { notes } : {}),
  };
  await mkdir(join(root, '.promptcut'), { recursive: true });
  await writeFile(join(root, SAVED), JSON.stringify(kept, null, 1));
  return result;
}
