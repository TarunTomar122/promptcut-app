// @ts-check
/** Models installed on this computer. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { builtInRoot, libraryCache, libraryFile } from '../studio/server/library.mjs';

/** @typedef {{ path: string, bytes: number, sha256: string }} ModelFile */
/** @typedef {{ id: string, files: ModelFile[] }} ModelEntry */

const readJson = (/** @type {string} */ name) => { try { return JSON.parse(readFileSync(join(builtInRoot(), name), 'utf8')); } catch { return null; } };

/** Every model listed. @returns {ModelEntry[]} */
export function modelEntries() {
  const listed = readJson('local-models.json');
  return Array.isArray(listed?.models) ? listed.models.filter((/** @type {ModelEntry} */ model) => modelReady(model)) : [];
}

/** One model listed, by its id; null for none. */
export const modelEntry = (/** @type {string} */ id) => modelEntries().find((m) => m.id === id) ?? null;

const marks = () => join(libraryCache(), 'models');
/** The mark of a model whose every file was checked, named for what is listed of them. */
const okFile = (/** @type {ModelEntry} */ m) => join(marks(), `${m.id}.${createHash('sha256').update(m.files.map((f) => f.sha256).join()).digest('hex').slice(0, 12)}.ok`);
/** The mark of a model turned off, or removed: not used, and not fetched by itself. */
const offFile = (/** @type {ModelEntry} */ m) => join(marks(), `${m.id}.off`);

/** Whether every file of the model is part of this checkout's library (a source checkout's: it cannot be removed). */
export const modelBuiltIn = (/** @type {ModelEntry} */ m) => m.files.every((f) => libraryFile(f.path)?.startsWith(builtInRoot()));

/** Whether the model can run here: every file of it on this computer, and checked (or part of this checkout's library). */
export function modelReady(/** @type {ModelEntry} */ m) {
  const files = m.files.map((f) => libraryFile(f.path));
  if (files.some((f) => !f)) return false;
  return files.every((f) => f?.startsWith(builtInRoot())) || existsSync(okFile(m));
}

/** Where the model's file `path` is on this computer (it is ready). */
export const modelFile = (/** @type {string} */ path) => /** @type {string} */ (libraryFile(path));

/** Whether the model is to be used: not turned off. */
export const modelOn = (/** @type {ModelEntry} */ m) => !existsSync(offFile(m));

/** Whether an installed model is ready and enabled. */
export function modelState(/** @type {ModelEntry} */ m) {
  return modelOn(m) && modelReady(m) ? 'ready' : 'off';
}

/** The model turned on (fetched now when it is not here) or off (kept, not used). */
export function setModelOn(/** @type {boolean} */ on, /** @type {ModelEntry} */ m) {
  mkdirSync(marks(), { recursive: true });
  if (on) rmSync(offFile(m), { force: true });
  else writeFileSync(offFile(m), '');
}

/**
 * The model's fetched files thrown away (a runtime another model still has stays), and the model turned off; a download
 * of it running is stopped first (cancelled).
 */
export function removeModel(/** @type {ModelEntry} */ m) {
  setModelOn(false, m);
  const kept = new Set(modelEntries().filter((o) => o.id !== m.id && modelReady(o)).flatMap((o) => o.files.map((f) => f.path)));
  for (const f of m.files) {
    const file = libraryFile(f.path);
    if (file && !kept.has(f.path) && !file.startsWith(builtInRoot())) rmSync(file, { force: true });
  }
  rmSync(okFile(m), { force: true });
}

/** How much of the model is on this computer, in bytes. */
export function modelBytesHere(/** @type {ModelEntry} */ m) {
  return m.files.reduce((bytes, file) => bytes + (libraryFile(file.path) ? file.bytes : 0), 0);
}
