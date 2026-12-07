import { clipAudio, withAudioLanes } from './film-doc.mjs';

export const MIX_GAIN = 'data-sound-mix';
export const MUSIC_DEPTH = { low: 22, medium: 19, high: 16 };
/* how far under the voice an effect sits (dB, its loudness against the talking's): heard, never over the words */
export const SFX_UNDER = 13;
const db = (gain) => 20 * Math.log10(gain);
const gain = (level) => Math.min(5, Number((10 ** (level / 20)).toPrecision(8)));

function priorGain(clip) {
  const match = /^(\d+(?:\.\d+)?(?:e[+-]?\d+)?):(\d+(?:\.\d+)?(?:e[+-]?\d+)?)$/i.exec(clip.attrs?.[MIX_GAIN] ?? '');
  return match && match.slice(1).map(Number);
}

export function handSetGain(clip) {
  const { lanes } = clipAudio(clip);
  const prior = priorGain(clip);
  return clip.attrs?.['data-sound-manual'] === 'true' || Boolean(lanes.level || lanes.duck || lanes.mute || lanes.solo)
    || (clip.volume ?? 1) !== (prior?.[1] ?? 1);
}

export function withoutMixGain(clip) {
  const prior = priorGain(clip);
  if (!prior) return clip;
  const { lanes } = clipAudio(clip);
  delete lanes['auto-duck'];
  const clean = withAudioLanes(clip, lanes);
  delete clean.attrs[MIX_GAIN];
  if ((clip.volume ?? 1) === prior[1]) {
    if (prior[0] === 1) delete clean.volume;
    else clean.volume = prior[0];
  }
  if (!Object.keys(clean.attrs).length) delete clean.attrs;
  return clean;
}

function maxOverlap(rows) {
  const edges = rows.flatMap(({ at, length }) => [[at, 1], [at + length, -1]]);
  edges.sort(([a, x], [b, y]) => a - b || x - y);
  let active = 0, max = 1;
  for (const [, step] of edges) max = Math.max(max, active += step);
  return max;
}

function mergeSpeech(voices) {
  const spans = voices.flatMap(({ speech, at, length }) => (speech ?? [[0, length]]).map(([a, b]) => [a + at, b + at]));
  const joined = [];
  for (const [start, end] of spans.sort(([a], [b]) => a - b)) {
    const last = joined.at(-1);
    if (last && start - last[1] <= 1.5) last[1] = Math.max(last[1], end);
    else joined.push([start, end]);
  }
  return joined;
}

function musicCurve(speech, at, length, quiet) {
  const ramp = 0.3;
  const end = at + length;
  const windows = speech.filter(([a, b]) => b + ramp > at && a - ramp < end);
  // These windows are already at least 1.5 seconds apart.
  const points = windows.flatMap(([a, b]) => [[a - ramp, 1], [a, quiet], [b, quiet], [b + ramp, 1]]);
  if (!points.length) return null;
  const valueAt = (time) => {
    const i = points.findIndex(([t]) => t > time);
    if (i <= 0) return 1;
    const [a, x] = points[i - 1], [b, y] = points[i];
    return x + (y - x) * (time - a) / (b - a);
  };
  return [[0, valueAt(at)], ...points.filter(([t]) => t > at && t < end).map(([t, v]) => [t - at, v]), [length, valueAt(end)]];
}

/** Measured levels are at unity gain. Speech ranges are clip-local playback seconds. */
export function planMix(rows, { loudness = -14, music = 'medium' } = {}) {
  const voices = rows.filter((row) => ['dialogue', 'voice'].includes(row.role) && Number.isFinite(row.lufs) && row.speech?.length !== 0);
  const adjustable = voices.filter((row) => !row.fixed);
  const voiceCeiling = -3 - db(maxOverlap(voices));
  /* The level is set by the clips that carry the talking. A sliver of a cut or a stretch of room tone (a second or less,
   * or quieter than any speech) measures near silence with a click for a peak: as a basis it would turn every voice down. */
  const talking = adjustable.filter(({ lufs, length }) => lufs > -45 && !(length < 1));
  const basis = talking.length ? talking : adjustable;
  // Use one achievable level so a quiet or particularly peaky clip does not stick out at a cut.
  const voiceTarget = basis.reduce((target, { lufs, peak }) =>
    Math.min(target, lufs + Math.min(db(5), voiceCeiling - (peak ?? -Infinity))), loudness);
  const gains = talking.map(({ lufs }) => voiceTarget - lufs).sort((a, b) => a - b);
  /* the rest play at the talking clips' usual gain, so the room tone matches across a join */
  const restGain = gains[Math.floor(gains.length / 2)];
  const levels = voices.map((row) => row.fixed ? row.lufs + db(row.volume ?? 1) : voiceTarget).sort((a, b) => a - b);
  const reference = levels[Math.floor(levels.length / 2)] ?? loudness;
  const speech = mergeSpeech(voices);
  const musicRows = rows.filter(({ role }) => role === 'music');
  const beds = maxOverlap(musicRows);
  /* effects by the voice they play under, not a level of their own: a whoosh as loud beside a quiet recording as
     beside a loud one. A sound too short to measure (under 0.4 s) by its peak, an effect's usual 14 dB over its
     loudness; never over the voice's ceiling */
  const effects = maxOverlap(rows.filter(({ role }) => role === 'sfx'));
  const sfxLevel = reference - SFX_UNDER - db(effects);
  const sfxCeiling = voiceCeiling - db(effects);
  const effectLoudness = ({ lufs, peak }) => Number.isFinite(lufs) && lufs > peak - 30 ? lufs : peak - 14;
  const depth = MUSIC_DEPTH[music] ?? MUSIC_DEPTH.medium;

  const plan = new Map();
  for (const row of rows) {
    if (row.fixed) continue;
    const { id, role, lufs, peak, at, length } = row;
    /* an effect's own small level change (each cue varied by up to 1 dB) is kept */
    if (role === 'sfx' && Number.isFinite(peak)) plan.set(id, { volume: gain(Math.min(sfxLevel - effectLoudness(row) + (row.trim ?? 0), sfxCeiling - peak)) });
    else if (voices.includes(row)) {
      const level = talking.includes(row) || restGain === undefined ? voiceTarget - lufs : restGain;
      plan.set(id, { volume: gain(Math.min(level, voiceCeiling - (peak ?? -Infinity))) });
    }
    else if (role === 'music' && Number.isFinite(lufs)) {
      // Allocate headroom to overlapping beds and account for the actual gain cap before choosing the duck ratio.
      const volume = gain(Math.min(reference - (depth - 10) - db(beds) - lufs, -14 - db(beds) - (peak ?? -Infinity)));
      const duck = Math.min(1, gain(reference - depth - db(beds) - lufs) / volume);
      plan.set(id, { volume, duck: duck < 1 ? musicCurve(speech, at, length, duck) : null });
    }
  }
  return plan;
}

export function applyMixGain(clip, { volume, duck }) {
  const prior = priorGain(clip);
  const previous = clip.volume ?? 1;
  const { lanes } = clipAudio(clip);
  if (volume === previous && JSON.stringify(duck ?? null) === JSON.stringify(lanes['auto-duck'] ?? null)) return clip;
  delete lanes['auto-duck'];
  if (duck) lanes['auto-duck'] = duck;
  const mixed = withAudioLanes(clip, lanes);
  if (volume === 1) delete mixed.volume;
  else mixed.volume = volume;
  mixed.attrs[MIX_GAIN] = `${prior?.[0] ?? previous}:${volume}`;
  return mixed;
}
