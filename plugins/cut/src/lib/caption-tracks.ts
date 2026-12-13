/**
 * The caption tracks of the open project (SPEC §1 Captions): each one's WebVTT file read once and held here, so the
 * timeline's caption row and the inspector show the same cues; written back whole by every edit, in one undo step
 * that puts the file back as the edit found it. Which cues are selected is held here too (one track at a time).
 *
 * The editor tells it how to keep an undo step (`configureCaptionTracks`) and is told when a file was written, so
 * the picture reads it again. A file the agent wrote is read again when the folder says it changed (refreshCaptionTracks).
 */
import * as React from 'react';
import { readVtt, withIds, writeVtt, type Vtt } from '@promptcut/film/page';
import type { CueEdit } from './caption-blocks';
import type { OutsideStep } from '../editor/use-film';

type Entry = { readId?: number; vtt: Vtt | null; text: string | null; error: string | null; loading: Promise<void> | null };

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let version = 0;
const tell = () => { version += 1; for (const fn of listeners) fn(); };
const keyOf = (projectId: string, src: string) => `${projectId}\0${src}`;

let record: ((label: string, step: OutsideStep) => void) | null = null;
let written: (() => void) | null = null;
/** How an edit keeps its undo step (the editor's history), and who hears a file was written (the picture). */
export function configureCaptionTracks(opts: { record: (label: string, step: OutsideStep) => void; written: () => void }): void {
  record = opts.record;
  written = opts.written;
}

const base = (projectId: string) => `/api/plugins/film/projects/${encodeURIComponent(projectId)}/caption-tracks`;

export async function loadCaptionTrack(projectId: string, src: string): Promise<void> {
  const key = keyOf(projectId, src);
  const entry: Entry = entries.get(key) ?? { vtt: null, text: null, error: null, loading: null };
  entries.set(key, entry);
  const id = entry.readId = (entry.readId ?? 0) + 1;
  const res = await fetch(`${base(projectId)}/file?src=${encodeURIComponent(src)}`, { cache: 'no-store', signal: AbortSignal.timeout(8000) }).catch(() => null);
  const body = res ? await res.json().catch(() => ({})) as { text?: string; error?: string } : {};
  if (entry.readId !== id) return;
  if (res?.ok && typeof body.text === 'string') {
    entry.text = body.text;
    entry.vtt = withIds(readVtt(body.text));
    entry.error = null;
  } else {
    // A failed refresh must not turn a readable track into an empty edit.
    entry.error = res?.status === 404 ? 'Caption file missing.' : 'Couldn’t read the captions.';
  }
  entry.loading = null;
  tell();
}

/** The caption tracks' files read again (the folder changed: the agent may have written one). */
export function refreshCaptionTracks(projectId: string): void {
  for (const key of entries.keys()) {
    const [id, src] = key.split('\0') as [string, string];
    if (id === projectId) void loadCaptionTrack(id, src);
  }
}

/**
 * The file written. `expect`: what it must hold now (an undo or redo): one changed since (by the chat, the speech
 * sync, another window) is left as it is and the step says why, never someone else's change written over.
 */
async function put(projectId: string, src: string, text: string, expect?: string | null): Promise<string | null> {
  const preview = written;
  const res = await fetch(`${base(projectId)}/file`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ src, text, ...(expect !== undefined ? { expect } : {}) }),
  }).catch(() => null);
  if (!res?.ok) {
    if (res?.status === 409) {
      await loadCaptionTrack(projectId, src);
      return 'These captions changed. Review the updated words before trying again.';
    }
    // A lost response can follow a successful atomic write. Confirm it from
    // disk before offering a retry or creating an undo step.
    const saved = !res || res.status >= 500 ? await fetch(`${base(projectId)}/file?src=${encodeURIComponent(src)}`, {
      cache: 'no-store', signal: AbortSignal.timeout(4000),
    }).then(r => r.ok ? r.json() : null).catch(() => null) : null;
    if (saved?.text !== text) return ((await res?.json().catch(() => ({})))?.error as string | undefined) ?? 'Couldn’t confirm the caption save. Try again.';
  }
  const entry = entries.get(keyOf(projectId, src));
  if (entry) {
    entry.readId = (entry.readId ?? 0) + 1;
    entry.loading = null;
    entry.text = text; entry.vtt = withIds(readVtt(text)); entry.error = null;
  }
  tell();
  preview?.();
  return null;
}

/** A new version of a caption track's cues sent (one undo step, `label` naming it): null, or why it was not written. */
export async function writeCaptionTrack(projectId: string, src: string, next: Vtt, label: string, expect?: string | null): Promise<string | null> {
  const history = record;
  const before = expect === undefined ? entries.get(keyOf(projectId, src))?.text ?? null : expect;
  const text = writeVtt(next);
  if (text === before) return null;
  const why = await put(projectId, src, text, expect);
  if (!why) {
    history?.(label, {
      undo: () => put(projectId, src, before ?? 'WEBVTT\n', text),
      redo: () => put(projectId, src, text, before),
    });
  }
  return why;
}

/** Ask Auto Cut for the words of the proposed shots while the old edit is still intact.
 * Merge them into the same checked write as the other cues. Never save a stale preview. */
export async function followCaptionEdits(projectId: string, edit: CueEdit): Promise<string | null> {
  const tracks = (edit.follow ?? []).map(({ src, clips }) => ({
    src, clips, current: entries.get(keyOf(projectId, src))?.text, file: edit.files.find(f => f.src === src),
  }));
  for (const { src, clips, current, file } of tracks) {
    if (current == null) return 'Wait for captions to load before trimming this clip.';
    const res = await fetch(`/api/plugins/autocut/projects/${encodeURIComponent(projectId)}/captions-now`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(6000),
      body: JSON.stringify({ src, clips, text: file ? writeVtt(file.next) : current }),
    }).catch(() => null);
    const body = res?.ok ? await res.json().catch(() => null) : null;
    if (!body || (body.text !== null && typeof body.text !== 'string')) return 'Couldn’t check the timed captions. Try the edit again.';
    if (body.text == null) continue;
    const next = withIds(readVtt(body.text));
    if (file) file.next = next;
    else edit.files.push({ src, next });
  }
  if (tracks.some(({ src, current }) => entries.get(keyOf(projectId, src))?.text !== current)) {
    return 'Captions changed during the edit. Review the words and try again.';
  }
  return null;
}

/**
 * Caption tracks an edit of the film's clips changed too (their cues carried with linkage), written now; the step that
 * puts them back and on again, for that edit's own undo step (use-film `edit`'s `outside`). Null when nothing changed;
 * a string: why a file was not written (those written are put back).
 */
export async function writeCaptionTracksWith(projectId: string, files: readonly { src: string; next: Vtt }[]): Promise<OutsideStep | string | null> {
  const changes = files.map(({ src, next }) => ({ src, before: entries.get(keyOf(projectId, src))?.text ?? null, after: writeVtt(next) }))
    .filter((f) => f.after !== f.before);
  if (!changes.length) return null;
  const all = async (side: 'before' | 'after') => {
    const other = side === 'before' ? 'after' : 'before';
    const applied: typeof changes = [];
    for (const f of changes) {
      const why = await put(projectId, f.src, f[side] ?? 'WEBVTT\n', f[other]);
      if (why) {
        // Never roll back the file that rejected us or a later untouched file.
        let incomplete = false;
        for (const saved of applied.reverse()) {
          const error = await put(projectId, saved.src, saved[other] ?? 'WEBVTT\n', saved[side] ?? 'WEBVTT\n');
          if (error) incomplete = true;
        }
        return incomplete ? why + ' Some captions could not be restored. Check the caption tracks.' : why;
      }
      applied.push(f);
    }
    return null;
  };
  const why = await all('after');
  if (why) return why;
  return { undo: () => all('before'), redo: () => all('after') };
}

/**
 * A caption track's cues, read once; `write` sends a new version of them (one undo step, `label` naming it). Null
 * while the file is first read.
 */
export function useCaptionTrack(projectId: string, src: string): { vtt: Vtt | null; error: string | null; reload: () => Promise<void>; write: (next: Vtt, label: string, check?: boolean) => Promise<string | null> } {
  React.useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => version, () => version);
  const key = keyOf(projectId, src);
  const entry = entries.get(key);
  React.useEffect(() => {
    if (!src) return;
    const e = entries.get(key);
    if (!e) { const fresh: Entry = { vtt: null, text: null, error: null, loading: null }; entries.set(key, fresh); fresh.loading = loadCaptionTrack(projectId, src); }
  }, [key, projectId, src]);
  const original = entry?.text;
  const write = React.useCallback((next: Vtt, label: string, check = false) =>
    writeCaptionTrack(projectId, src, next, label, check ? original : undefined), [projectId, src, original]);
  return { vtt: entry?.vtt ?? null, error: entry?.error ?? null, reload: () => loadCaptionTrack(projectId, src), write };
}

/** A number that changes whenever a caption track's file is read or written. */
export function useCaptionTracksVersion(): number {
  return React.useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => version, () => version);
}

/** The caption tracks `srcs` of a project read (each once) and held: their cues as held now, by file (null: not read yet). */
export function useCaptionTracksOf(projectId: string, srcs: readonly string[]): (src: string) => Vtt | null {
  const v = useCaptionTracksVersion();
  const key = srcs.join('\0');
  React.useEffect(() => {
    for (const src of key ? key.split('\0') : []) {
      const k = keyOf(projectId, src);
      if (entries.has(k)) continue;
      const fresh: Entry = { vtt: null, text: null, error: null, loading: null };
      entries.set(k, fresh);
      fresh.loading = loadCaptionTrack(projectId, src);
    }
  }, [projectId, key]);
  return React.useCallback((src: string) => entries.get(keyOf(projectId, src))?.vtt ?? null, [projectId, v]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** The cues of a caption track as held now (null when not read yet): what the inspector edits. */
export const captionTrackNow = (projectId: string, src: string): Vtt | null => entries.get(keyOf(projectId, src))?.vtt ?? null;

/* ── the selection: cues of one caption track ── */

export type CaptionSelection = { src: string; ids: ReadonlySet<string> } | null;
let selection: CaptionSelection = null;
const selectionListeners = new Set<() => void>();

export function setCaptionSelection(next: CaptionSelection): void {
  const empty = !next || !next.ids.size;
  if (empty && !selection) return;
  selection = empty ? null : next;
  for (const fn of selectionListeners) fn();
}
export const captionSelectionNow = (): CaptionSelection => selection;
export function useCaptionSelection(): CaptionSelection {
  return React.useSyncExternalStore((fn) => { selectionListeners.add(fn); return () => { selectionListeners.delete(fn); }; }, () => selection, () => null);
}

/* ── whether a change of look or place is the whole track's ("Apply to all captions", on as captions are one look) ── */

let applyAll = true;
const applyAllListeners = new Set<() => void>();
export function setCaptionApplyAll(on: boolean): void {
  applyAll = on;
  for (const fn of applyAllListeners) fn();
}
export const captionApplyAllNow = (): boolean => applyAll;
export function useCaptionApplyAll(): boolean {
  return React.useSyncExternalStore((fn) => { applyAllListeners.add(fn); return () => { applyAllListeners.delete(fn); }; }, () => applyAll, () => true);
}
