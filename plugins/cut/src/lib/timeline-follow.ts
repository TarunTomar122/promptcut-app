/**
 * Whether a seek has to look at the timeline's real scroll to keep the playhead in view.
 *
 * `left` and `width` are the copies the timeline already holds (taken in on scroll and on resize), so the common case
 * (the playhead still in view) costs no layout read. Only `true` makes the caller read the element itself; a width
 * not known yet (0) always reads.
 */
export function needsSeekPage(x: number, left: number, width: number): boolean {
  if (!(width > 0) || !Number.isFinite(left) || !Number.isFinite(x)) return true;
  return x > left + width || x < left;
}
