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

export function soundSignature(film, value, setting) {
  return JSON.stringify([setting, value?.tracks.map((track) => [
    track.hidden, track.muted, track.locked, track.attrs?.['data-sound-role'],
    track.clips.filter((clip) => ['sound', 'video'].includes(film.kindOf(clip))).map((clip) => [
      clip.id, clip.src, clip.time, clip.at, clip.speed, clip.reverse, clip.stream, clip.volume, clip.disabled, film.clipFade(clip),
      ...['data-voice-edits', 'data-audio-gain', 'data-locked', 'data-sound-role', 'data-sound-mix', 'data-sound-manual'].map((key) => clip.attrs?.[key]),
    ]),
  ])]);
}

export async function mixSound(root, value, setting, signal) {
  const film = await library('film');
  const { loudness } = await film.readProjectSettings(root);
  return film.balanceSound(root, value, { loudness, music: setting.music }, signal);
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
