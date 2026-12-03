/**
 * The timeline's opening zoom: the whole film across the view, rather than the 80% (with empty room after the end) the
 * zoom's own default gives (`@promptcut/film/page` ZOOM_DEFAULT). Used when a project opens, until the person zooms, and
 * by Fit / ⌘0.
 */

/** Room kept after the film's end when it is fitted, px: the last clip's edge stays clear of the view's edge. */
export const FIT_END_ROOM_PX = 16;

/**
 * The zoom (1 = the film just fills the view) at which the whole film fills a view `width` px wide, with
 * FIT_END_ROOM_PX after its end. A view too narrow for that room: 1.
 */
export function fitZoomOf(width: number): number {
  if (!(width > FIT_END_ROOM_PX * 4)) return 1;
  return (width - FIT_END_ROOM_PX) / width;
}

/**
 * What the opening fit does once the view has a width: fit (a film to show), or nothing ever (an empty timeline keeps
 * its own view, so a first clip let go on it stays where it was put), or wait (no width yet, or the person zoomed).
 */
export function openingFit(state: { pending: boolean; width: number; spanMs: number }): 'fit' | 'skip' | 'wait' {
  if (!state.pending || !(state.width > 0)) return 'wait';
  return state.spanMs > 0 ? 'fit' : 'skip';
}
