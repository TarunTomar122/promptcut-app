/**
 * The inspector's speed slider over a stretch of speeds (components/FilmInspector SpeedField): the Timing section's
 * runs over every speed a clip can have (0.1× to 100×), the Quick section's over those a creator reaches for (0.25× to
 * 4×). Both on a log scale, so halving and doubling take the same room. `stops` are where the hand snaps (and a
 * mark on the track); `labels` the few of them written under it, far enough apart to read at the pane's narrowest
 * (292 px: about 190 px of track).
 *
 * Pure.
 */
import { roundSpeed, SPEED_STOPS } from './clip-speed.ts';
import { SPEED_MAX, SPEED_MIN } from '@promptcut/film/page';

export interface SpeedScale {
  min: number;
  max: number;
  /** Snapped to, and marked on the track. */
  stops: readonly number[];
  /** Written under the track (a few of the stops). */
  labels: readonly number[];
}

/** Every speed a clip can have: a decade a label (0.1×, 1×, 10×, 100×), 2× and 5× marked between. */
export const FULL_SPEED_SCALE: SpeedScale = {
  min: SPEED_MIN,
  max: SPEED_MAX,
  stops: SPEED_STOPS,
  labels: [0.1, 1, 10, 100].filter((s) => s >= SPEED_MIN && s <= SPEED_MAX),
};

/** What a creator reaches for (the Quick section): 0.25× to 4×, halving and doubling marked. */
export const QUICK_SPEED_SCALE: SpeedScale = {
  min: 0.25,
  max: 4,
  stops: [0.25, 0.5, 1, 2, 4],
  labels: [0.5, 1, 2, 4],
};

/** Where a speed sits along the slider, 0 to 1 (a speed past either end sits at that end). */
export function scalePosition(scale: SpeedScale, speed: number): number {
  const lo = Math.log10(scale.min);
  const span = Math.log10(scale.max) - lo || 1;
  return Math.min(1, Math.max(0, (Math.log10(Math.max(1e-9, speed)) - lo) / span));
}

/** The speed at a place along the slider (0 to 1): a stop within `snap` of it, else a round one, inside the scale. */
export function scaleSpeedAt(scale: SpeedScale, pos: number, snap = 0.012): number {
  const p = Math.min(1, Math.max(0, pos));
  const stop = scale.stops.find((s) => Math.abs(scalePosition(scale, s) - p) <= snap);
  if (stop != null) return stop;
  const lo = Math.log10(scale.min);
  const hi = Math.log10(scale.max);
  return Math.min(scale.max, Math.max(scale.min, roundSpeed(10 ** (lo + p * (hi - lo)))));
}

/**
 * How a label under the track is placed so the end ones stay inside it: the first at 0 starts there, the last at 1
 * ends there, any other is centred on its place.
 */
export function labelAnchor(scale: SpeedScale, speed: number): 'start' | 'middle' | 'end' {
  const p = scalePosition(scale, speed);
  return p <= 0.02 ? 'start' : p >= 0.98 ? 'end' : 'middle';
}
