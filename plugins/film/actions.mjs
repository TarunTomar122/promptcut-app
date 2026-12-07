// @ts-check
/**
 * The film library's actions (its plugin.json `actions`, src/actions.mjs in the kernel): `look` and `render`, which an
 * agent calls as tools and a person or a script runs as `promptcut look` and `promptcut render`. Each runs the film's own
 * look or render as its command does (`promptcut/plugin-command` runFilmCommand): the project shown in Studio first,
 * ffmpeg needed, the browser fetched once.
 */
import { runFilmCommand } from './lib/film-command.mjs';

/** @typedef {{ run: string, say: (line: string) => void, cwd: string }} Context */

/** The options of an input that are these. @param {Record<string, unknown>} input @param {string[]} names */
const optionsOf = (input, names) => Object.fromEntries(names.filter((n) => input[n] !== undefined).map((n) => [n, input[n]]));
/** What and when, as the command's words. @param {Record<string, unknown>} input */
const wordsOf = (input) => (Array.isArray(input.target) ? input.target.map(String) : []);

/** @param {Record<string, unknown>} input @param {Context} context */
export const look = (input, { run, say, cwd }) => runFilmCommand('look', wordsOf(input), optionsOf(input, ['count', 'full', 'loudness']), { run, say, cwd });

/** @param {Record<string, unknown>} input @param {Context} context */
export const render = (input, { run, say, cwd }) => runFilmCommand('render', wordsOf(input),
  optionsOf(input, ['out', 'fps', '4k', 'scale', 'blur', 'samples', 'shutter', 'alpha', 'workers', 'subtitles', 'loudness']), { run, say, cwd });

/** @param {Parameters<import('./server/bundled-looks.mjs').applyBundledLook>[1]} input @param {{ project: string | null }} context */
export async function lookApply(input, { project }) {
  if (!project) return { ok: false, usage: true, lines: ["Run this in the film's project folder."] };
  if (Boolean(input.clip) === Boolean(input.allVideo)) {
    return { ok: false, usage: true, lines: ['Choose --clip <clip-id> or --all-video.'] };
  }
  try {
    const { applyBundledLook } = await import('./server/bundled-looks.mjs');
    const data = await applyBundledLook(project, input);
    return { ok: true, data, lines: [`Applied ${input.id} at ${data.strength}% to ${data.clips.length} video clip(s).`, data.path] };
  } catch (e) {
    return { ok: false, lines: [e instanceof Error ? e.message : String(e)] };
  }
}

/** @param {'library' | 'music' | 'voice' | 'sfx' | 'adjust' | 'inspect' | 'autoSfx' | 'find' | 'roomTone'} verb */
function soundAction(verb) {
  /** @param {Record<string, any>} input @param {{ project: string | null, signal?: AbortSignal }} context */
  return async (input, { project, signal }) => {
    if (!project && verb !== 'library') return { ok: false, usage: true, lines: ["Run this in the film's project folder."] };
    try {
      const sound = await import('./server/sound-actions.mjs');
      const data = await sound[verb](/** @type {string} */ (project), input, signal);
      return { ok: true, data, lines: [JSON.stringify(data, null, 2)] };
    } catch (error) {
      return { ok: false, lines: [error instanceof Error ? error.message : String(error)] };
    }
  };
}

export const soundLibrary = soundAction('library');
export const soundMusic = soundAction('music');
export const soundVoice = soundAction('voice');
export const soundSfx = soundAction('sfx');
export const soundMix = soundAction('adjust');
export const soundInspect = soundAction('inspect');
export const soundAuto = soundAction('autoSfx');
export const soundFind = soundAction('find');
export const soundRoom = soundAction('roomTone');
