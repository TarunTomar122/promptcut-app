// @ts-check
/**
 * The film library as other plugins have it (`library('film')`, promptcut/plugin-command and promptcut/plugin-server):
 * the film as Node reads and changes it, loading no browser (lib/film-core.mjs: film.html read and written, a
 * project's film changed by ops, the person's edits kept over an agent's writes), a media file's facts as ffprobe
 * tells them (its host's, loaded when first asked), and what draws a film (`drawing()`, lib/drawing.mjs: loaded when
 * asked, with the browser).
 */
export * from './lib/film-core.mjs';
/* the film view status already read for exactly this film.html text, or null: never parses, never evicts (server/snapshot.mjs) */
export { heldSnapshot } from './server/snapshot.mjs';

/**
 * A video's or sound's facts as ffprobe tells them: its length, its picture's size, whether it has a sound.
 * @param {string} file
 */
export const mediaFacts = async (file) => (await import('./lib/host.mjs')).mediaFacts(file);

/** What draws a film (lib/drawing.mjs: open, serve, render, a plugin's look), loaded when asked, with the browser. */
export const drawing = () => import('./lib/drawing.mjs');

/** A headless session using the film's local frame analysis. @param {{ person?: boolean }} [options] */
export const stillVision = async (options) => (await import('./lib/vision-stills.mjs')).stillVision(options);

/** @typedef {import('./lib/drawing.mjs').LookArgs} LookArgs   what a plugin's look was asked */
/**
 * The film's dialogue cleaned (server/sound-actions `voice`: high-pass, denoise matched to the noise, de-ess, compression, presence
 * EQ), over `input`'s range or the whole film; reversible with `restore`.
 * @param {string} root @param {Record<string, unknown>} [input] @param {AbortSignal} [signal]
 * @param {(step: { before: { text: string, rev: string }, after: { text: string, rev: string } }) => void} [onHistory]
 */
export const cleanVoice = async (root, input = {}, signal, onHistory) => (await import('./server/sound-actions.mjs')).voice(root, input, signal, onHistory);

/**
 * Sound effects for the edit (server/sound-actions `autoSfx`), only when the person asks for them: a few, on the
 * moments that want one, each landing on its frame. Run again, it replaces its own; `remove` takes them off.
 * @param {string} root @param {{ remove?: boolean, dry?: boolean, start?: number, end?: number }} [input] @param {AbortSignal} [signal]
 * @param {(step: { before: { text: string, rev: string }, after: { text: string, rev: string } }) => void} [onHistory]
 */
export const autoSfx = async (root, input = {}, signal, onHistory) => (await import('./server/sound-actions.mjs')).autoSfx(root, input, signal, onHistory);

/** The film's markers (`.promptcut/markers.json`), read and written. */
export { readMarkers, writeMarkers } from './markers.mjs';

/** Balance the film's direct sound clips, without writing the project. */
export const balanceSound = async (/** @type {string} */ root, /** @type {import('./server/ops.mjs').FilmValue} */ value,
  /** @type {{ loudness?: number, music?: string }} */ options, /** @type {AbortSignal} */ signal) =>
  (await import('./server/sound-mix.mjs')).balanceSound(root, value, options, signal);

/**
 * What an audio file is, heard rather than read from its name (server/sound-kind): an effect, music or a voice.
 * @param {string} file @param {unknown} [version] changes when the file does
 */
export const hearRole = async (file, version) => (await import('./server/sound-kind.mjs')).hearRole(file, version);

export { withoutMixGain } from './lib/sound-mix.mjs';

/** Load the sound renderer only when the drawer is opened. */
export const soundDrawer = () => import('./server/sound-actions.mjs');
