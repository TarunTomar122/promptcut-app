// @ts-check
/**
 * A project's markers (`.promptcut/markers.json`): named, colored places on the film or on a clip, set in Studio's
 * timeline (M). Studio's own, beside film.html, not in it (SPEC §1: an editor's own state lives in `.promptcut/`): a marker
 * changes nothing in the film. A marker is `{ id, t, clip?, name?, color }`: `t` in film seconds, or with `clip` (a
 * clip's id) in seconds of that clip's file (see the edit's lib/markers.ts). The film library's routes read and write
 * them (server.mjs: `projects/<p>/markers`).
 */
import { serial, readProjectFilm } from './server/film.mjs';
import { replaceIfStill } from './server/person-edits.mjs';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { HttpError, TOOL_DIR, writeAtomic } from 'promptcut/plugin-server';

export const MARKERS_FILE = `${TOOL_DIR}/markers.json`;
const COLORS = ['blue', 'green', 'yellow', 'orange', 'red', 'purple'];
const MAX = 1000;
const NAME_MAX = 80;

/**
 * @typedef {{ id: string, t: number, clip?: string, name?: string, color: string, end?: number, spot?: Spot }} Marker
 * A film marker may span `t`..`end` (film seconds). A `spot` is a place Auto Cut suggests for B-roll: its `kind`
 * (tweet, screenshot, stat…) and a `note` on what to show.
 * @typedef {{ kind: string, note?: string }} Spot
 */
const SPOT_KIND_MAX = 24;
const SPOT_NOTE_MAX = 600;

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The markers as kept: what is not one is left out. @param {unknown} raw @returns {Marker[]} */
export function parseMarkers(raw) {
  if (!Array.isArray(raw)) return [];
  /** @type {Marker[]} */
  const out = [];
  const ids = new Set();
  for (const m of raw) {
    if (!isRecord(m) || typeof m.id !== 'string' || !m.id || m.id.length > 64 || ids.has(m.id)) continue;
    if (typeof m.t !== 'number' || !Number.isFinite(m.t) || m.t < 0) continue;
    ids.add(m.id);
    const name = typeof m.name === 'string' ? m.name.trim().slice(0, NAME_MAX) : '';
    out.push({
      id: m.id,
      t: Math.round(m.t * 1000) / 1000,
      ...(typeof m.clip === 'string' && m.clip ? { clip: m.clip.slice(0, 200) } : {}),
      ...(name ? { name } : {}),
      color: COLORS.includes(String(m.color)) ? String(m.color) : 'blue',
      ...spanOf(m),
    });
    if (out.length >= MAX) break;
  }
  return out;
}

/** A film marker's span and spot, as kept: an end after its start, a spot with a kind. @param {Record<string, unknown>} m */
function spanOf(m) {
  if (m.clip || typeof m.end !== 'number' || !Number.isFinite(m.end) || typeof m.t !== 'number' || m.end <= m.t) return {};
  const spot = isRecord(m.spot) && typeof m.spot.kind === 'string' && m.spot.kind.trim()
    ? { kind: m.spot.kind.trim().slice(0, SPOT_KIND_MAX), ...(typeof m.spot.note === 'string' && m.spot.note.trim() ? { note: m.spot.note.trim().slice(0, SPOT_NOTE_MAX) } : {}) }
    : null;
  return { end: Math.round(m.end * 1000) / 1000, ...(spot ? { spot } : {}) };
}

/** @param {string} root @returns {Promise<Marker[]>} */
export async function readMarkers(root) {
  try {
    return parseMarkers(JSON.parse(await readFile(join(root, MARKERS_FILE), 'utf8')));
  } catch { return []; }
}

/** Keep delayed suggestions from undoing a dismissal, another marker edit or a new cut.
 * @param {string} root @param {unknown} list
 * @param {{ expected?: Marker[], revision?: string, signal?: AbortSignal }} [guard]
 * @returns {Promise<Marker[]>}
 */
export function writeMarkers(root, list, guard = {}) {
  return serial(root, async () => {
    if (!Array.isArray(list)) throw new HttpError(400, 'markers: a list of { id, t, clip?, name?, color }');
    const kept = parseMarkers(list);
    const file = join(root, MARKERS_FILE);
    const text = `${JSON.stringify(kept, null, 2)}\n`;
    await mkdir(dirname(file), { recursive: true });
    if (guard.expected) {
      const conflict = new HttpError(409, 'The timeline or markers changed. Find B-roll spots again on the current edit.');
      if (guard.revision && (await readProjectFilm(root)).rev !== guard.revision) throw conflict;
      const before = await readFile(file, 'utf8').catch((e) => e.code === 'ENOENT' ? null : Promise.reject(e));
      let current;
      try { current = before === null ? [] : JSON.parse(before); } catch { throw conflict; }
      if (!Array.isArray(current) || JSON.stringify(parseMarkers(current)) !== JSON.stringify(guard.expected)) throw conflict;
      if (kept.length !== list.length) throw new HttpError(409, 'The timeline has too many markers. Remove some before finding new spots.');
      guard.signal?.throwIfAborted();
      if (!await replaceIfStill(file, before, text)) throw conflict;
    } else {
      await writeAtomic(file, text);
    }
    return kept;
  });
}
