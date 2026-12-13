/**
 * A file from the media pane put on the timeline without dragging it: its "+" button and Enter, and `,` / `.` from the
 * source viewer (insert / overwrite). The part of the file marked in the source viewer (I and O
 * there), else all of it, as one clip — a video carries its own sound.
 *
 * Where it goes: at the playhead on the targeted track (the track last clicked on the timeline), or without one at
 * the end of the main track (V1) for a picture, of a sound track for a sound (the first with room, else a new one
 * under the others). How, without `,` / `.`: on the main track with the magnet it goes in between at the playhead (as a
 * clip dragged there does); anywhere else it is put down, never cutting what is there — a taken spot opens a track
 * beside it.
 */
import { assetClipElement, assetClipKindOf, dropDurMsOf, insertPointOn, magnetOn, mainTrackOf, newTrackSide, planRoom, snapToFrame, soundTrackFor, TOUCH_MS, type EditMode, type EditModel, type StageSize, type Switches, type TrackDest } from '@promptcut/film/page';
import { type Op } from '@promptcut/film/page';
import type { ResourceDragItem } from 'promptcut/studio';

export type PlaceFile = Pick<ResourceDragItem, 'path' | 'kind' | 'durationMs' | 'soundRole' | 'endless' | 'reflows' | 'w' | 'h'>;

/** A part of the file, in its own ms (the source viewer's in and out). */
export type SourceRange = { inMs: number; outMs: number };

export interface PlaceSpec extends Partial<Switches> {
  file: PlaceFile;
  range?: SourceRange | null;
  /** The targeted track (film.html index), or null for the lowest picture track. */
  target: number | null;
  /** Where: the playhead (ms), or `end`, after the last clip of the track it goes on. */
  at: number | 'end';
  /** Insert or overwrite, asked for (the source viewer's keys); not given, as the timeline's switches say. */
  mode?: EditMode;
  /** The canvas: a picture of another shape gets a box in its own (asset-timeline assetFitBox). */
  stage?: StageSize | null;
}

export type PlacePlan = { ops: Op[]; track: TrackDest; startMs: number; durMs: number; /** mixed excerpts: the new sound track (film.html index once applied) */ soundTrack?: number } | { error: 'not-clip' | 'locked' };

const isSoundTrack = (role: string | undefined) => role === 'audio';

/** The clip as film.html takes it: the file, trimmed to the part marked (a still keeps its length). */
function elementOf(file: PlaceFile, range: SourceRange | null | undefined, stage: StageSize | null | undefined): { element: Record<string, unknown>; durMs: number } | null {
  const element = assetClipElement(file, stage);
  if (!element) return null;
  const still = Array.isArray(element.time);
  if (range && range.outMs > range.inMs && !(still && assetClipKindOf(file) === 'video')) {
    return { element: { ...element, time: [Math.round(range.inMs) / 1000, Math.round(range.outMs) / 1000] }, durMs: Math.round(range.outMs) - Math.round(range.inMs) };
  }
  return { element, durMs: dropDurMsOf(file) };
}

export function placeMedia(model: EditModel, spec: PlaceSpec): PlacePlan {
  const kind = assetClipKindOf(spec.file);
  const made = kind ? elementOf(spec.file, spec.range, spec.stage) : null;
  if (!kind || !made) return { error: 'not-clip' };
  const sound = kind === 'audio';
  const fits = (role: string | undefined) => (sound ? isSoundTrack(role) : !isSoundTrack(role));
  const targeted = spec.target != null ? model.find((t) => t.index === spec.target) : undefined;
  /* a targeted track of the other family (a sound aimed at a picture track) is passed over for the usual one */
  if (targeted && fits(targeted.role) && targeted.locked) return { error: 'locked' };
  const endOf = (index: number) => Math.max(0, ...(model.find((t) => t.index === index)?.clips ?? []).map((c) => c.endMs));
  let track: TrackDest;
  /* a sound track picked for having room: nothing there to push on or cut */
  let roomy = false;
  if (targeted && fits(targeted.role)) {
    track = targeted.index;
  } else if (sound) {
    const sounds = model.filter((t) => isSoundTrack(t.role) && !t.locked);
    if (spec.at === 'end' && sounds.length) {
      /* at the end of a sound track: the first with any sound, or the first */
      track = (sounds.find((t) => t.clips.length) ?? sounds[0]!).index;
    } else {
      const from = spec.at === 'end' ? 0 : snapToFrame(spec.at);
      track = soundTrackFor(model, { startMs: from, endMs: from + made.durMs }, -1);
      roomy = true;
    }
  } else {
    /* the main track: the lowest picture track (V1), film.html's last picture track */
    const pictures = model.filter((t) => !isSoundTrack(t.role));
    const lowest = pictures.at(-1);
    if (lowest?.locked) return { error: 'locked' };
    track = lowest ? lowest.index : { insert: 0 };
  }
  let startMs = spec.at === 'end' ? (typeof track === 'number' ? endOf(track) : 0) : Math.max(0, snapToFrame(spec.at));
  if (typeof track !== 'number') return { ops: [{ op: 'insert', clip: made.element as never, at: Math.round(startMs) / 1000, track }], track, startMs, durMs: made.durMs };
  const switches = { magnet: Boolean(spec.magnet), linkage: Boolean(spec.linkage) };
  /* on the main track with the magnet: in between, where the playhead is (before or after the clip under it) */
  const mode: EditMode | 'place' = spec.mode ?? (magnetOn(model, track, switches.magnet) ? 'insert' : 'place');
  if (!spec.mode && mode === 'insert') startMs = insertPointOn(model, track, startMs, startMs);
  const clips = model.find((t) => t.index === track)?.clips ?? [];
  if (mode === 'place' && clips.some((c) => c.startMs < startMs + made.durMs - TOUCH_MS && c.endMs > startMs + TOUCH_MS)) {
    /* the time is taken: a new track beside, nothing cut */
    const role = model.find((t) => t.index === track)?.role;
    const beside: TrackDest = { insert: newTrackSide(track, role) };
    return { ops: [{ op: 'insert', clip: made.element as never, at: Math.round(startMs) / 1000, track: beside }], track: beside, startMs, durMs: made.durMs };
  }
  const insert: Op = { op: 'insert', clip: made.element as never, at: Math.round(startMs) / 1000, track };
  /* at the very end nothing follows: no room to make */
  const after = clips.some((c) => c.endMs > startMs + TOUCH_MS);
  const room = after && !roomy && mode !== 'place' ? planRoom(model, [{ track, startMs, endMs: startMs + made.durMs }], { mode, ...switches }).ops : [];
  return { ops: [insert, ...room], track, startMs, durMs: made.durMs };
}

// Splitting a picture inside a caption leaves the entire old cue over the
// inserted dialogue. Offer the first clear caption boundary instead. Do not
// round that boundary back onto a frame inside the caption.
export function afterCaption(model: EditModel, playhead: number): number | undefined {
  let at = Math.round(snapToFrame(playhead));
  const cues = model.filter(t => t.captions).flatMap(t => t.clips).sort((a,b) => a.startMs - b.startMs);
  let moved = false;
  for (const c of cues) {
    if (c.startMs >= at) break;
    if (c.endMs > at) { at = c.endMs; moved = true; }
  }
  return moved ? Math.round(at) : undefined;
}

/** A paper edit is one insertion on the main picture track. Reserve the whole interval
 * once, even if two selected passages use different parts of the same recording.
 * Mixed (camera and voiceover): every passage keeps its place in the run; a sound passage goes on one new sound
 * track, under a blank stretch of the main track, and the pictures after it start where it ends. The edit after
 * the playhead moves on once, by the whole run. All voiceover: a new sound track, the picture left alone. */
export function placeExcerpts(model: EditModel, items: readonly { file: PlaceFile; range: SourceRange; picture?: {file:string; start:number; end:number; fill?:boolean; still?:boolean} }[],
  at: number | 'end', switches: Switches, stage?: StageSize | null): PlacePlan {
  const kinds = items.map(({ file }) => assetClipKindOf(file));
  if (!items.length || kinds.some((k) => k !== 'audio' && k !== 'video')) return { error: 'not-clip' };
  const narration = kinds.every((k,i) => k === 'audio' && !items[i]?.picture);
  const mixed = !narration && kinds.includes('audio');
  const index = narration ? null : mainTrackOf(model);
  if (model.find(t => t.index === index)?.locked) return { error: 'locked' };
  // A voiceover is a new lane. Never split or ripple the picture for a spoken overlay.
  // Mixed with no picture track yet: the picture track comes first (index 0), so every film.html index moves down one.
  const shift = !narration && index === null ? 1 : 0;
  const soundAt = model.length + shift;
  const track: TrackDest = narration ? { insert: model.length } : index ?? { insert: 0 };
  // An undo can shorten the film before the player has refreshed its clock.
  // Inserting at that old playhead must not create a stretch of black frames.
  let filmEnd = 0;
  for (const t of model) for (const clip of t.clips) filmEnd = Math.max(filmEnd, clip.endMs);
  const startMs = at === 'end'
    ? Math.round(model.find(t => t.index === index)?.clips.reduce((end, c) => Math.max(end, c.endMs), 0) ?? 0)
    : Math.min(Math.round(filmEnd), Math.max(0, (!narration && afterCaption(model, at)) || Math.round(snapToFrame(at))));
  if (!narration && model.some(t => t.captions && t.locked && t.clips.some(c => c.endMs > startMs)))
    return { error:'locked' };
  const pictures: Op[] = [];
  const sounds: Op[] = [];
  let cursor = startMs;
  for (const [i, { file, range, picture }] of items.entries()) {
    const { inMs, outMs } = range;
    if (!Number.isSafeInteger(inMs) || !Number.isSafeInteger(outMs) || inMs < 0 || outMs <= inMs) return { error: 'not-clip' };
    const part = elementOf(file, range, stage);
    if (!part || part.durMs !== outMs - inMs) return { error: 'not-clip' };
    if (picture) {
      if (kinds[i] !== 'audio' || !Number.isSafeInteger(picture.start) || picture.start < 0 ||
          picture.end - picture.start !== part.durMs) return { error: 'not-clip' };
      // A narrated shot occupies the main picture track. Make room once for
      // the entire run and leave all existing pictures and their sound intact.
      pictures.push({ op:'insert', at: cursor / 1000, track: pictures.length ? index ?? 0 : track,
        clip:{ src:picture.file, time:[picture.start/1000, picture.end/1000], ...(picture.still ? {} : {volume:0}),
          style:'object-fit: ' + (picture.fill ? 'cover' : 'contain') + '; background-color: black' } as never });
    }
    if (kinds[i] === 'audio') {
      sounds.push({ op: 'insert', clip: part.element as never, at: cursor / 1000, track: sounds.length ? soundAt : { insert: soundAt } });
    } else {
      pictures.push({ op: 'insert', clip: part.element as never, at: cursor / 1000, track: pictures.length ? index ?? 0 : track });
    }
    cursor += part.durMs;
  }
  // The picture track (made, if need be) before the sound track below it.
  const ops: Op[] = [...pictures, ...sounds];
  if (index !== null) {
    const room = planRoom(model, [{ track: index, startMs, endMs: cursor }], { mode: 'insert', ...switches });
    if (room.shortMs) return { error: 'locked' };
    ops.push(...room.ops);
  }
  return { ops, track, startMs, durMs: cursor - startMs, ...(mixed ? { soundTrack: soundAt } : {}) };
}
