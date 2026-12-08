/**
 * A project's color files (`looks/*.ctf`, SPEC.md `--pc-lut`) as the inspector reads and writes them: read once and
 * kept, read again when the folder says one changed (the agent wrote it), and written as one step of the editor's
 * undo with the film's own change (lib/clip-color says what a change writes). A write names the file as it was read,
 * and is refused when it changed since, so nothing someone else wrote is written over.
 */
import * as React from 'react';
import type { OutsideStep } from '../editor/use-film';
import inRec709 from 'promptcut/color/transforms/in-rec709.ctf?raw';
import outRec709 from 'promptcut/color/transforms/out-rec709.ctf?raw';
import type { ColorFileWrite, ColorText, ColorWrite } from './clip-color.ts';
import { filmApi } from '@promptcut/film/page';
import { ApiError } from 'promptcut/studio';

/** Promptcut's own files for ordinary video, written into a project when a clip's chain first names them. */
export const STANDARD: Readonly<Record<string, string>> = { 'looks/in-rec709.ctf': inRec709, 'looks/out-rec709.ctf': outRec709 };

type Read = { text: string; rev: string } | null;
const COLOR = /\.(ctf|clf|cube)$/i;
const key = (projectId: string, path: string) => `${projectId}\0${path}`;
/** each file as read (null: not there), or being read */
const files = new Map<string, Read | Promise<Read>>();
/**
 * Each file's text as last known (read, or written here): shown while it is read again. The folder tells of a change
 * a moment after it is made (each file this page writes, too), and a file being read again is not one gone back to
 * nothing: the sliders stay where they are, and change only if the file did.
 */
const known = new Map<string, string | null>();
const heard = new Set<() => void>();
let version = 0;
const tell = () => { version++; for (const fn of heard) fn(); };
/** What this page last wrote to each file (null: took it away), so a change it sees is known as its own or someone else's. */
const written = new Map<string, string | null>();
/**
 * Whether `text` is what this page last wrote to `path` (an undo or a redo included): a change to it read from disk
 * that is not is someone else's (an agent's, another window's).
 */
export function writtenHere(projectId: string, path: string, text: string | null): boolean {
  const k = key(projectId, path);
  return (written.has(k) && written.get(k) === text) || (writing.has(k) && writing.get(k) === text);
}
/** What this page is writing to each file right now: the folder may tell of the change before the write answers. */
const writing = new Map<string, string | null>();

/**
 * Told the color files this page wrote (a change, its undo, its redo), as each lands: the picture is drawn through
 * them again at once, not when the folder tells of the change a moment later.
 */
const wrote = new Set<(projectId: string, paths: string[]) => void>();
export function onColorWritten(fn: (projectId: string, paths: string[]) => void): () => void {
  wrote.add(fn);
  return () => { wrote.delete(fn); };
}
/** the files written and not yet told of, by project (told together, once the ones written at the same moment are) */
const landed = new Map<string, Set<string>>();
function tellWritten(projectId: string, path: string): void {
  if (!landed.size) queueMicrotask(() => {
    const all = [...landed];
    landed.clear();
    for (const [id, paths] of all) for (const fn of wrote) fn(id, [...paths]);
  });
  landed.set(projectId, (landed.get(projectId) ?? new Set()).add(path));
}

/**
 * Those of `paths` (color files the folder said changed) that someone else changed: as they are on disk now, not what
 * this page last wrote there. Its own writes it has told the picture of already (onColorWritten).
 */
export async function changedElsewhere(projectId: string, paths: readonly string[]): Promise<string[]> {
  const now = await Promise.all(paths.map(async (path) => {
    try { return { path, text: (await read(projectId, path))?.text ?? null, ok: true }; } catch { return { path, text: null, ok: false }; }
  }));
  return now.filter((f) => !f.ok || !writtenHere(projectId, f.path, f.text)).map((f) => f.path);
}

function read(projectId: string, path: string): Read | Promise<Read> {
  const k = key(projectId, path);
  const had = files.get(k);
  if (had !== undefined) return had;
  const p = filmApi.readPage(projectId, path).then(
    (r): Read => r,
    (e: unknown): Read => { if (e instanceof ApiError && e.status === 404) return null; throw e; },
  ).then((r) => { if (files.get(k) === p) { files.set(k, r); known.set(k, r?.text ?? null); tell(); } return r; }, () => { if (files.get(k) === p) files.delete(k); return null; });
  files.set(k, p);
  return p;
}

/** Files of the project changed on disk (the folder's event): those of them that are color files are read again. */
export function colorFilesChanged(projectId: string, paths: readonly string[] | undefined): void {
  let any = false;
  for (const k of [...files.keys()]) {
    const [id, path] = k.split('\0') as [string, string];
    if (id === projectId && (!paths || (COLOR.test(path) && paths.includes(path)))) { files.delete(k); any = true; }
  }
  if (any) tell();
}

/** A file as read now: its text, null when it is not there, undefined while it is being read. */
function now(projectId: string, path: string): string | null | undefined {
  const r = read(projectId, path);
  return r instanceof Promise ? known.get(key(projectId, path)) : (r?.text ?? null);
}

/**
 * Changes being written, by project, in the order made: each written once the one before it is (a change of many clips
 * is a write of each one's file, and takes a while), and each made from what the ones before it leave. Meanwhile the
 * files and styles they write are what the inspector shows and builds the next change on, so a slider let go of stays
 * where it was put, and a second slider moved before the first is written keeps the first's change.
 */
type Queue = { writes: ColorWrite[]; last: Promise<string | null>; texts: Map<string, string>; styles: Map<string, string | null> };
const queued = new Map<string, Queue>();

/** What the changes in `q` leave, the later over the earlier. */
function left(q: Queue): void {
  q.texts = new Map(q.writes.flatMap((w) => w.files.flatMap((f) => (f.text != null ? [[f.path, f.text] as const] : []))));
  q.styles = new Map(q.writes.flatMap((w) => w.styles.map((s) => [s.id, s.style] as const)));
}

/** `path` as the changes being written leave it (undefined: none of them writes it). */
const queuedText = (projectId: string, path: string): string | undefined => queued.get(projectId)?.texts.get(path);

/** Clip `id`'s style as the changes being written leave it (undefined: none of them sets it; null: none left). */
export const queuedStyle = (projectId: string, id: string): string | null | undefined => queued.get(projectId)?.styles.get(id);

/** Whether a change of the project's color is being written now (or waits to be). */
export const colorWriting = (projectId: string): boolean => queued.has(projectId);
/** The same, for a component: drawn again when it starts and when it ends. */
export function useColorWriting(projectId: string): boolean {
  return React.useSyncExternalStore((fn) => { heard.add(fn); return () => { heard.delete(fn); }; }, () => queued.has(projectId));
}

/**
 * `make`'s change written by `commit` once the changes before it are: why not, or null. One that comes after a change
 * that was not written is not written either (it was made from it), and says the same. A file changed meanwhile by
 * someone else (CHANGED): the change made again from the files as they are now, once, and written.
 */
export function queueColorWrite(projectId: string, make: ColorWrite | (() => ColorWrite), commit: (write: ColorWrite) => Promise<string | null>): Promise<string | null> {
  const q: Queue = queued.get(projectId) ?? { writes: [], last: Promise.resolve(null), texts: new Map(), styles: new Map() };
  queued.set(projectId, q);
  let write = typeof make === 'function' ? make() : make;
  q.writes.push(write);
  left(q);
  tell();
  const again = async () => {
    if (typeof make !== 'function') return CHANGED;
    /* first in line now: made from the files alone, read anew (the changes after it were made from it) */
    await Promise.all(write.files.map((f) => read(projectId, f.path)));
    const at = q.writes.indexOf(write);
    q.texts = new Map();
    q.styles = new Map();
    try { write = make(); } finally { q.writes[at] = write; left(q); tell(); }
    return commit(write);
  };
  const done = q.last.then(async (before) => {
    if (before) return before;
    const failed = await commit(write);
    return failed === CHANGED ? again() : failed;
  }).catch((e: unknown) => (e instanceof Error ? e.message : String(e))).then((failed) => {
    q.writes.splice(q.writes.indexOf(write), 1);
    left(q);
    if (!q.writes.length && queued.get(projectId) === q) queued.delete(projectId);
    tell();
    return failed;
  });
  q.last = done;
  return done;
}

/** The project's color files `paths` read (each, or as kept), as a reader of them. */
export async function readColorTexts(projectId: string, paths: readonly string[]): Promise<ColorText> {
  const got = new Map(await Promise.all(paths.map(async (p) => [p, (await read(projectId, p))?.text ?? null] as const)));
  /* as the changes being written leave them */
  return (path) => queuedText(projectId, path) ?? (got.has(path) ? got.get(path)! : now(projectId, path));
}

/**
 * The project's color files, as a reader for `paths` (each read when first asked for), and whether all of them are
 * read: the component is drawn again as they come in and whenever one changes.
 */
export function useColorFiles(projectId: string, paths: readonly string[]): { text: ColorText; ready: boolean } {
  const v = React.useSyncExternalStore((fn) => { heard.add(fn); return () => { heard.delete(fn); }; }, () => version);
  return React.useMemo(() => {
    /* as the changes being written leave them */
    const text: ColorText = (path) => queuedText(projectId, path) ?? now(projectId, path);
    return { text, ready: paths.every((p) => text(p) !== undefined) };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, paths.join('\n'), v]);
}

/** Why a change was not written: a file it was made from was changed meanwhile, by an agent or another window. */
export const CHANGED = 'A color file was changed meanwhile (by an agent or another window), so nothing was written. Try again.';

/**
 * Files written whole, each when it is still as its change was made from (`base`, else as read): the step that takes
 * them back (and puts them again; `back`, taking them back now, says what could not be, and the step that would), or
 * why they were not written: CHANGED (nothing written), or another reason. When some were written and could not all be
 * taken back, `left`: the step that takes back those still changed, to be kept in the history. A file there was none
 * of is taken away by the undo. The files are written all at once, not one after another: a change of many clips is a
 * file each, and each is its own.
 */
export async function writeColorFiles(projectId: string, writes: readonly ColorFileWrite[]): Promise<(OutsideStep & { back: () => Promise<{ why: string; left: OutsideStep } | null> }) | string | { why: string; left: OutsideStep }> {
  const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
  /* each as it is now (read anew when the folder told of a change): one changed since its change was made from it is
     not written over */
  const now = await Promise.all(writes.map((w) => read(projectId, w.path)));
  if (writes.some((w, i) => w.base !== undefined && (now[i]?.text ?? null) !== w.base)) return CHANGED;
  type Done = { path: string; was: string | null; text: string };
  const done: Done[] = [];
  const set = (path: string, text: string | null, rev: string | null) => {
    const k = key(projectId, path);
    files.set(k, rev && text != null ? { text, rev } : null);
    known.set(k, rev && text != null ? text : null);
    written.set(k, text);
    tellWritten(projectId, path);
  };
  /* `write` while the folder may already tell of it */
  const during = async <T,>(path: string, text: string | null, write: Promise<T>): Promise<T> => {
    const k = key(projectId, path);
    writing.set(k, text);
    try { return await write; } finally { if (writing.get(k) === text) writing.delete(k); }
  };
  const got = await Promise.allSettled(writes.map(async (w, i) => {
    const was = now[i] ?? null;
    const text = w.text;
    if (text == null || was?.text === text) return;
    set(w.path, text, await during(w.path, text, filmApi.writePage(projectId, w.path, text, was?.rev ?? null)));
    done.push({ path: w.path, was: was?.text ?? null, text });
  }));
  /* each undo and redo puts each file as it was (or as written), file by file, as read anew (not there: only when the
     folder says so; a read that fails is a failure): one that is so already is left as it is (so one taken half-way,
     refused for some, is finished by taking it again), one that someone else changed is not written over. Those it
     could not put, and why */
  const put = async (list: readonly Done[], to: 'was' | 'text') => {
    const all = await Promise.allSettled(list.map(async (d) => {
      const [from, text] = to === 'was' ? [d.text, d.was] : [d.was, d.text];
      const there = await filmApi.readPage(projectId, d.path).catch((e: unknown) => { if (e instanceof ApiError && e.status === 404) return null; throw e; });
      if ((there?.text ?? null) === text) return set(d.path, text, there?.rev ?? null);
      if ((there?.text ?? null) !== from) throw new Error(CHANGED);
      try { set(d.path, text, await during(d.path, text, filmApi.writePage(projectId, d.path, text, there?.rev ?? null, to === 'was'))); }
      catch (e) { colorFilesChanged(projectId, [d.path]); throw e; }
    }));
    tell();
    const refused = list.filter((_, i) => all[i]!.status === 'rejected');
    const first = all.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    return { refused, why: first ? `${refused.length} of ${list.length} color files were not changed: ${why(first.reason)}` : null };
  };
  const stepOf = (list: readonly Done[]): OutsideStep => ({ undo: async () => (await put(list, 'was')).why, redo: async () => (await put(list, 'text')).why });
  const back = async () => { const b = await put(done, 'was'); return b.why ? { why: b.why, left: stepOf(b.refused) } : null; };
  const failed = got.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (!failed) { tell(); return { ...stepOf(done), back }; }
  /* not all written: those that were taken back; any that cannot be is said, and kept as a step to undo */
  const left = await back();
  colorFilesChanged(projectId, writes.map((w) => w.path));
  return left ? { why: `${why(failed.reason)} ${left.why}`, left: left.left } : why(failed.reason);
}

/** What the inspector's color controls are given by the project view: a change shown on the picture, and written. */
export interface ColorHost {
  projectId: string;
  /** The clips `ids` shown as `write` grades them, nothing written (null: as written again). */
  preview(write: import('./clip-color.ts').ColorWrite | null, ids: readonly string[]): void;
  /**
   * `write` written as one step of the undo (`label` its name in the history); why not, or null. `since`: what `mark`
   * said when the person let go: a clip shown another draft after that (dragged again before this was written) keeps
   * it on the picture.
   */
  commit(write: import('./clip-color.ts').ColorWrite, label?: string, since?: ReadonlyMap<string, number>): Promise<string | null>;
  /** How many drafts each clip was shown so far (preview), to give `commit` as `since`. */
  mark?(): ReadonlyMap<string, number>;
  /** The clips `ids` may have their color dragged soon (the Color controls opened on them): the picture gets ready. */
  warm?(ids: readonly string[]): void;
  /** The video clips on the track holding clip `of` (every track's, `of` left out), in their order: what the inspector's
      "Apply to all" copies a grade to. */
  clips?(of?: string): import('./clip-color.ts').ColorClip[];
  /** The name the timeline shows for the track holding clip `of` ("Video", "B-roll"…), or null. */
  trackName?(of: string): string | null;
}
