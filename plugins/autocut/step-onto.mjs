// Undoing (or making again) one step of the film on a film changed since: clip by clip, what the step touched.

/**
 * A step from `from` to `to` put on `now` (a film changed since): each clip it changed, added or took away, by id,
 * where `now` still has it as `from` had it, and each track it changed the same way. Null when a later change touched
 * the same clip or track (or the tracks were added or taken away): then nothing is done.
 */
export function stepOnto(from, to, now) {
  if (!from || !to || !now || from.tracks.length !== to.tracks.length || now.tracks.length !== from.tracks.length) return null;
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const value = structuredClone(now);
  const bare = ({ clips: _, ...track }) => track;
  for (let i = 0; i < from.tracks.length; i++) {
    if (same(bare(from.tracks[i]), bare(to.tracks[i]))) continue;
    if (!same(bare(value.tracks[i]), bare(from.tracks[i]))) return null;
    value.tracks[i] = { ...bare(to.tracks[i]), clips: value.tracks[i].clips };
  }
  const index = (v) => new Map(v.tracks.flatMap((track, ti) => track.clips.map((clip) => [clip.id, { ti, clip }])));
  const a = index(from), b = index(to);
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const was = a.get(id), will = b.get(id);
    if (same(was?.clip, will?.clip) && was?.ti === will?.ti) continue;
    const here = index(value).get(id);
    if (was ? !here || !same(here.clip, was.clip) : here) return null;
    if (here) value.tracks[here.ti].clips = value.tracks[here.ti].clips.filter((clip) => clip.id !== id);
    if (will) {
      /* where it stood in the step's film, among the clips around it */
      const track = value.tracks[will.ti];
      const at = Math.min(to.tracks[will.ti].clips.findIndex((clip) => clip.id === id), track.clips.length);
      track.clips = [...track.clips.slice(0, at), structuredClone(will.clip), ...track.clips.slice(at)];
    }
  }
  return value;
}
