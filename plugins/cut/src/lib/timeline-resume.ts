/**
 * Where the person was in a project: the playhead, the timeline's zoom and its scroll, kept per project in this
 * browser (as lib/export-moments keeps picked frames), so a long project opens where the editing was rather than
 * fitted at 0.
 *
 * Conservative on purpose:
 *   · only numbers are kept (film ms and a view in ms), keyed by the project's id; never names, paths or the film;
 *   · a place is taken back only when the film is the length it was then (within a little: SAME_FILM_*). A film that
 *     changed or got shorter while closed opens as before (fitted, at 0);
 *   · a seek or a play asked for before the place is taken back (a chat link's moment, a command) wins: nothing is
 *     taken back then;
 *   · nothing is written until the place is decided (taken back or not), so a mount (StrictMode's mount, unmount,
 *     mount too) never writes the opening 0 over what was kept; writes wait for a quiet moment (KEEP_QUIET_MS), not
 *     every tick of playback.
 *
 * Kept in localStorage, which belongs to the page's origin: when Studio has to take another port (see
 * apps/desktop/src/studio.mjs) the place is not found and the project opens fitted, as it did before. Nothing breaks.
 */
import { readKeptValue } from 'promptcut/kernel/brand-compat';

/** What is kept of one project: the playhead, the view (its left edge and how much time it shows), the film's length. */
export interface KeptPlace {
  /** The playhead, film ms. */
  ms: number;
  /** The timeline's left edge, in its own time (its scroll / px per ms). */
  scrollMs: number;
  /** How much time the track area showed across (its width / px per ms). */
  laneMs: number;
  /** The film's length then, ms. */
  filmMs: number;
}

/** The view part of a place, as the timeline takes it back. */
export interface ResumeView {
  ms: number;
  scrollMs: number;
  laneMs: number;
}

const STORE_KEY = 'promptcut.timelineResume.v1';
/** The projects whose place is kept: the latest ones. */
export const PROJECTS_KEPT = 50;
/** The film counts as the same within this much (or SAME_FILM_SHARE of it): a draw rounds its length. */
export const SAME_FILM_MS = 250;
export const SAME_FILM_SHARE = 0.002;
/** A place is written once nothing moved for this long. */
export const KEEP_QUIET_MS = 1000;

type Store = Record<string, unknown>;

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** A kept place as it can be used, or null. */
export function cleanPlace(raw: unknown): KeptPlace | null {
  if (!raw || typeof raw !== 'object') return null;
  const { ms, scrollMs, laneMs, filmMs } = raw as Record<string, unknown>;
  if (!finite(ms) || !finite(scrollMs) || !finite(laneMs) || !finite(filmMs)) return null;
  if (ms < 0 || scrollMs < 0 || !(laneMs > 0) || !(filmMs > 0)) return null;
  return { ms, scrollMs, laneMs, filmMs };
}

/** The store; a broken one reads as empty (and is started again by the next write). */
function readStore(storage: Pick<Storage, 'getItem'> & Partial<Pick<Storage, 'setItem' | 'removeItem'>>): Store {
  let raw: unknown = null;
  try { raw = JSON.parse(readKeptValue(storage, STORE_KEY) ?? 'null'); } catch { /* not JSON */ }
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Store) : {};
}

const storageOf = (): Storage | null => {
  try { return globalThis.localStorage ?? null; } catch { return null; }
};

/** Where this project was left (null: nowhere kept, or storage off). */
export function readPlace(projectId: string): KeptPlace | null {
  try {
    const storage = storageOf();
    return storage ? cleanPlace(readStore(storage)[projectId]) : null;
  } catch {
    return null;
  }
}

/** Keeps this project's place, the latest PROJECTS_KEPT projects in all. */
export function writePlace(projectId: string, place: KeptPlace): void {
  try {
    const storage = storageOf();
    if (!storage) return;
    const store = readStore(storage);
    delete store[projectId];
    store[projectId] = {
      ms: Math.round(place.ms), scrollMs: Math.round(place.scrollMs), laneMs: Math.round(place.laneMs), filmMs: Math.round(place.filmMs),
    };
    const ids = Object.keys(store);
    for (const id of ids.slice(0, Math.max(0, ids.length - PROJECTS_KEPT))) delete store[id];
    storage.setItem(STORE_KEY, JSON.stringify(store));
  } catch { /* storage off or full: not kept */ }
}

/** Whether a film `nowMs` long is the one that was `keptMs` long. */
export function sameFilm(keptMs: number, nowMs: number): boolean {
  if (!(keptMs > 0) || !(nowMs > 0)) return false;
  return Math.abs(keptMs - nowMs) <= Math.max(SAME_FILM_MS, keptMs * SAME_FILM_SHARE);
}

/**
 * What opening does with a kept place:
 *   · 'wait': not decided yet (the film's length not known, or a length that may still be a guess);
 *   · null: nothing taken back: the opening fit, at 0, as before;
 *   · a view: the playhead and the timeline taken back there.
 *
 * `filmMs`: the film's length as known now; `final`: that length is the drawn one (or the only one there will be);
 * `explicit`: a seek or a play was asked for already.
 */
export function decideResume(state: {
  kept: KeptPlace | null;
  filmMs: number;
  final: boolean;
  explicit: boolean;
}): ResumeView | null | 'wait' {
  const { kept, filmMs, final, explicit } = state;
  if (explicit || !kept) return null;
  if (filmMs > 0 && sameFilm(kept.filmMs, filmMs)) {
    return { ms: Math.min(kept.ms, filmMs), scrollMs: kept.scrollMs, laneMs: kept.laneMs };
  }
  return final ? null : 'wait';
}

/**
 * The density and scroll a view is taken back at in a track area `laneW` px wide. `clampPx` gives the nearest density the
 * timeline allows (its zoom limits for the film as it is now). Null when there is no width yet.
 */
export function restoreView(view: Pick<ResumeView, 'scrollMs' | 'laneMs'>, laneW: number, clampPx: (px: number) => number): { pxPerMs: number; scroll: number } | null {
  if (!(laneW > 0) || !(view.laneMs > 0)) return null;
  const pxPerMs = clampPx(laneW / view.laneMs);
  if (!(pxPerMs > 0)) return null;
  return { pxPerMs, scroll: Math.max(0, view.scrollMs * pxPerMs) };
}

/**
 * Writes a place once things are quiet, and only once it is armed (the opening place decided). `note` is cheap: it
 * keeps the newest place and moves a timer. `flush` writes now (the page hidden or closed).
 */
export interface PlaceKeeper {
  arm(): void;
  readonly armed: boolean;
  note(place: KeptPlace | null): void;
  flush(): void;
  dispose(): void;
}

export function createPlaceKeeper(
  write: (place: KeptPlace) => void,
  timers: { set: (fn: () => void, ms: number) => unknown; clear: (id: unknown) => void } = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  },
  quietMs = KEEP_QUIET_MS,
): PlaceKeeper {
  let armed = false;
  let latest: KeptPlace | null = null;
  let written = '';
  let timer: unknown = null;
  const stop = () => { if (timer != null) { timers.clear(timer); timer = null; } };
  const flush = () => {
    stop();
    if (!armed || !latest) return;
    const key = `${Math.round(latest.ms)}:${Math.round(latest.scrollMs)}:${Math.round(latest.laneMs)}:${Math.round(latest.filmMs)}`;
    if (key === written) return;
    written = key;
    write(latest);
  };
  return {
    /* what was noted before (the opening view, a mount's) is not the person's: only what comes after is written */
    arm() { if (!armed) { armed = true; latest = null; } },
    get armed() { return armed; },
    note(place) {
      const clean = cleanPlace(place);
      if (!clean) return;
      latest = clean;
      if (!armed) return;
      stop();
      timer = timers.set(flush, quietMs);
    },
    flush,
    dispose() { stop(); },
  };
}
