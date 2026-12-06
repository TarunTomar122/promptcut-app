/**
 * The scrub lens (components/ScrubLens): a small picture beside the pointer while a clip's edge is trimmed, the
 * playhead dragged or a range pulled on the ruler — the frame under the pointer, its timecode and, for a trim, the
 * frames either side of the cut. What it shows and where it goes is worked out here, without the page.
 */
import { exactRate, frameAt, frameMs, snapToFrame } from '@promptcut/film/page';

/** The lens's picture is this wide (CSS px). */
export const LENS_W = 200;
/** Its padding, the gap between its rows, and the timecode row's height (CSS px). */
export const LENS_PAD = 4;
export const LENS_GAP = 4;
export const LENS_TIME_H = 16;
/** How far from the pointer it keeps, and from the window's edges (CSS px). */
export const LENS_OFFSET = 18;
export const LENS_MARGIN = 8;
/** How long the pointer rests on a frame before the exact frame is asked for (ms); until then a picture near it. */
export const LENS_REST_MS = 60;
/** How many exact frames the lens keeps fetched (object URLs), so going back over them draws them at once. */
export const LENS_KEEP = 36;
/** ⇧ while trimming: the edge moves one frame for this much pointer travel (CSS px). */
export const FINE_TRIM_PX_PER_FRAME = 8;

/** What the lens is showing: a time on the film (the playhead, the ruler), or a clip's edge being trimmed. */
export type LensMode = 'scrub' | 'trim-start' | 'trim-end';

/**
 * A frame's time as the lens says it: `m:ss.ff` (`h:mm:ss.ff` past an hour), `ff` the frame within its second. As
 * formatTimecode counts frames: the second a frame starts in, then which frame of that second it is.
 */
export function lensTimecode(ms: number, fps: number): string {
  const rate = exactRate(fps);
  const frame = frameAt(ms, fps);
  const secs = Math.floor(frame / rate + 1e-9);
  const frames = frame - Math.ceil(secs * rate - 1e-9);
  const pad = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const tail = `${pad(secs % 60)}.${pad(frames)}`;
  return h > 0 ? `${h}:${pad(m)}:${tail}` : `${m}:${tail}`;
}

/** One picture of the lens: a film time, and whether it is the one the edit lands on or one the trim leaves out. */
export interface LensFrame {
  /** The film time of the frame (on the frame grid). */
  ms: number;
  role: 'at' | 'kept' | 'cut';
}

/**
 * The frames a lens shows, film times on the frame grid. A scrub: the frame at `ms`. A trim: three, the cut between
 * two of them — trimming a start, the frame before the new start (left out), the clip's new first frame and the one
 * after it; trimming an end, the frame before the clip's new last frame, that last frame, and the first frame left
 * out. `ms` is the edge (a trim) or the time under the pointer (a scrub). The frame a trim lands on (`at`) is the
 * lens's big picture.
 */
export function lensFrames(mode: LensMode, ms: number, fps: number): LensFrame[] {
  const f = frameAt(ms, fps);
  const at = (frame: number) => frameMs(Math.max(0, frame), fps);
  if (mode === 'scrub') return [{ ms: at(f), role: 'at' }];
  if (mode === 'trim-start') {
    return [
      { ms: at(f - 1), role: f > 0 ? 'cut' : 'kept' },
      { ms: at(f), role: 'at' },
      { ms: at(f + 1), role: 'kept' },
    ];
  }
  /* the end is where the clip stops: its last frame is the one before it */
  return [
    { ms: at(f - 2), role: 'kept' },
    { ms: at(f - 1), role: 'at' },
    { ms: at(f), role: 'cut' },
  ];
}

/** The lens's size: the picture at LENS_W in the film's shape, the strip of three under it for a trim, the timecode. */
export function lensSize(aspect: number, strip: boolean): { w: number; h: number; pictureH: number; cellW: number; cellH: number } {
  const shape = aspect > 0 && Number.isFinite(aspect) ? Math.min(4, Math.max(0.25, aspect)) : 16 / 9;
  const pictureH = Math.round(LENS_W / shape);
  const cellW = Math.floor((LENS_W - 2 * LENS_GAP) / 3);
  const cellH = Math.round(cellW / shape);
  const h = LENS_PAD + pictureH + (strip ? LENS_GAP + cellH : 0) + LENS_GAP + LENS_TIME_H + LENS_PAD;
  return { w: LENS_W + 2 * LENS_PAD, h, pictureH, cellW, cellH };
}

/**
 * Where the lens goes for a pointer at (`x`, `y`), in the window's px: centred above it, LENS_OFFSET away; below it
 * when there is no room above; slid sideways to stay LENS_MARGIN inside the window (a lens as wide as the window
 * keeps to its left edge). Its top-left corner.
 */
export function lensPlacement(o: { x: number; y: number; w: number; h: number; viewW: number; viewH: number }): { left: number; top: number; below: boolean } {
  const maxLeft = o.viewW - LENS_MARGIN - o.w;
  const left = Math.max(LENS_MARGIN, Math.min(maxLeft, o.x - o.w / 2));
  const above = o.y - LENS_OFFSET - o.h;
  if (above >= LENS_MARGIN) return { left, top: above, below: false };
  const below = o.y + LENS_OFFSET;
  /* no room either way: the side with more of it, kept inside the window as far as it goes */
  if (below + o.h <= o.viewH - LENS_MARGIN || o.viewH - o.y >= o.y) {
    return { left, top: Math.max(LENS_MARGIN, Math.min(below, o.viewH - LENS_MARGIN - o.h)), below: true };
  }
  return { left, top: Math.max(LENS_MARGIN, above), below: false };
}

/**
 * ⇧ while trimming: the edge steps a frame at a time. `anchorX` and `anchorDeltaMs` are the pointer and the edge's
 * offset when ⇧ went down; from there every FINE_TRIM_PX_PER_FRAME of travel is one frame, the edge always on the
 * frame grid. The offset from the edge's starting place (film ms), as a drag's delta is.
 */
export function fineTrimDeltaMs(o: { edgeMs: number; anchorDeltaMs: number; anchorX: number; x: number; fps: number; pxPerFrame?: number }): number {
  const per = o.pxPerFrame && o.pxPerFrame > 0 ? o.pxPerFrame : FINE_TRIM_PX_PER_FRAME;
  const frames = Math.round((o.x - o.anchorX) / per);
  const from = frameAt(snapToFrame(o.edgeMs + o.anchorDeltaMs, o.fps), o.fps);
  return frameMs(from + frames, o.fps) - o.edgeMs;
}

/** A picture clip's source time at a film time, along its own speed and direction; not stopped at its edges (a trim
    pulls out what lies past them). Never before the source's start. */
export function clipSourceMs(block: { startMs: number; endMs: number; inMs?: number | undefined; speed?: number | undefined; reverse?: boolean | undefined }, filmMs: number): number {
  const offset = block.reverse ? block.endMs - filmMs : filmMs - block.startMs;
  return Math.max(0, (block.inMs ?? 0) + offset * (block.speed ?? 1));
}

/**
 * Where the source frame on screen at source time `ms` starts: a video shows each of its frames from its start until
 * the next one's, so the one whose interval holds `ms`, on the source's own frame grid (`fps`, its probed rate: a
 * 25 fps clip on a 30 fps timeline, or a clip at 0.75×, maps timeline frames between its frames). Counted from its
 * first frame, as the player and the frame server both count. Without a rate (a page drawn at any time, a file not
 * probed yet), `ms` as it is.
 */
export function sourceFrameMs(ms: number, fps: number | null | undefined): number {
  if (!(ms > 0)) return 0;
  if (!(fps != null && fps > 0 && Number.isFinite(fps))) return ms;
  const rate = exactRate(fps);
  /* past float error: 40 ms read as 39.999… still starts frame 1 at 25 */
  return (Math.floor((ms * rate) / 1000 + 1e-6) * 1000) / rate;
}

/**
 * The millisecond to ask the frame server for so it cuts the frame showing at source time `ms`. It seeks to the first
 * frame at or after the time it is given, and a frame's time is rarely a whole millisecond (frame 2 at 30 is 66.67
 * ms): rounded, 67 would give frame 3. So down to the millisecond, past float error.
 */
export function frameRequestMs(ms: number): number {
  /* `ms` is a frame's start (sourceFrameMs) */
  return Math.max(0, Math.floor(ms + 0.01));
}
