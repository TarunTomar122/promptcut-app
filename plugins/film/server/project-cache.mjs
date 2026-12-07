// @ts-check
/**
 * What a project measured, kept in its `.promptcut/cache/<name>` as JSON, so it is not measured again each time the
 * app opens: read once per project, written when told to (once a batch is done), never half-written.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * @template {Record<string, any>} T
 * @param {string} name @param {() => T} empty its fields when nothing is kept yet @param {(store: T) => void} [trim] run before each write
 */
export function projectCache(name, empty, trim) {
  /** @type {Map<string, Promise<T & { dirty: boolean }>>} */
  const stores = new Map();
  const fileOf = (/** @type {string} */ root) => join(root, '.promptcut', 'cache', name);
  /** @param {string} root */
  const open = (root) => {
    if (!stores.has(root)) {
      stores.set(root, readFile(fileOf(root), 'utf8').then((text) => {
        const { version, ...fields } = JSON.parse(text);
        return version === 1 ? { ...empty(), ...fields, dirty: false } : null;
      }).catch(() => null).then((got) => got ?? { ...empty(), dirty: false }));
      if (stores.size > 32) stores.delete(/** @type {string} */ (stores.keys().next().value));
    }
    return /** @type {Promise<T & { dirty: boolean }>} */ (stores.get(root));
  };
  /** @param {string} root */
  const save = async (root) => {
    const store = await open(root);
    if (!store.dirty) return;
    store.dirty = false;
    trim?.(store);
    const { dirty: _, ...fields } = store;
    const file = fileOf(root), part = `${file}.${process.pid}.part`;
    await mkdir(join(root, '.promptcut', 'cache'), { recursive: true });
    await writeFile(part, JSON.stringify({ version: 1, ...fields }));
    await rename(part, file);
  };
  return { open, save };
}
