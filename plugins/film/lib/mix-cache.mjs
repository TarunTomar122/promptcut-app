// @ts-check
// A film's finished sound (render.mjs prepareSound: the mix, brought to its loudness and encoded) kept in the project's
// .promptcut/cache/sound-mix, so an export whose sound did not change (only its picture did, or it is the same export
// again) takes it rather than mixing and measuring it once more. It is kept by everything it is made from: the sound
// clips as the mix takes them (their files, offsets, trims, volumes, gain curves, fades, speed, direction, which of a
// file's sounds), what each of those files is now (render-resume.mjs `signature`: path, size, times), the length, the
// codec, the loudness asked and the version of the code that mixes it. A few are kept, the least recently used go.
import { closeSync, constants, copyFileSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { settingsOf, signature } from './render-resume.mjs';

/** Raised whenever what goes into a mix, or how it is made, changes in a way the clips do not show. */
export const MIX_ENGINE = 1;
/** Mixes kept per project at most, and their bytes at most: the least recently used go first. */
const KEEP = 8;
export const MOST_BYTES = 2 * 2 ** 30;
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
  /* with each file's change time too: a file put back as it was (an undo) while a mix was made is another key, so the
     mix of what was read in between is never kept as the old file's */
  const changed = (/** @type {string} */ f) => { try { return String(statSync(f, { bigint: true }).ctimeNs); } catch { return ''; } };
  const text = settingsOf({ engine: MIX_ENGINE, duration, codec, loudness: loudness ?? null, clips, files: files.map((f) => [f, signature(f), changed(f)]) });
  return createHash('sha256').update(text).digest('hex').slice(0, 40);
}

/** The sha256 of a file, read a few MB at a time. @param {string} path */
function digestOf(path) {
  const hash = createHash('sha256');
  const buf = Buffer.alloc(4 * 2 ** 20);
  const fd = openSync(path, 'r');
  try { for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) hash.update(buf.subarray(0, n)); } finally { closeSync(fd); }
  return hash.digest('hex');
}

/** @typedef {{ lufs: number, peak: number }} Level @typedef {{ targetLufs?: number, ceiling: number, loud: { before: Level, after: Level } | null }} MixMeta */
const isLevel = (/** @type {any} */ l) => !!l && typeof l.lufs === 'number' && typeof l.peak === 'number';
/** Whether a note's measurement is one render.mjs can say (loudnessLines): anything else is no kept mix. @param {any} m @returns {m is MixMeta} */
const isMeta = (m) => !!m && typeof m.ceiling === 'number' && (m.targetLufs === undefined || typeof m.targetLufs === 'number')
  && (m.loud === null || (!!m.loud && isLevel(m.loud.before) && isLevel(m.loud.after)));

/** A number JSON can't hold (-Infinity, a silent mix's loudness) as text, and back. */
const toJson = (/** @type {unknown} */ v) => JSON.stringify(v, (_, x) => (typeof x === 'number' && !Number.isFinite(x) ? String(x) : x));
const fromJson = (/** @type {string} */ s) => JSON.parse(s, (_, x) => (x === 'Infinity' || x === '-Infinity' || x === 'NaN' ? Number(x) : x));

/** @param {string} root the project */
export function mixCache(root) {
  const dir = mixDir(root);
  const note = (/** @type {string} */ key) => join(dir, `${key}.json`);
  /** A kept mix that can't be used, gone with its note. @param {string} key @param {string} [file] */
  const drop = (key, file) => { rmSync(note(key), { force: true }); if (file) rmSync(join(dir, file), { force: true }); };
  return {
    /**
     * The kept mix of `key` copied to `to` (a clone where the disk makes one), and what was said with it; null when
     * none is kept (or it can't be read, or is not what was kept: then it goes).
     * @param {string} key @param {string} to @returns {MixMeta | null}
     */
    take(key, to) {
      try {
        const { file, size, digest, meta } = fromJson(readFileSync(note(key), 'utf8'));
        /* the note names its mix beside it, nothing elsewhere */
        if (typeof file !== 'string' || !/^[0-9a-f]{40}\.[a-z0-9]+$/.test(file) || !file.startsWith(key)) return null;
        const kept = join(dir, file);
        if (!isMeta(meta) || statSync(kept).size !== size) { drop(key, file); return null; }
        copyFileSync(kept, to, constants.COPYFILE_FICLONE);
        /* the copy used is the mix kept, byte for byte: a damaged one (a header, samples) would be taken every time */
        if (digestOf(to) !== digest) { drop(key, file); rmSync(to, { force: true }); return null; }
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
     * Not kept when its sources changed while it was mixed (`inputs`, mixKey's, give another key now: the mix may be
     * of the new files, under the old ones' key), nor when it alone is over MOST_BYTES. Never fails: a mix not kept is
     * made again next time.
     * @param {string} key @param {string} from @param {MixMeta} meta @param {Parameters<typeof mixKey>[0]} inputs
     */
    keep(key, from, meta, inputs) {
      try {
        if (mixKey(inputs) !== key || statSync(from).size > MOST_BYTES) return;
        mkdirSync(dir, { recursive: true });
        const ext = from.slice(from.lastIndexOf('.'));
        const file = `${key}${ext}`;
        /* a part of this render's own: a process may draw several at once (render-worker.mjs --pool) */
        const own = `${process.pid}-${randomBytes(4).toString('hex')}.part`;
        const part = join(dir, `${file}.${own}`);
        copyFileSync(from, part, constants.COPYFILE_FICLONE);
        const size = statSync(part).size;
        const digest = digestOf(part);
        renameSync(part, join(dir, file));
        const notePart = `${note(key)}.${own}`;
        writeFileSync(notePart, toJson({ file, size, digest, meta }));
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
  /* only what stays counts: one too large to keep does not push the others out */
  let bytes = 0, staying = 0;
  const stay = new Set();
  for (const k of kept) {
    if (staying >= KEEP || bytes + k.bytes > MOST_BYTES) continue;
    bytes += k.bytes; staying++;
    stay.add(`${k.key}.json`); stay.add(k.file);
  }
  const noted = new Set(kept.map((k) => k.file));
  for (const name of names) {
    if (name.endsWith('.part') || stay.has(name)) continue;
    /* a mix whose note is still being written (another export, this moment) stays */
    const path = join(dir, name);
    try { if (name.endsWith('.json') || noted.has(name) || now - statSync(path).mtimeMs > 60_000) rmSync(path, { force: true }); } catch { /* gone */ }
  }
}
