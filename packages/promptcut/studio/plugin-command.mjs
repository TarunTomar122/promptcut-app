// @ts-check
/**
 * `promptcut/plugin-command`: what a plugin's action (src/actions.mjs) or command (its package.json's `bin`,
 * src/plugin-commands.mjs) imports of Promptcut's in Node, the one module it is given beside what it is run with
 * (`PROMPTCUT_PROJECT`, the project around the folder it was run in; `PROMPTCUT_PLUGIN`, its own folder; `PROMPTCUT_RUN`,
 * how `promptcut` is typed). A plugin's own code imports Node, its own files and `promptcut/…` by name, nothing of the
 * package by its path (scripts/plugin-boundary.test.mjs holds Promptcut's own to it).
 *
 *   ensureStudio(say)          the Studio running, started when none is: `{ origin, key }`
 *   openInStudio(folder, o)    a project shown in Studio (started when none runs), as an agent's work opens it
 *   post(run, path, payload)   POST to it with its key (a plugin's routes are `/api/plugins/<id>/…`), waiting as long as
 *                              it takes, and its answer
 *   agentWho(env)              who runs the command, when an agent does: `{ agent, session? }`, as what it adds is marked
 *   UsageError                 thrown for a command used wrongly
 *   projectAround(folder)      the project a folder is in: it, or the nearest folder above it that is one; null
 *   library(id)                a library the plugin requires (its manifest's `requires`): what its package exports, the
 *                              film's (`library('film')`: reading, writing and changing a project's film) or the media's
 *   launch                     a browser launched as Promptcut launches its own (browser.mjs)
 *   getMedia(words, say)       media got as `promptcut get` gets it: the person's own, Promptcut's library, a service
 *   keptNote(from)             what the person changed in Studio while an agent worked, to say once (`line`, `said()`)
 *   ffmpeg(args, opts), kill   ffmpeg run (a time limit, a folder, its frames counted), a process stopped with its children
 *   PROMPTCUT_BIN               the `promptcut` command's own file: run with Node (`process.execPath`), it is this
 *                              Promptcut's command, whichever way `promptcut` is typed here
 */
import { fileURLToPath } from 'node:url';

export { agentWho, ensureStudio, getMedia, keptNote, openInStudio, post } from './client.mjs';
export { UsageError } from '../src/usage-error.mjs';
export { ffmpeg, kill } from '../src/media-tools.mjs';
export { projectAround } from '../src/project-folder.mjs';
export { library } from '../src/plugin-library.mjs';
export { launch } from '../src/browser.mjs';

export const PROMPTCUT_BIN = fileURLToPath(new URL('../bin/promptcut.mjs', import.meta.url));
