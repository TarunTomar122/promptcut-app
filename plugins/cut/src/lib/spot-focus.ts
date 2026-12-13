/**
 * The B-roll spot shown in the inspector: a yellow band clicked on the timeline's markers row (components/TimelineMarkers)
 * is shown in the right panel, with its plan, Play this part, Make this B-roll and Dismiss, instead of a popup. One at a time; none once a clip
 * is selected, or the spot is gone.
 */
import * as React from 'react';
import type { Marker } from './markers';

export interface FocusedSpot {
  marker: Marker;
  /** Film ms where it starts. */
  ms: number;
  onMake?: (id: string, direction?: string) => void;
  onRemove: (id: string) => void;
}

/** A stretch of the film, ms. */
export interface SpotRange { startMs: number; endMs: number }

let current: FocusedSpot | null = null;
/** How the editor plays a stretch of the film (ProjectView's playRange): the spot panel's "Play this part". */
let player: ((range: SpotRange) => void) | null = null;
const playerListeners = new Set<() => void>();

/** The editor gives how it plays a stretch of the film; the function back takes it away (a React effect's cleanup). */
export function setSpotPlayer(play: ((range: SpotRange) => void) | null): () => void {
  player = play;
  for (const listener of playerListeners) listener();
  return () => {
    if (player !== play) return;
    player = null;
    for (const listener of playerListeners) listener();
  };
}

export function useSpotPlayer(): ((range: SpotRange) => void) | null {
  return React.useSyncExternalStore(
    (listener) => { playerListeners.add(listener); return () => { playerListeners.delete(listener); }; },
    () => player,
    () => player,
  );
}
const listeners = new Set<() => void>();

export function focusSpot(spot: FocusedSpot | null): void {
  if (spot === current || (!spot && !current)) return;
  current = spot;
  for (const listener of listeners) listener();
}

export function focusedSpot(): FocusedSpot | null {
  return current;
}

export function onSpotFocus(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useFocusedSpot(): FocusedSpot | null {
  return React.useSyncExternalStore(onSpotFocus, focusedSpot, focusedSpot);
}

/** A beat of a spot's plan as kept in its note: `kind: what to show [what to fetch] “sticker words”`. */
export function beatsOf(note: string | undefined): { kind: string; show: string; fetch?: string; label?: string }[] {
  if (!note) return [];
  return note.split(' → ').map((beat) => {
    const label = /“([^”]+)”\s*$/.exec(beat)?.[1];
    const rest = label ? beat.replace(/\s*“[^”]+”\s*$/, '') : beat;
    const fetch = /\[([^\]]+)\]\s*$/.exec(rest)?.[1];
    const body = fetch ? rest.replace(/\s*\[[^\]]+\]\s*$/, '') : rest;
    const at = body.indexOf(': ');
    const kind = at < 0 ? body.trim() : body.slice(0, at).trim();
    const show = at < 0 ? '' : body.slice(at + 2).trim();
    return { kind, show, ...(fetch ? { fetch } : {}), ...(label ? { label } : {}) };
  });
}

/** Where a fetch points, said short: a site's name for a URL, the words otherwise. */
export function fetchShort(fetch: string): string {
  try {
    const url = new URL(fetch);
    return url.hostname.replace(/^www\./, '') + (url.pathname.length > 1 ? url.pathname.replace(/\/$/, '') : '');
  } catch { return fetch; }
}
