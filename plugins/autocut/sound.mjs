import { library } from 'promptcut/plugin-server';

const SOUND_META = /^<meta name="promptcut-sound" content="(on|off):(low|medium|high)">$/m;
export const DEFAULT_SOUND = { on: true, music: 'medium' };

/** The project's Sound setting: on unless turned off (every project, Auto Cut or not, is balanced as it is edited). */
export function soundSetting({ text }) {
  const match = SOUND_META.exec(text);
  if (match) return { on: match[1] === 'on', music: match[2] };
  return DEFAULT_SOUND;
}

// A project setting in the same atomic write as its mix, retained even when the last dialogue clip is removed.
export function withSoundSetting(film, text, { on, music }) {
  const tag = `<meta name="promptcut-sound" content="${on ? 'on' : 'off'}:${music}">`;
  if (SOUND_META.test(text)) return text.replace(SOUND_META, tag);
  const { layout } = film.readFilmFile(text);
  const head = text.slice(0, layout.bodyStart);
  const body = /<body\b[^>]*>$/i.exec(head);
  const at = layout.headEnd >= 0 ? layout.headEnd : body?.index ?? layout.bodyStart;
  return `${text.slice(0, at)}\n${tag}\n${text.slice(at)}`;
}

/**
 * What is heard, as a key: what the sound balance reads (the tracks that sound, each audible clip's file, trim, place,
 * speed, volume, fades and gain marks). A caption track, a picture, a look or a flip, and a silent picture (the cut's
 * own video rows, its sound on rows of their own) change nothing in it.
 */
export function soundSignature(film, value, setting) {
  const audible = (clip) => ['sound', 'video'].includes(film.kindOf(clip)) && clip.volume !== 0 && !clip.disabled;
  return JSON.stringify([setting, value?.tracks.filter((track) => track.clips.some(audible)).map((track) => [
    track.hidden, track.muted, track.locked, track.attrs?.['data-sound-role'],
    track.clips.filter(audible).map((clip) => [
      clip.id, clip.src, clip.time, clip.at, clip.speed, clip.reverse, clip.stream, clip.volume, clip.disabled, film.clipFade(clip),
      ...['data-voice-edits', 'data-audio-gain', 'data-locked', 'data-sound-role', 'data-sound-mix', 'data-sound-manual'].map((key) => clip.attrs?.[key]),
    ]),
  ])]);
}

/** `tell` (optional): `onStep(message)` and `onChanges(changes)`, what it is on and what it set (film's balanceSound). */
export async function mixSound(root, value, setting, signal, tell = {}) {
  const film = await library('film');
  const { loudness } = await film.readProjectSettings(root);
  return film.balanceSound(root, value, { loudness, music: setting.music, ...tell }, signal);
}

export async function balanceStage(root, value, setting, progress, signal) {
  if (!setting.on) {
    progress({ step: 'sound', status: 'skipped', reason: 'disabled' });
    return value;
  }
  progress({ step: 'sound', status: 'running' });
  try {
    const mixed = await mixSound(root, value, setting, signal);
    progress({ step: 'sound', status: 'done' });
    return mixed ?? value;
  } catch (error) {
    signal?.throwIfAborted();
    progress({ step: 'sound', status: 'error', message: error.message });
    return value;
  }
}

/**
 * What a balance set, in a few plain words for the timeline's status line: the music under the voice, effects turned
 * down, the voice evened out. No file names or numbers: the levels are on the clips, and Undo is beside the line.
 */
export function saidMix(changes) {
  const parts = [];
  const music = changes.filter((c) => c.role === 'music');
  const sfx = changes.filter((c) => c.role === 'sfx');
  const voices = changes.filter((c) => c.role !== 'music' && c.role !== 'sfx');
  if (music.length) parts.push(music.some((c) => c.ducked) ? 'Music now dips while you talk' : 'Music set under your voice');
  if (sfx.length) parts.push(`${parts.length ? 'sound' : 'Sound'} ${sfx.length === 1 ? 'effect' : 'effects'} turned down`);
  if (voices.length) parts.push(`${parts.length ? 'voice' : 'Voice'} evened out`);
  return parts.join(', ');
}
