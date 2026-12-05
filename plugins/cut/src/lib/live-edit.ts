/**
 * The edit as Auto makes it, for the timeline to draw (components/LiveEditLayer): what Auto Cut tells while it cuts
 * (its `progress` events, lib/auto-run reads the same): the clip it is cutting (its file and in point), how far it
 * has heard, the words it heard, the cuts it chose and the ones it kept after listening to them again, and when it
 * writes the captions, puts on the look and balances the sound. A page opened mid-run starts from the modules route's
 * `running` (each step as last told).
 *
 * Times are seconds of the clip from its in point (the server's), mapped onto the film by the layer.
 */
import React from 'react';
import { pluginApi } from 'promptcut/studio';

const PLUGIN = 'autocut';
const RUNS = new Set(['apply', 'modules']);

export type LiveWord = readonly [start: number, end: number, text: string];
export type LiveCut = readonly [start: number, end: number, reason: string, words: string];

export interface LiveEdit {
  requestId: string;
  /** The clip's file (its `src` in film.html) and in point, seconds. */
  src: string;
  from: number;
  /** The take's length, seconds. */
  length: number;
  /** How far it has heard (seconds), when it was told, and the time between the last two tellings (ms): the
      cursor glides on at that pace. Null: heard before (a take cut again). */
  heard: number | null;
  heardAt: number;
  pace: number;
  /** How much more it heard at the last telling (seconds): the cursor glides on by about as much. */
  stride: number;
  words: LiveWord[];
  /** The cuts chosen (null: not yet), and those left after each was listened to again (null: not checked yet). */
  cuts: LiveCut[] | null;
  checked: LiveCut[] | null;
  /** When each later step began (ms; null: not begun, or not taken). */
  captionsAt: number | null;
  look: string | null;
  lookAt: number | null;
  soundAt: number | null;
  /** When the film was written (ms; null: not yet): the timeline takes the real edit from then. */
  writtenAt: number | null;
  /** When the run was first seen (ms). */
  startedAt: number;
  /** The run ended: how (done, stopped, failed) and when. */
  ended: { status: string; at: number } | null;
}

type Told = {
  type?: string; operation?: string; requestId?: string; step?: string; status?: string;
  src?: string; from?: number; length?: number; heard?: number; fraction?: number;
  words?: LiveWord[]; fromWord?: number; cuts?: LiveCut[]; look?: string;
};

const BEGUN = new Set(['running', 'done', 'started', 'progress']);

/** One event onto the edit as known (null: nothing to draw yet). */
function told(was: LiveEdit | null, e: Told, now: number): LiveEdit | null {
  if (!e.requestId) return was;
  let live = was && was.requestId === e.requestId ? was : null;
  if (!live) {
    if (e.step !== 'transcribe' || typeof e.src !== 'string') return was && !was.ended ? was : null;
    live = { requestId: e.requestId, src: e.src, from: Number(e.from) || 0, length: Number(e.length) || 0, heard: null, heardAt: now, pace: 1200, stride: 0,
      words: [], cuts: null, checked: null, captionsAt: null, look: null, lookAt: null, soundAt: null, writtenAt: null, startedAt: now, ended: null };
  }
  const next: LiveEdit = { ...live };
  if (e.step === 'transcribe') {
    if (typeof e.length === 'number' && e.length > 0) next.length = e.length;
    const heard = typeof e.heard === 'number' ? e.heard : e.status === 'running' && typeof e.fraction === 'number' && next.length ? e.fraction * next.length : null;
    if (heard != null && heard >= (next.heard ?? 0)) {
      /* the time between tellings, for the cursor's glide to the next (kept between a second and twenty) */
      if (next.heard != null) { next.pace = Math.max(1000, Math.min(20_000, now - next.heardAt)); next.stride = heard - next.heard; }
      next.heard = heard;
      next.heardAt = now;
    }
    if (Array.isArray(e.words) && e.words.length) {
      const at = typeof e.fromWord === 'number' ? e.fromWord : next.words.length;
      if (at <= next.words.length) next.words = [...next.words.slice(0, at), ...e.words];
    }
  } else if ((e.step === 'plan' || e.step === 'verify') && Array.isArray(e.cuts)) {
    if (e.step === 'plan' || !next.cuts) next.cuts = e.cuts;
    if (e.step === 'verify') next.checked = e.cuts;
    if (next.heard != null) next.heard = next.length;
  } else if (e.step === 'captions' && BEGUN.has(String(e.status))) next.captionsAt ??= now;
  else if (e.step === 'look' && BEGUN.has(String(e.status))) { next.lookAt ??= now; if (e.look) next.look = e.look; }
  else if (e.step === 'sound' && BEGUN.has(String(e.status))) next.soundAt ??= now;
  else if (e.step === 'write' && e.status === 'done') next.writtenAt ??= now;
  return next;
}

/** The edit Auto is making in `projectId` now (and, for a moment after, the one it just made), or null. */
export function useLiveEdit(projectId: string | null): { live: LiveEdit | null; clear: () => void } {
  const [live, setLive] = React.useState<LiveEdit | null>(null);
  React.useEffect(() => {
    if (!projectId) return undefined;
    let alive = true;
    const api = pluginApi(PLUGIN, { project: projectId });
    void api.get<{ running?: { requestId?: string; operation?: string; steps?: Record<string, Told> } | null }>(`projects/${encodeURIComponent(projectId)}/modules`)
      .then((got) => {
        const r = got?.running;
        if (!alive || !r?.requestId || !r.operation || !RUNS.has(r.operation)) return;
        const now = Date.now();
        let seed: LiveEdit | null = null;
        for (const step of ['transcribe', 'plan', 'verify', 'captions', 'look', 'sound', 'write']) {
          const e = r.steps?.[step];
          if (e) seed = told(seed, { ...e, step, requestId: r.requestId, fromWord: undefined }, now);
        }
        if (seed) setLive((was) => was ?? seed);
      }, () => {});
    const stop = api.events(projectId, (data) => {
      const e = data as Told;
      if (!e || typeof e !== 'object' || !e.operation || !RUNS.has(e.operation)) return;
      const now = Date.now();
      if (e.type === 'run') {
        setLive((was): LiveEdit | null => (was && was.requestId === e.requestId ? { ...was, ended: { status: String(e.status ?? ''), at: now } } : was));
        return;
      }
      if (e.type === 'progress') setLive((was) => told(was, e, now));
    });
    return () => { alive = false; stop(); setLive(null); };
  }, [projectId]);
  const clear = React.useCallback(() => setLive(null), []);
  return { live, clear };
}
