/**
 * Which Promptcut this process is. Two apps, each with its own name, bundle id, data folder and Studio home, so the
 * one run from this repository never shares a window, a lock or a Studio with the installed one. Projects are the
 * person's, so every app but the bench shares one library: the one ~/.promptcut says (`sharedHome`; by default
 * ~/Movies/Promptcut/Projects, or PROMPTCUT_LIBRARY):
 *
 *   · release — the packaged app. Its Studio is the machine's Studio (~/.promptcut), the one `promptcut open` finds.
 *   · preview — a packaged app built with `release --preview`, "Promptcut Preview", to try a build in: its own data
 *               folder, Studio home and port, so it never meets an installed Promptcut (its package says so:
 *               `promptcutFlavor`).
 *   · dev     — `pnpm --filter @promptcut/desktop start`: this repository's code, with its own Studio home. A lane of
 *               it (`start --lane sound`, PROMPTCUT_DEV_LANE) is another such app beside it, "Promptcut Dev sound", with
 *               its own name, bundle id, data folder, Studio home and port: one for each checkout being tried at once.
 *   · bench   — `node bench/run.mjs`: this repository's code, everything (data, Studio home, projects) in the throwaway
 *               folder the benchmark names in PROMPTCUT_BENCH_DIR, so a run never touches a person's dev or installed app.
 *
 * Reads no Electron module, so `node --test` can use it.
 */
import { appEnv, readEnv } from 'promptcut/kernel/brand-compat';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const packaged = Boolean(process.versions.electron) && !process.defaultApp;

export const FLAVORS = Object.freeze({
  release: { productName: 'Promptcut', bundleId: 'pro.promptcut.desktop', studioPort: 4781, studioHome: null, library: null, sharedHome: null },
  preview: {
    productName: 'Promptcut Preview', bundleId: 'pro.promptcut.desktop.preview', studioPort: 4787,
    studioHome: join(homedir(), '.promptcut-preview'), library: null, sharedHome: join(homedir(), '.promptcut'),
  },
  dev: {
    productName: 'Promptcut Dev', bundleId: 'pro.promptcut.desktop.dev', studioPort: 4784,
    studioHome: join(homedir(), '.promptcut-dev'), library: null, sharedHome: join(homedir(), '.promptcut'),
  },
});

/** A lane's name: lowercase letters, digits and dashes, starting with a letter. */
export const LANE = /^[a-z][a-z0-9-]{0,23}$/;

/**
 * The dev app of the lane `lane` (none: Promptcut Dev itself). Its Studio port is taken from its name, three apart (a
 * Studio uses the two after its own) in 5100–5297, so the same lane comes back on the same port and keeps what its
 * page kept in that origin.
 * @param {string | undefined} lane
 */
export function devIdentity(lane) {
  if (!lane || !LANE.test(lane)) return FLAVORS.dev;
  let hash = 0;
  for (const c of lane) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return Object.freeze({
    productName: `Promptcut Dev ${lane}`, bundleId: `pro.promptcut.desktop.dev.${lane}`, studioPort: 5100 + (hash % 66) * 3,
    studioHome: join(homedir(), `.promptcut-dev-${lane}`), library: null, sharedHome: join(homedir(), '.promptcut'),
  });
}

const benchDir = appEnv.PROMPTCUT_BENCH_DIR ?? '';
const BENCH = Object.freeze({
  productName: 'Promptcut Bench', bundleId: 'pro.promptcut.desktop.bench', studioPort: 4790,
  studioHome: join(benchDir, 'home'), library: join(benchDir, 'projects'), sharedHome: null, userData: join(benchDir, 'data'),
});

/** What the app's package says it was built as (`release --preview` writes `promptcutFlavor`). */
function builtFlavor() {
  try {
    return JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).promptcutFlavor ?? null;
  } catch { return null; }
}

export function flavorName(env = process.env, isPackaged = packaged, built = isPackaged ? builtFlavor() : null) {
  if (isPackaged) return built === 'preview' ? 'preview' : 'release';
  if (readEnv('PROMPTCUT_DESKTOP_FLAVOR', env) === 'dev') return 'dev';
  if (readEnv('PROMPTCUT_DESKTOP_FLAVOR', env) === 'bench' && readEnv('PROMPTCUT_BENCH_DIR', env)) return 'bench';
  return 'release';
}

export const FLAVOR = flavorName();
export const IDENTITY = FLAVOR === 'bench' ? BENCH : FLAVOR === 'dev' ? devIdentity(appEnv.PROMPTCUT_DEV_LANE) : FLAVORS[FLAVOR];
export const PRODUCT_NAME = IDENTITY.productName;
