export { usedMs, coverageOf } from 'promptcut/kernel/sequence-coverage';
import { stat } from 'node:fs/promises';
import { HttpError, readable } from 'promptcut/plugin-server';
import { clipKind } from 'promptcut/kernel/media-kind';

/**
 * Source coverage of a first cut: which of the files the agent considered made it into the draft, and for how long.
 *
 *   inventory  optional input, [{ file, reason? }]: up to 200 project files (videos, sounds, photos) the agent looked at.
 *              reason is short plain text on why an unused file was left out. Neither is ever required.
 *   coverage   [{ file, usedMs, reason? }]: every inventory file in its order, then every other used file in timeline
 *              order. usedMs is whole timeline ms across main pictures and sounds, cutaways and narration pictures,
 *              repeats counted. reason only on an unused file, and only when one was given.
 *
 * Only paths and reasons are kept; unused files are never re-checked later, so one going missing blocks nothing.
 */

export const MAX_INVENTORY = 200;
export const MAX_REASON = 240;
const MAX_PATH = 500;
const KINDS = ['video', 'sound', 'still'];
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const bad = (message) => new HttpError(400, message);
const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** The reason for a path's refusal, or '' when the path is a project-relative original media file name. */
function pathProblem(file) {
  if (typeof file !== 'string' || !file.trim() || file.length > MAX_PATH || CONTROL.test(file) || file.includes('\\')
    || file.startsWith('/') || /^[a-z]:/i.test(file) || file.split('/').some((p) => p === '..' || p === '.' || !p))
    return 'file is a path relative to the project, like assets/a.mp4.';
  /* the project's own folders (.promptcut and other dot folders, node_modules) hold no original media */
  if (file.split('/').some((p) => p.startsWith('.') || p.toLowerCase() === 'node_modules'))
    return `${file} is an internal file, not original media.`;
  if (!KINDS.includes(clipKind(file))) return `${file} is not a video, audio or photo file.`;
  return '';
}

/** The inventory as given, checked in shape only (400 on anything else); undefined when absent. Reasons are trimmed. */
export function parseInventory(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_INVENTORY)
    throw bad(`inventory is a list of up to ${MAX_INVENTORY} { file, reason? } records.`);
  const seen = new Set();
  return value.map((item, i) => {
    const at = `inventory[${i}]`;
    if (!plain(item)) throw bad(`${at} is { file, reason? }.`);
    const extra = Object.keys(item).filter((k) => !['file', 'reason'].includes(k));
    if (extra.length) throw bad(`${at} has unknown fields: ${extra.join(', ')}.`);
    const problem = pathProblem(item.file);
    if (problem) throw bad(`${at}: ${problem}`);
    if (seen.has(item.file)) throw bad(`${at}: ${item.file} is listed twice.`);
    seen.add(item.file);
    if (item.reason === undefined) return { file: item.file };
    if (typeof item.reason !== 'string' || CONTROL.test(item.reason) || !item.reason.trim() || item.reason.trim().length > MAX_REASON)
      throw bad(`${at}: reason is plain text of 1 to ${MAX_REASON} characters on one line.`);
    return { file: item.file, reason: item.reason.trim() };
  });
}

/** Each inventory file must exist now as a file the project can read. 404 when missing, 400 otherwise. */
export async function checkInventory(root, inventory, signal) {
  for (const [i, { file }] of (inventory ?? []).entries()) {
    signal?.throwIfAborted();
    let path;
    try { path = readable(root, file); }
    catch (error) {
      if (error?.status === 404) throw new HttpError(404, `inventory[${i}]: ${file} is not in the project.`);
      throw bad(`inventory[${i}]: ${file} is not a file inside the project.`);
    }
    const info = await stat(path).catch((e) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? null : Promise.reject(e)));
    if (!info) throw new HttpError(404, `inventory[${i}]: ${file} is not in the project.`);
    if (!info.isFile()) throw bad(`inventory[${i}]: ${file} is not a file.`);
  }
}

/** Convert source trims to whole milliseconds for coverage. */
export function draftLines(draft) {
  const lines = draft.clips.map((clip) => ({ file: clip.file, start: Math.round(clip.in * 1000), end: Math.round(clip.out * 1000) }));
  for (const c of draft.cutaways ?? []) {
    const line = lines[draft.clips.findIndex((clip) => clip.selection === c.selection)];
    if (line) line.cutaway = { file: c.file, start: Math.round(c.in * 1000), end: Math.round(c.out * 1000) };
  }
  return lines;
}
