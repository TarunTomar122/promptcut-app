// @ts-check
import { readFilmFile } from '../lib/film-doc.mjs';

/**
 * A validated, immutable view shared by playback, captions, preview and history.
 * Callers always supply the bytes they just read. A file changed in place, even
 * with the same size and mtime, immediately supersedes the previous view.
 * Keep just the most recent valid film, without its parser layout or handles.
 * @typedef {Pick<ReturnType<typeof readFilmFile>, 'value' | 'doc' | 'problems'>} Parsed
 */

/** @type {{text: string, parsed: Parsed} | undefined} */
let last;

/** @param {object} data */
function freezeTree(data) {
  // Overrides may contain deeply nested JSON. Use an explicit stack and skip
  // shared children already visited through the raw or the normalized tree.
  const todo = [data];
  while (todo.length) {
    const value = /** @type {object} */ (todo.pop());
    if (Object.isFrozen(value)) continue;
    Object.freeze(value);
    for (const child of Object.values(value)) if (child && typeof child === 'object') todo.push(child);
  }
}

/** @param {string} text @returns {Parsed} */
export function filmSnapshot(text) {
  if (last?.text === text) return last.parsed;
  const { value, doc, problems } = readFilmFile(text);
  const parsed = { value, doc, problems };
  freezeTree(parsed);
  if (doc && text.length <= 1024 * 1024) last = { text, parsed };
  return parsed;
}
