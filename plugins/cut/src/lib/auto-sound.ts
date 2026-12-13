import { filmSrcKind, type Clip, type Film } from '@promptcut/film/page';

/** Mirror the explicit project setting written by Auto Cut. The server checks
 * the saved setting and revision again before any work is allowed. */
export function soundEnabled(text: string): boolean {
  return /^<meta name="promptcut-sound" content="on:(low|medium|high)">$/m.test(text);
}

/** Only new, removed or retimed sound needs a new balance. Leave level, mute,
 * fade and picture edits alone, including the mixer's own volume changes. */
export function audioLayoutChanged(before: Film, after: Film): boolean {
  const audible = (clip: Clip) => {
    if (clip.volume === 0 || clip.disabled) return false;
    const kind = filmSrcKind(clip.src);
    return kind === 'sound' || kind === 'video';
  };
  // Cutting an already balanced talking take shouldn't level all the other
  // sentences again. Music, on the other hand, must still duck at the new times.
  let retimed = false;
  let hasBed = false;
  const previous = new Map<string, Clip>();
  for (const track of before.tracks) for (const clip of track.clips) previous.set(clip.id, clip);
  for (const track of after.tracks) {
    for (const clip of track.clips) {
      const role = clip.attrs?.['data-sound-role'] ?? track.attrs?.['data-sound-role'];
      if (!track.muted && !track.hidden && clip.volume !== 0 && !clip.disabled
        && (role === 'music' || clip.attrs?.['data-audio-gain']?.includes('auto-duck')
          || (!role && filmSrcKind(clip.src) === 'sound' && !clip.attrs?.['data-sound-mix']))) hasBed = true;
      const old = previous.get(clip.id);
      if (!old) {
        if (audible(clip)) return true;
        continue;
      }
      previous.delete(clip.id);
      const sameSource = old.src === clip.src && old.sound === clip.sound && old.stream === clip.stream;
      if (sameSource && old.time?.[0] === clip.time?.[0] && old.time?.[1] === clip.time?.[1]
        && (old.at ?? 0) === (clip.at ?? 0) && (old.speed ?? 1) === (clip.speed ?? 1)
        && old.reverse === clip.reverse) continue;
      if (!audible(clip) && !audible(old)) continue;
      if (!sameSource || !old.attrs?.['data-sound-mix']) return true;
      retimed = true;
    }
  }
  for (const old of previous.values()) {
    if (!audible(old)) continue;
    if (!old.attrs?.['data-sound-mix']) return true;
    retimed = true;
  }
  return retimed && hasBed;
}

/** The delayed balance and an export of that edit must share one request.
 * A successful answer identifies exactly which version contains the mix.
 * A lost answer can be retried with the same expected revision. */
type Balance = () => Promise<{ changed: boolean; revision?: string }>;
export function soundCheck(revision: string, post: Balance) {
  let request: Promise<string> | undefined;
  let complete = false;
  const finish = () => request ??= post().then(result => {
    if (result.changed && !result.revision) throw new Error('Missing mix revision');
    complete = true;
    return result.revision ?? revision;
  }).catch(() => {
    request = undefined;
    throw new Error('Couldn’t confirm the sound mix. Check the timeline and try exporting again.');
  });
  return { revision, finish, get pending() { return !complete; }, get running() { return request; } };
}

/** A trim still needs its new music timing if another field is edited before
 * the timer fires. Target the newest revision, never the old one. */
export function soundAfterEdit(before: Film, after: Film, revision: string, prior: ReturnType<typeof soundCheck> | null, post: Balance) {
  if (!prior?.pending && !audioLayoutChanged(before, after)) return null;
  const running = prior?.running;
  return soundCheck(revision, async () => {
    // The watcher can present a successful mix before the HTTP reply.
    if (running && await running.catch(() => null) === revision) return { changed: false };
    return post();
  });
}
