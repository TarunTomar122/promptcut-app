// @ts-check
/**
 * What a plugin learnt of a project for the projects list, kept in Studio's folder of it (`.promptcut/cache/facts.json`):
 * the film library keeps its film's length there (`duration`, in seconds) once Studio drew it. Each fact holds while
 * the files it was learnt from are as they were then (`of`: a file of the project and its modification time and size
 * when it was learnt); once one changed or went, the facts are not told. The kernel reads them without knowing what
 * they are of.
 */
import { readFileSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { writeAtomic } from './atomic.mjs';
import { PROJECT_DIR } from '../../src/project-folder.mjs';

const FACTS = ['cache', 'facts.json'];
const keyOf = (/** @type {{ mtimeMs: number, size: number }} */ info) => `${info.mtimeMs}:${info.size}`;

/**
 * Keep `facts` of the project at `root`, learnt from `of` (each a file of it, with its stat as it was read then).
 * @param {string} root @param {Record<string, unknown>} facts @param {Record<string, { mtimeMs: number, size: number }>} of
 */
export async function writeProjectFacts(root, facts, of) {
  const file = join(root, PROJECT_DIR, ...FACTS);
  await mkdir(dirname(file), { recursive: true });
  parsed.delete(root);
  await writeAtomic(file, JSON.stringify({ ...facts, of: Object.fromEntries(Object.entries(of).map(([path, info]) => [path, keyOf(info)])) }));
}

/* The facts file as last parsed, by project: read again only when its stamp changed. The files they were learnt from
   are checked on every read, as before. A file changed within RACY_MS of the read is not remembered (coarse disk times). */
/** @type {Map<string, { stamp: string, of: unknown, facts: Record<string, unknown> }>} */
const parsed = new Map();
const KEPT = 4096;
const RACY_MS = 3000;

/** The facts kept of the project at `root`, while the files they were learnt from are as they were; else none. @param {string} root @returns {Record<string, unknown>} */
export function readProjectFacts(root) {
  try {
    const file = join(root, PROJECT_DIR, ...FACTS);
    const info = statSync(file, { bigint: true, throwIfNoEntry: false });
    if (!info) { parsed.delete(root); return {}; }
    const stamp = `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
    let kept = parsed.get(root);
    if (kept?.stamp !== stamp) {
      parsed.delete(root);
      const { of, ...facts } = JSON.parse(readFileSync(file, 'utf8'));
      kept = { stamp, of, facts };
      const now = Date.now();
      if (now - Number(info.mtimeNs / 1_000_000n) > RACY_MS) {
        if (parsed.size >= KEPT) parsed.delete(/** @type {string} */ (parsed.keys().next().value));
        parsed.set(root, kept);
      }
    }
    const { of, facts } = kept;
    for (const [path, key] of Object.entries(of && typeof of === 'object' ? of : {})) {
      if (path.split('/').includes('..') || keyOf(statSync(join(root, path))) !== key) return {};
    }
    return structuredClone(facts);
  } catch { return {}; }
}
