/**
 * "Make it like this reel": the creator's clips cut into a finished vertical reel in the style of an inspiration reel,
 * to its song. Four steps, each told as it starts and ends: `reference` (fetch and study the reel, keep its song, ask
 * the agent for its style), `clips` (study the project's clips), `plan` (the agent plans the edit from the style, the
 * clips and the brief; rules when no agent answers) and `build` (film.html, its captions and its look). What was made,
 * and from what, is kept in `.promptcut/reel.json`.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError, library } from 'promptcut/plugin-server';
import { bundledLook } from 'promptcut/kernel/server/library';
import { gradedCopies, gradeRange } from 'promptcut/kernel/seekable';
import { askAgent } from '../agent.mjs';
import { readBrief } from './brief.mjs';
import { buildReel, REEL, reelTiming, writeLook, writeReel } from './build.mjs';
import { studyClips } from './clips.mjs';
import { mostlyTalking } from '../like-video/clips.mjs';
import { matchLook, matchMusic, followBeat } from './match.mjs';
import { makePlan } from './plan.mjs';
import { faceClips } from './faces.mjs';
import { analyseReference, askRecipe, CACHE, describeReference, getReference, keepSong } from './reference.mjs';

export const SAVED = '.promptcut/reel.json';
export const REEL_INPUT = Object.freeze({
  type: 'object',
  properties: {
    reference: { type: 'string', minLength: 1, maxLength: 4096 },
    brief: { type: 'string', maxLength: 20000 },
    briefFile: { type: 'string', minLength: 1, maxLength: 4096 },
    length: { type: 'number', minimum: 5, maximum: 180 },
    musicOnly: { type: 'boolean' },
    soundtrack: { type: 'string', enum: ['match', 'original', 'none'] },
    replace: { type: 'boolean' },
    revise: { type: 'string', minLength: 1, maxLength: 4000 },
    mirror: { type: 'boolean' },
  },
  additionalProperties: false,
});

/** A length the brief asks for ("45–60 seconds", "a 30 s reel"): the shorter end, in seconds; else null. */
export function lengthFromBrief(brief) {
  for (const m of String(brief ?? '').matchAll(/(\d{1,3})(?:\s*(?:–|-|to)\s*(\d{1,3}))?\s*(?:s\b|secs?\b|seconds?\b)/gi)) {
    const a = Number(m[1]);
    if (a >= 8 && a <= 180) return a;
  }
  return null;
}

const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'reel';

/**
 * The last version's plan with its clips named as they are now (a clip's id is its place among the project's clips,
 * which a clip added since moves): shots whose clip is gone are left out.
 */
export function lastPlan(saved, idOf) {
  const plan = saved.plan;
  if (!plan?.shots) return null;
  const oldPath = new Map((saved.clips ?? []).map((c) => [c.id, c.path]));
  const now = (id, path) => idOf.get(path ?? oldPath.get(id));
  const shots = plan.shots.map((x) => ({ ...x, clip: now(x.clip, x.path) })).filter((x) => x.clip);
  return { ...plan, shots, flashes: (plan.flashes ?? []).map((id) => now(id)).filter(Boolean), skip: plan.skip ?? [], problems: [] };
}

/** The last reel made in the project, as kept, or `{ none: true }`. */
export async function readReel(root) {
  try { return JSON.parse(await readFile(join(root, SAVED), 'utf8')); } catch { return { none: true }; }
}

/**
 * Make the reel (see the top of this file). `progress` is told `{ step, status, message? }`. Returns the result for the
 * route and the film's change for the history. `ask`: the agent (askAgent's shape), for tests.
 */
/**
 * The mirror alone switched on a reel whose face shots are known: those shots flipped (or back) in the film as it is,
 * nothing else of it made again, so a shot the person took out or moved stays as they left it. Null when the faces are
 * not known yet (the reel is made again, finding them).
 */
async function mirrorInPlace(root, saved, on, { progress, signal }) {
  const face = new Set(saved.faces?.face ?? []);
  if (on && !saved.faces) return null;
  const film = await library('film');
  const current = await film.readProjectFilm(root);
  if (!current.value) return null;
  progress({ step: 'build', status: 'running', message: on ? 'Flipping the shots of your face' : 'Putting your face shots back' });
  const value = structuredClone(current.value);
  let flipped = 0;
  for (const track of value.tracks) track.clips = track.clips.map((clip) => {
    /* the reel's shots of the creator's face alone: any other picture keeps its own flip */
    if ((film.kindOf(clip) !== 'video' && film.kindOf(clip) !== 'image') || !face.has(clip.src)) return clip;
    const decl = film.declarations(clip.style ?? '').filter(([key]) => key !== '--pc-flip-x');
    if (on && face.has(clip.src)) decl.push(['--pc-flip-x', '-1']);
    const style = decl.map(([key, v]) => (v ? `${key}: ${v}` : key)).join('; ');
    if ((style || undefined) === (clip.style || undefined)) return clip;
    flipped++;
    const next = { ...clip, style };
    if (!style) delete next.style;
    return next;
  });
  signal?.throwIfAborted();
  const change = flipped ? await film.changeProjectFilm(root, (_, latest) => (latest.rev === current.rev ? { value } : null)) : null;
  if (flipped && !change) throw new HttpError(409, 'The reel changed meanwhile. Flip it again.');
  await writeFile(join(root, SAVED), JSON.stringify({ ...saved, input: { ...saved.input, mirror: on }, result: { ...saved.result, mirror: on } }, null, 1));
  progress({ step: 'build', status: 'done' });
  return { result: { ...saved.result, mirror: on, flipped }, change };
}

/** The reference is someone talking: the run goes on as "Make it like this video" (server.mjs hands it on). */
export class TalkingHead extends Error {
  constructor(reference, fetched) { super('Switching to a speech edit.'); this.reference = reference; this.fetched = fetched; }
}

export async function makeReel(root, asked, { progress = () => {}, signal, ask = askAgent, warm = true } = {}) {
  /* a revision (a note on the last version, or the mirror switched): the reel as it was asked for, its style kept */
  const changing = asked.revise != null || asked.mirror != null;
  const saved = changing ? await readReel(root) : null;
  if (asked.mirror != null && asked.revise == null && saved && !saved.none && !asked.length) {
    const done = await mirrorInPlace(root, saved, asked.mirror, { progress, signal });
    if (done) return done;
  }
  if (changing && saved.none) throw new HttpError(409, 'There is no reel in this project to change yet: make one first.');
  if (!changing && !asked.reference) throw new HttpError(400, 'Give the inspiration reel: a link or a file of the project.');
  const input = changing ? { ...saved.input, ...(asked.length ? { length: asked.length } : {}), replace: true } : asked;
  const mirror = asked.mirror ?? saved?.input?.mirror ?? false;
  const film = await library('film');
  const opening = await film.readProjectFilm(root);
  if (opening.value?.tracks.some((t) => t.clips.length) && !input.replace) {
    throw new HttpError(409, 'This project already has an edit. Open Copy video style from Home to start a new one.');
  }
  const brief = await readBrief(root, input);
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
  await mkdir(pictures, { recursive: true });

  /* the person talking to the camera in their clips: their voice is kept, made as a talking-head video (the caller
     hands it on), before the reference's song is taken into the project */
  // Only an explicit Music reel request can discard the camera audio.
  if (!changing && !input.musicOnly) {
    progress({ step: 'clips', status: 'running', message: 'Checking your footage for speech' });
    const early = await studyClips(root, { exclude: [input.reference], signal });
    const talking = early.clips.length && await mostlyTalking(root, early.clips, signal);
    progress({ step: 'clips', status: 'done' });
    if (talking) throw new TalkingHead(input.reference);
  }

  const ref = await step('reference', async () => {
    progress({ step: 'reference', status: 'running', message: /^https?:/i.test(input.reference) ? 'Downloading the reference' : 'Reading the reference file' });
    const got = await getReference(root, input.reference, { signal });
    progress({ step: 'reference', status: 'running', message: 'Measuring cuts and listening for a beat' });
    const analysis = await analyseReference(got.file, pictures, { signal });
    const silentEdit = input.musicOnly && input.soundtrack === 'none';
    if (input.musicOnly && !silentEdit && analysis.sound.kind !== 'music') {
      throw new HttpError(422, 'This reference needs a music track. Choose a different reference with music. Your clips and brief are saved.');
    }
    // Auto can follow a silent reference's visual cuts and typography.
    // Keep the creator's own audio without adding an unrelated soundtrack.
    const silentReference = analysis.sound.kind === 'silent';
    /* someone talking (a talking head): no song to cut to, and their voice must not play under the person's clips:
       made like a talking-head video instead (the caller hands it on) */
    if (!silentEdit && analysis.sound.kind === 'speech' && !changing) return { talking: true, got, message: 'Someone talking: made like a talking-head video' };
    const original = input.musicOnly && input.soundtrack === 'original';
    const matched = saved ? saved.reference.matched : silentReference || original || input.soundtrack === 'none' ? null
      : await matchMusic(root, analysis, signal);
    const song = saved ? saved.reference.song : original
      ? await keepSong(root, got.file, `reel-music-${slug(got.id)}`, { signal }) : matched?.path ?? null;
    const recipe = saved?.recipe ? { recipe: saved.recipe, by: saved.result?.recipeBy ?? 'kept' } : await askRecipe(analysis, got, { signal, ask });
    const speech = analysis.sound.kind === 'speech';
    const sound = silentReference ? 'silent reference' : speech ? 'sounds like speech' : `${analysis.sound.bpm ?? '?'} BPM`;
    return { got, analysis, song, matched, ...recipe, message: `${analysis.stats.cuts} cuts, ${sound}; style by ${recipe.by}` };
  });

  if (ref.talking) throw new TalkingHead(input.reference, ref.got);

  const studied = await step('clips', async () => {
    const out = await studyClips(root, { exclude: [ref.got.path, ref.song], dir: pictures, signal,
      onClip: (n, of) => progress({ step: 'clips', status: 'running', message: `${n} of ${of}` }) });
    if (!out.clips.length) throw new HttpError(409, out.found ? "Your clips couldn't be read. Try another file, or re-export it as MP4." : 'Bring at least one of your clips into the project first.');
    return { ...out, message: `${out.clips.length} clips` };
  });

  const length = input.length ?? lengthFromBrief(brief) ?? Math.round(ref.analysis.duration);
  /* Follow the reference duration even when the library music runs longer. */
  // When there is too little moving footage, shorten a new edit instead of looping
  // it. Photographs can hold, and existing reels keep their previous timing.
  const available = changing || studied.clips.some((clip) => clip.kind === 'still') ? Infinity
    : studied.clips.reduce((sum, clip) => sum + clip.duration, 0);
  const footageLimited = available < Math.min(ref.analysis.duration, length);
  const timing = reelTiming({ grid: ref.matched?.grid ?? ref.analysis.grid, flash: ref.analysis.flash, length,
    songDuration: footageLimited ? available : ref.analysis.duration,
    cuts: ref.analysis.sound.kind === 'music' || !ref.song ? followBeat(ref.analysis.cuts, ref.matched?.grid) : null });
  const idOf = new Map(studied.clips.map((c) => [c.path, c.id]));
  const previous = saved && !saved.none ? lastPlan(saved, idOf) : null;
  const planned = await step('plan', async () => {
    /* the mirror alone switched: the same plan, its face shots flipped or not */
    if (asked.revise == null && previous) return { plan: previous, by: saved.result?.by ?? 'kept', message: mirror ? 'your face flipped' : 'not flipped' };
    const made = await makePlan({ recipe: ref.recipe, reference: describeReference(ref.analysis, ref.got), clips: studied.clips,
      sheets: studied.sheets, brief, timing, ...(previous ? { previous, note: asked.revise } : {}) }, { signal, ask });
    return { ...made, message: `${made.plan.shots.length} shots by ${made.by}` };
  });
  /* the clips the mirror flips: those with the creator's face in them (asked once a clip, kept) */
  const faces = mirror ? await step('faces', async () => {
    const found = await faceClips(studied.clips, studied.sheets, saved?.faces, { signal, ask });
    if (!found) throw new HttpError(503, "The AI editor didn't answer, so nothing was flipped.");
    return { ...found, message: `${found.face.length} with your face` };
  }) : saved?.faces ?? null;
  const flip = new Set(mirror ? studied.clips.filter((c) => faces.face.includes(c.path)).map((c) => c.id) : []);

  const built = await step('build', async () => {
    const grade = matchLook(ref.analysis.look, ref.recipe, studied.clips);
    const look = grade.strength && bundledLook(grade.preset);
    const lut = saved && Object.hasOwn(saved, 'look') ? saved.look
      : look ? await writeLook(root, look.path, grade.preset, grade.strength) : null;
    const reel = buildReel({ plan: planned.plan, recipe: ref.recipe, timing, flash: ref.analysis.flash,
      clips: new Map(studied.clips.map((c) => [c.id, c])), song: ref.song, musicOnly: input.musicOnly === true, lut, refCuts: ref.analysis.cuts, flip });
    const change = await writeReel(root, reel, { replace: input.replace === true, signal, expectedRev: opening.rev });
    /* the shots' graded copies begun now, two at a time in the background: the preview plays them and the export
       reads them, and of a phone's 4K footage they take minutes to make */
    if (lut && warm) {
      const stills = new Set(studied.clips.filter((c) => c.kind === 'still').map((c) => c.path));
      const grades = reel.value.tracks.find((track) => track.attrs?.[REEL] === 'video').clips.filter((c) => !stills.has(c.src))
        .map((c) => ({ file: join(root, c.src), luts: [join(root, lut)], range: gradeRange(c.time) }));
      void gradedCopies(grades, root).catch(() => {});
    }
    return { reel, change, lut, message: `${reel.length} s, ${reel.shots} shots` };
  });

  const result = {
    length: built.reel.length, shots: built.reel.shots,
    soundtrack: ref.matched ? `${ref.matched.title} · ${ref.matched.artist}${ref.matched.why ? ' · ' + ref.matched.why : ''}` : ref.song ? 'Reference audio' : 'No music',
    skipped: planned.plan.skip.map(({ path, why }) => ({ path, why })),
    by: planned.by, recipeBy: ref.by,
    ...(planned.plan.problems?.length ? { notes: planned.plan.problems } : {}),
    ...(footageLimited && length - built.reel.length > 0.5
      ? { lengthNote: 'Shortened to fit your footage. Add more clips for a longer reel.' }
      : Math.abs(built.reel.length - length) > Math.max(3, length * 0.15)
      ? { lengthNote: built.reel.length < length ? `The reference ends at ${Math.round(built.reel.length)} s.` : `The reference's shots end the reel at ${Math.round(built.reel.length)} s.` } : {}),
    ...(asked.revise ? { revised: true } : {}), mirror,
  };
  const kept = {
    at: new Date().toISOString(),
    input: { reference: input.reference, ...(input.musicOnly ? { musicOnly: true, soundtrack: input.soundtrack } : {}), ...(input.briefFile ? { briefFile: input.briefFile } : {}), ...(input.brief ? { brief: input.brief } : {}), length, mirror },
    revisions: [...(saved?.revisions ?? []), ...(asked.revise ? [{ at: new Date().toISOString(), note: asked.revise }] : [])],
    result: { ...result, flashes: built.reel.flashes, brandShare: built.reel.brandShare, recipeBy: ref.by,
      ...(planned.why ? { planWhy: planned.why } : {}), ...(ref.why ? { recipeWhy: ref.why } : {}) },
    reference: { url: ref.got.url, path: ref.got.path, title: ref.got.title, uploader: ref.got.uploader ?? '', duration: ref.analysis.duration,
      size: [ref.analysis.w, ref.analysis.h], cuts: ref.analysis.cuts, stats: ref.analysis.stats, sound: ref.analysis.sound,
      bursts: ref.analysis.bursts, flash: ref.analysis.flash, song: ref.song, matched: ref.matched },
    recipe: ref.recipe,
    timing,
    plan: { ...planned.plan, placed: built.reel.placed },
    look: built.lut,
    ...(faces ? { faces: { seen: faces.seen, face: faces.face } } : {}),
    clips: studied.clips.map(({ id, path, duration, shape, created, clock, light, warmth, colour }) => ({ id, path, duration, shape, created, clock, light, warmth, colour })),
  };
  await writeFile(join(root, SAVED), JSON.stringify(kept, null, 1));
  return { result, change: built.change };
}
