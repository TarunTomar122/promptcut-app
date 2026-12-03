/**
 * Track heights: how tall each track is drawn on the timeline, set by dragging the bottom edge of its head or picked
 * small / medium / large from its menu. Studio's own, per project (`.promptcut/settings.json` `trackHeights`), each with
 * the clips its track had then, so it stays with its track when tracks move (see lib/timeline-nav placeSaved).
 */
import { placeSaved, type ClipsOf } from './timeline-nav.ts';
import type { TimelineLaneKind } from '@promptcut/film/page';

export type SavedTrackHeight = { height: number; index: number; clips: string[] };

/** The heights a track can have, px. */
export const TRACK_MIN_H = 28;
export const TRACK_MAX_H = 160;

/**
 * Small, medium (the timeline's own) and large, for a picture track and a sound track. Medium is tall enough for a
 * frame of each clip and a waveform whose quiet words still show.
 */
export const TRACK_SIZES = {
  small: { visual: 36, audio: 30 },
  medium: { visual: 64, audio: 56 },
  large: { visual: 120, audio: 96 },
} as const;
export type TrackSize = keyof typeof TRACK_SIZES;

/** The main track's own height: taller than the others. */
export const MAIN_TRACK_H = 72;
/** A track of the library's things laid over the film only (stickers, effects, filters): low, as a text track is. */
export const OVERLAY_TRACK_H = 28;

/**
 * A track's own height (none set by the person): one of the film's videos and pictures tall (the main track the
 * tallest), one of things laid over it low, a sound track medium.
 */
export function ownTrackHeight(track: { kind: TimelineLaneKind; main?: boolean; overlay?: boolean }): number {
  return track.overlay ? OVERLAY_TRACK_H : track.main ? MAIN_TRACK_H : TRACK_SIZES.medium[track.kind];
}

/** The main track is never lower than this: its cover stands beside it, and a frame of each clip must read. */
export const MAIN_TRACK_MIN_H = 64;

export function clampTrackHeight(h: number): number {
  return Math.round(Math.max(TRACK_MIN_H, Math.min(TRACK_MAX_H, h)));
}

/** The size a height is, when it is one of them. */
export function sizeOf(height: number, kind: TimelineLaneKind): TrackSize | null {
  return (Object.keys(TRACK_SIZES) as TrackSize[]).find((s) => TRACK_SIZES[s][kind] === height) ?? null;
}

/** The heights kept, by film.html track index now. */
export function trackHeightsOf(saved: readonly SavedTrackHeight[], tracks: ClipsOf): Map<number, number> {
  return new Map([...placeSaved(saved, tracks)].map(([entry, i]) => [i, clampTrackHeight(entry.height)]));
}

/**
 * The heights to keep once tracks `indexes` are `height` tall (null: back to the timeline's own). The others are kept
 * with the clips their tracks have now; heights found on no track go.
 */
export function withTrackHeight(saved: readonly SavedTrackHeight[], tracks: ClipsOf, indexes: readonly number[], height: number | null): SavedTrackHeight[] {
  const placed = placeSaved(saved, tracks);
  const kept = saved.filter((entry) => placed.has(entry) && !indexes.includes(placed.get(entry)!))
    .map((entry) => ({ height: entry.height, index: placed.get(entry)!, clips: (tracks[placed.get(entry)!]?.clips ?? []).map((c) => c.id) }));
  if (height == null) return kept;
  return [...kept, ...indexes.map((index) => ({ height: clampTrackHeight(height), index, clips: (tracks[index]?.clips ?? []).map((c) => c.id) }))];
}

/**
 * How tall a row of the timeline's own height may grow when the timeline has room below its last row (see
 * fillTrackHeights): the main track the most, then sound and pictures. A row the person sized never grows.
 */
/* none: a row taller than its picture or waveform is only an empty band (the timeline keeps its room below) */
export const TRACK_FILL_MAX = { main: 72, visual: 64, audio: 56 } as const;

/**
 * The heights rows take to use `room` px the timeline has below its last row: each row that may grow (`max` set, above
 * its height) takes a share of it by its height, up to its `max`; what one cannot take goes to the others. Whole px,
 * never more than `room` in all. No room: the heights as they are.
 */
export function fillTrackHeights(rows: readonly { height: number; max: number | null }[], room: number): number[] {
  const out = rows.map((r) => r.height);
  let left = Math.floor(room);
  for (let pass = 0; pass < rows.length && left > 0; pass += 1) {
    const growing = rows.map((_, i) => i).filter((i) => rows[i]!.max != null && out[i]! < rows[i]!.max!);
    if (!growing.length) break;
    const weight = growing.reduce((sum, i) => sum + Math.max(1, rows[i]!.height), 0);
    let given = 0;
    for (const i of growing) {
      const share = Math.floor((left * Math.max(1, rows[i]!.height)) / weight);
      const take = Math.min(share, rows[i]!.max! - out[i]!);
      out[i] = out[i]! + take;
      given += take;
    }
    /* the px rounding left over: one each to the rows that can still take it */
    for (const i of growing) {
      if (given >= left) break;
      if (out[i]! < rows[i]!.max!) { out[i] = out[i]! + 1; given += 1; }
    }
    if (!given) break;
    left -= given;
  }
  return out;
}
