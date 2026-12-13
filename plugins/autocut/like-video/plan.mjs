/**
 * The recipe (reference.mjs recipeOf) made into Auto Cut's modules and the steps around them: how tightly to cut,
 * which captions, which look and how strong, how loud the music sits, whether to punch in, whether to arrange the
 * person's B-roll, mark places for more, and lay their music under the voice. Each decision says why. Pure.
 */

/** Punch-ins: every other part of the cut this much closer (%). */
export const PUNCH_SCALE = 112;

/** How strong a look is laid on: the golden room by how warm the video is (60–100 %), any other at 80 %. */
export function lookStrength({ preset, warmth }) {
  if (preset !== 'golden-room') return 80;
  return Math.round(Math.max(60, Math.min(100, 50 + warmth * 0.6)));
}

/**
 * Auto Cut's modules for the recipe, and why each is set as it is. `broll`: how many B-roll clips the person gave;
 * `mirror`: whether to flip the talking head.
 */
export function modulesFor(recipe, { broll = 0, mirror = false } = {}) {
  const why = {};
  const pauses = recipe.pauses ? `its pauses run ${recipe.pauses.median} s (75 % under ${recipe.pauses.p75} s)` : 'its sound could not be read';
  why.cuts = `${recipe.pace} pace: ${pauses}`;
  const { position, ...type } = recipe.captions;
  const line = type.line ?? (position === 'top' ? 16 : position === 'middle' ? 50 : null);
  const captions = type.style === 'none' ? { on: false, style: 'quiet' } : { on: true, ...type, ...(line ? { line } : {}) };
  why.captions = recipe.captions.style === 'none' ? 'it has no captions' : `${recipe.captions.style} captions at ${line ?? 90}% of the frame`;
  const look = recipe.look.preset === 'none' ? { on: false } : { on: true, preset: recipe.look.preset, strength: lookStrength(recipe.look) };
  why.look = recipe.look.preset === 'none' ? 'it has no visible grade' : `${recipe.look.preset} at ${look.strength} % (its warmth ${recipe.look.warmth} of 100)`;
  const level = recipe.music.under ? recipe.music.level ?? 'medium' : 'medium';
  why.sound = recipe.music.under ? `music sits ${level} under the voice, as in it` : 'no music under its voice';
  why.punch = recipe.punchIns ? `its framing changes between cuts: every other part ${PUNCH_SCALE} % closer` : 'its framing stays the same';
  /* a video that stays on the face (under a tenth B-roll) is copied as that: the person's clips are left in Media */
  const faceOnly = recipe.broll.share != null && recipe.broll.share < 0.1;
  why.arrange = !broll ? 'no B-roll clips in the project' : faceOnly ? `it stays on the face (${Math.round(recipe.broll.share * 100)} % B-roll), so your clips are left in Media`
    : `your ${broll} B-roll clip${broll === 1 ? '' : 's'} placed where they fit`;
  return {
    modules: {
      cuts: { on: true, pace: recipe.pace, retakes: true },
      captions,
      look,
      sound: { on: true, music: level },
      mirror: { on: Boolean(mirror) },
      broll: { on: false },
      arrange: { on: broll > 0 && !faceOnly },
      punch: { on: Boolean(recipe.punchIns), scale: PUNCH_SCALE },
    },
    why,
  };
}

/**
 * Whether to mark the places B-roll would go (spots.mjs): the video leans on B-roll (a fifth of it or more) and the
 * person gave fewer clips than it would use over their `seconds` of talking (that share of them, a clip each 6 s).
 */
export function wantSpots(recipe, { broll = 0, seconds = 0 } = {}) {
  const share = recipe.broll.share;
  if (share == null || share < 0.2) return { mark: false, why: share == null ? 'how much B-roll it uses is unknown' : 'it uses little B-roll' };
  const would = Math.max(2, Math.round((seconds * share) / 6));
  return broll >= would
    ? { mark: false, why: `your ${broll} clips cover it` }
    : { mark: true, why: `it is ${Math.round(share * 100)} % B-roll and you gave ${broll} of the ~${would} clips it would use: the places for more are marked` };
}

/** The music to lay under the voice: the person's first music file when the video has music under its voice. */
export function musicChoice(recipe, files) {
  if (!recipe.music.under) return { path: null, why: files.length ? `the video has no music under its voice, so ${files[0].path.split('/').pop()} is left out` : 'the video has no music under its voice' };
  if (!files.length) return { path: null, why: 'the video has music under its voice: add a song to the project and run again to have one' };
  return { path: files[0].path, why: `the video has music under its voice: ${files[0].path.split('/').pop()} plays under yours, ${recipe.music.level ?? 'medium'}` };
}

/**
 * The music laid end to end over `length` seconds of film from 0: a clip of the song, again from its start when it
 * runs out (each `duration` long), the last faded out. Each a clip of the film (`data-sound-role` music: Sound sets
 * its level under the voice and ducks it).
 */
export function musicClips(src, duration, length, { fade = 2, id = 'like-video-music' } = {}) {
  if (!(duration > 1) || !(length > 0)) return [];
  const out = [];
  for (let at = 0, n = 1; at < length - 0.05; at += duration, n++) {
    const take = Math.min(duration, length - at);
    /* no volume of its own: one set here would read as set by hand, and Sound would leave it, unducked */
    out.push({ src, id: n === 1 ? id : `${id}-${n}`, at: Math.round(at * 1000) / 1000, time: [0, Math.round(take * 1000) / 1000],
      attrs: { 'data-sound-role': 'music' } });
  }
  const last = out.at(-1);
  last.overrides = [{ fade: [0, Math.min(fade, last.time[1] / 2)] }];
  return out;
}
