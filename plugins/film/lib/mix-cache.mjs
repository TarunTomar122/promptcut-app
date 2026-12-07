// @ts-check
// A film's finished sound (render.mjs prepareSound: the mix, brought to its loudness and encoded) kept in the project's
// .promptcut/cache/sound-mix, so an export whose sound did not change (only its picture did, or it is the same export
// again) takes it rather than mixing and measuring it once more. It is kept by everything it is made from: the sound
// clips as the mix takes them (their files, offsets, trims, volumes, gain curves, fades, speed, direction, which of a
// file's sounds), what each of those files is now (render-resume.mjs `signature`: path, size, times), the length, the
// codec, the loudness asked and the version of the code that mixes it. A few are kept, the least recently used go.
import { constants, copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { settingsOf, signature } from './render-resume.mjs';

/** Raised whenever what goes into a mix, or how it is made, changes in a way the clips do not show. */
export const MIX_ENGINE = 1;
/** Mixes kept per project at most, and their bytes at most: the least recently used go first. */
const KEEP = 8;
const MOST_BYTES = 2 * 2 ** 30;
/** A part left by a process that stopped while writing it goes after this long. */
const LEFT_MS = 864e5;

/** The project's folder of kept mixes. @param {string} root */
export const mixDir = (root) => join(root, '.promptcut', 'cache', 'sound-mix');

/**
 * The key of a mix: changes when any sound input changes, the same otherwise.
 * @param {{ clips: import('promptcut/kernel/media-tools').MixClip[], duration: number, codec: string[], loudness?: number | null }} what
 */
export function mixKey({ clips, duration, codec, loudness }) {
  const files = [...new Set(clips.map((c) => c.file))].sort();
  const text = settingsOf({ engine: MIX_ENGINE, duration, codec, loudness: loudness ?? null, clips, files: files.map((f) => [f, signature(f)]) });
  return createHash('sha256').update(text).digest('hex').slice(0, 40);
}

/** A number JSON can't hold (-Infinity, a silent mix's loudness) as text, and back. */
const toJson = (/** @type {unknown} */ v) => JSON.stringify(v, (_, x) => (typeof x === 'number' && !Number.isFinite(x) ? String(x) : x));
const fromJson = (/** @type {string} */ s) => JSON.parse(s, (_, x) => (x === 'Infinity' || x === '-Infinity' || x === 'NaN' ? Number(x) : x));

/**
 * @template M
 * @param {string} root the project
 */
export function mixCache(root) {
  const dir = mixDir(root);
  const note = (/** @type {string} */ key) => join(dir, `${key}.json`);
  return {
    /**
     * The kept mix of `key` copied to `to` (a clone where the disk makes one), and what was said with it; null when
     * none is kept (or it can't be read).
     * @param {string} key @param {string} to @returns {M | null}
     */
    take(key, to) {
      try {
        const { file, size, meta } = fromJson(readFileSync(note(key), 'utf8'));
        /* the note names its mix beside it, nothing elsewhere */
        if (typeof file !== 'string' || !/^[0-9a-f]{40}\.[a-z0-9]+$/.test(file) || !file.startsWith(key)) return null;
        const kept = join(dir, file);
        if (statSync(kept).size !== size) return null;
        copyFileSync(kept, to, constants.COPYFILE_FICLONE);
        /* used now: the last to go */
        const now = new Date();
        try { utimesSync(note(key), now, now); } catch { /* kept as it was */ }
        return meta;
      } catch {
        return null;
      }
    },
    /**
     * Keep `from` (a finished mix) as `key`'s, with `meta`; then the least recently used beyond KEEP or MOST_BYTES go.
     * Never fails: a mix not kept is made again next time.
     * @param {string} key @param {string} from @param {M} meta
     */
    keep(key, from, meta) {
      try {
        mkdirSync(dir, { recursive: true });
        const ext = from.slice(from.lastIndexOf('.'));
        const file = `${key}${ext}`;
        /* a part of this render's own: a process may draw several at once (render-worker.mjs --pool) */
        const own = `${process.pid}-${randomBytes(4).toString('hex')}.part`;
        const part = join(dir, `${file}.${own}`);
        copyFileSync(from, part, constants.COPYFILE_FICLONE);
        const size = statSync(part).size;
        renameSync(part, join(dir, file));
        const notePart = `${note(key)}.${own}`;
        writeFileSync(notePart, toJson({ file, size, meta }));
        renameSync(notePart, note(key));
        trim(dir);
      } catch { /* not kept */ }
    },
  };
}

/** The least recently used mixes beyond KEEP or MOST_BYTES removed, and parts left long ago. @param {string} dir */
function trim(dir) {
  const now = Date.now();
  /** @type {{ key: string, file: string, used: number, bytes: number }[]} */
  const kept = [];
  const names = readdirSync(dir);
  for (const name of names) {
    const path = join(dir, name);
    try {
      if (name.endsWith('.part')) { if (now - statSync(path).mtimeMs > LEFT_MS) rmSync(path, { force: true }); continue; }
      if (!name.endsWith('.json')) continue;
      const { file } = JSON.parse(readFileSync(path, 'utf8'));
      kept.push({ key: name.slice(0, -5), file, used: statSync(path).mtimeMs, bytes: statSync(join(dir, file)).size });
    } catch { /* a note without its mix (or the other way): removed below */ }
  }
  kept.sort((a, b) => b.used - a.used);
  let bytes = 0;
  const stay = new Set();
  for (const [i, k] of kept.entries()) {
    bytes += k.bytes;
    if (i < KEEP && bytes <= MOST_BYTES) { stay.add(`${k.key}.json`); stay.add(k.file); }
  }
  const noted = new Set(kept.map((k) => k.file));
  for (const name of names) {
    if (name.endsWith('.part') || stay.has(name)) continue;
    /* a mix whose note is still being written (another export, this moment) stays */
    const path = join(dir, name);
    try { if (name.endsWith('.json') || noted.has(name) || now - statSync(path).mtimeMs > 60_000) rmSync(path, { force: true }); } catch { /* gone */ }
  }
}
