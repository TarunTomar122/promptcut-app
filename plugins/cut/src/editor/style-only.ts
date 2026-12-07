import type { Film } from '@promptcut/film/page';

/**
 * Whether film `next` is `before` with only its clips' style and attributes changed (a look, the mirror, Auto Cut's
 * state): the same clips, sources, times and tracks. Such a film is changed in place in the picture, never loaded again.
 */
export function styleOnly(before: Film, next: Film): boolean {
  const bare = (film: Film) => JSON.stringify({ ...film, tracks: film.tracks.map((track) => ({ ...track, clips: track.clips.map(({ style: _style, attrs: _attrs, ...clip }) => clip) })) });
  return bare(before) === bare(next);
}
