/**
 * Promptcut's bundled looks put in a project: a look named by its preset (a recipe's `look.preset`) installed as a file
 * of the project, under a name of its bytes (looks/luts/promptcut-<slug>-<sha8>.cube): installed once, never written
 * over (a person's edited copy keeps its own name and contents).
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { HttpError, inside } from 'promptcut/plugin-server';
import { bundledLook } from 'promptcut/kernel/server/library';

/** The project path of the bundled look `slug`, put in the project if it is not there yet. */
export async function installLook(root, slug) {
  const look = /^[a-z0-9-]{1,40}$/.test(slug) ? bundledLook(slug) : null;
  if (!look) throw new HttpError(404, `No bundled look called "${slug}".`);
  const bytes = await readFile(look.path);
  const base = `looks/luts/promptcut-${look.slug}-${createHash('sha256').update(bytes).digest('hex').slice(0, 8)}`;
  /* one changed in the project is kept as it is, the bundled one put beside it (never asked to rename) */
  for (let n = 1; n < 50; n++) {
    const path = n === 1 ? `${base}.cube` : `${base}-${n}.cube`;
    const file = inside(root, path);
    const kept = await readFile(file).catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
    if (kept?.equals(bytes)) return path;
    if (kept) continue;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes, { flag: 'wx' }).catch((error) => { if (error.code !== 'EEXIST') throw error; });
    return path;
  }
  throw new HttpError(409, `Too many changed copies of ${base}.cube.`);
}

/** Modules whose look names a bundled preset: the preset installed, and the module given its file. */
/** The look a switch turned on picks when none is chosen yet: a natural one, never a warm one put on footage that may
    be warm already (it read orange). */
export const DEFAULT_LOOK = 'clean-natural';

export async function withLookFile(root, modules) {
  const look = modules?.look;
  if (!look || typeof look !== 'object') return modules;
  /* switched on with no look chosen (and none kept from before): the default one, not an error */
  if (look.on && !look.preset && !look.path) return withLookFile(root, { ...modules, look: { ...look, preset: DEFAULT_LOOK, strength: look.strength ?? 90 } });
  if (!('preset' in look)) return modules;
  const { preset, ...rest } = look;
  return { ...modules, look: { ...rest, path: rest.on === false && !preset ? rest.path ?? null : await installLook(root, String(preset)) } };
}
