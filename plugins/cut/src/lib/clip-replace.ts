/**
 * Replace a clip: another file in its place. The clip keeps its id, its place, its length
 * and its look (box, class, style); the new file plays from its start for that long, at the clip's speed. A video or
 * sound file shorter than that makes the clip shorter (`shortMs` says by how much); a still or a page (an effect, a
 * title: it holds its last frame) lasts the clip's length, whatever length it came with. A picture is replaced by a picture (a video, a still, a page), a sound by a sound (a sound file, or a
 * video's own sound).
 */
import { declared, filmSrcIsPage, filmSrcIsStill, filmSrcKind, withDeclarations } from '@promptcut/film/page';
import { type Clip, type PropValue } from '@promptcut/film/page';

export type ReplaceFile = { path: string; kind: string; durationMs?: number; endless?: boolean; effect?: Pick<Clip, 'attrs' | 'style'> };

export type ReplacePlan =
  | { edits: { prop: string; value: PropValue }[]; shortMs: number }
  | { error: 'kind' | 'same' };

export type ReplaceFamily = 'picture' | 'sound';

const isSoundFile = (f: ReplaceFile) => f.kind === 'audio';
/** What can take a clip's place: a picture (a video, a still, a page) or a sound (a sound file, a video's sound). */
export const familyOfClip = (clip: Pick<Clip, 'src' | 'sound'>): ReplaceFamily => (clip.sound || /\.(mp3|m4a|qta|aac|wav|ogg|oga|opus|flac|aif|aiff|aifc|caf|weba)$/i.test(clip.src) ? 'sound' : 'picture');

/** Whether `file` can take the place of `clip`. */
export function canReplace(clip: Pick<Clip, 'src' | 'sound'>, file: ReplaceFile): boolean {
  if (file.path === clip.src) return false;
  if (familyOfClip(clip) === 'sound') return isSoundFile(file) || file.kind === 'video';
  return file.kind === 'video' || file.kind === 'image' || file.kind === 'page' || filmSrcIsPage(file.path);
}

/** The edits that put `file` in `clip`'s place, `durMs` long on the film. */
export function replaceClip(clip: Clip, durMs: number, file: ReplaceFile): ReplacePlan {
  if (file.path === clip.src) return { error: 'same' };
  if (!canReplace(clip, file)) return { error: 'kind' };
  const sound = familyOfClip(clip) === 'sound';
  const page = filmSrcIsPage(file.path);
  /* a page keeps the length the clip was given: an effect swapped for another keeps the stretch it was set to cover */
  const endless = filmSrcIsStill(file.path) || file.kind === 'image' || page;
  const edits: { prop: string; value: PropValue }[] = [{ prop: 'src', value: file.path }];
  const secs = (ms: number) => Math.round(ms) / 1000;
  let shortMs = 0;
  if (endless) {
    /* a still has no length of its own: it lasts the clip's; it has no speed, and no sound */
    edits.push({ prop: 'time', value: [0, secs(durMs)] }, { prop: 'speed', value: null }, { prop: 'volume', value: null });
  } else {
    const speed = page ? 1 : clip.speed ?? 1;
    const wanted = durMs * speed;
    const has = file.durationMs && file.durationMs > 0 ? file.durationMs : wanted;
    const plays = Math.min(wanted, has);
    shortMs = Math.max(0, Math.round((wanted - plays) / speed));
    edits.push({ prop: 'time', value: [0, secs(plays)] });
    if (page) edits.push({ prop: 'speed', value: null }, { prop: 'volume', value: null });
  }
  /* A library effect owns its inspector controls and may require screen blending. Keep the
     person's positioning, opacity, custom blend and fades. */
  if (page && file.effect) {
    const props = file.effect.attrs?.['data-props'];
    if (props !== clip.attrs?.['data-props']) edits.push({ prop: 'props', value: props ?? null });
    const key = 'mix-blend-mode';
    const was = declared(clip.style ?? '', key);
    const blend = declared(file.effect.style ?? '', key);
    if ((!was || was === 'screen') && was !== blend) {
      edits.push({ prop: 'style', value: withDeclarations(clip.style ?? '', { [key]: blend ?? null }) || null });
    }
  }
  /* a page's tweaks are of that page's elements: another file has none of them. Its fades (the entry without `at`) are
     the clip's own, and stay */
  if (clip.overrides) {
    const own = (clip.overrides as readonly { at?: unknown }[]).filter((o) => o.at === undefined);
    if (own.length !== clip.overrides.length) edits.push({ prop: 'overrides', value: own.length ? own as unknown as PropValue : null });
  }
  /* a video file is heard alone through `sound` (a song kept as an .mp4 too, though the pane calls it a sound) */
  if (sound) edits.push({ prop: 'sound', value: filmSrcKind(file.path) === 'video' ? true : null });
  if (clip.reverse && (filmSrcKind(file.path) !== 'video' || file.kind === 'audio')) {
    edits.push({ prop: 'reverse', value: null });
  }
  return { edits, shortMs };
}
