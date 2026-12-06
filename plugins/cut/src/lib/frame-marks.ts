/**
 * Marks drawn on a paused frame (components/FrameMarkLayer): a box, an arrow, a line drawn by hand, each kept in the
 * frame's own pixels (the film's stage, as the server draws the frame), so what is drawn over the viewer's picture at
 * whatever size it shows is burned into the full-size frame at the same place.
 *
 * Pure, and free of imports, so `node --test` runs it (frame-marks.test.ts) and a page can load it as it is.
 */

export interface Size { w: number; h: number }
export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; w: number; h: number }

export type MarkTool = 'box' | 'arrow' | 'pen';

/** One mark, in frame pixels; `width` is its line's width in frame pixels (what it looked like on screen). */
export type Mark =
  | { tool: 'box'; a: Point; b: Point; width: number }
  | { tool: 'arrow'; a: Point; b: Point; width: number }
  | { tool: 'pen'; points: Point[]; width: number };

/** A line's width on screen, px: the same weight at any size the picture shows. */
export const SCREEN_LINE_PX = 3;
/** A box or an arrow shorter than this on screen (px) was a click, not a mark. */
export const SCREEN_MIN_PX = 4;
/** A hand-drawn line keeps a point once the pointer has moved this far on screen (px) from the last one. */
export const SCREEN_STEP_PX = 1.5;
/** An arrow's head: its sides' length in line widths (at most half the arrow), and their angle to the shaft. */
export const ARROW_HEAD_WIDTHS = 4.5;
export const ARROW_HEAD_DEG = 28;

/**
 * Where a frame of `frame`'s size is drawn inside a box of `view`'s size when it is fitted whole and centered (CSS
 * `object-fit: contain`, SVG `xMidYMid meet`): bars above and below, or left and right, when the shapes differ.
 */
export function contentRect(view: Size, frame: Size): Rect {
  if (!(view.w > 0 && view.h > 0 && frame.w > 0 && frame.h > 0)) return { x: 0, y: 0, w: 0, h: 0 };
  const k = Math.min(view.w / frame.w, view.h / frame.h);
  const w = frame.w * k;
  const h = frame.h * k;
  return { x: (view.w - w) / 2, y: (view.h - h) / 2, w, h };
}

/**
 * A point of the viewer's box (px from its top left, as a pointer is) in frame pixels, inside the frame: a point on
 * the bars is moved onto the frame's edge.
 */
export function toFramePoint(at: Point, view: Size, frame: Size): Point {
  const r = contentRect(view, frame);
  if (!(r.w > 0)) return { x: 0, y: 0 };
  const k = frame.w / r.w;
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));
  return { x: clamp((at.x - r.x) * k, frame.w), y: clamp((at.y - r.y) * k, frame.h) };
}

/** Frame pixels per screen pixel, for the picture shown in a box of `view`'s size. */
export function frameScale(view: Size, frame: Size): number {
  const r = contentRect(view, frame);
  return r.w > 0 ? frame.w / r.w : 1;
}

/** The box two corners make, either way round. */
export function boxOf(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

/** The two ends of an arrow's head at `b`, the arrow drawn from `a`; null when the arrow has no length. */
export function arrowHead(a: Point, b: Point, width: number): [Point, Point] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (!(length > 0)) return null;
  const side = Math.min(width * ARROW_HEAD_WIDTHS, length / 2);
  const back = Math.atan2(-dy, -dx);
  const turn = (ARROW_HEAD_DEG * Math.PI) / 180;
  const end = (angle: number): Point => ({ x: b.x + side * Math.cos(angle), y: b.y + side * Math.sin(angle) });
  return [end(back + turn), end(back - turn)];
}

/** A hand-drawn line's points, the next one kept only once it is `step` from the last (the last one always). */
export function thinPoints(points: readonly Point[], step: number): Point[] {
  const kept: Point[] = [];
  for (const p of points) {
    const last = kept[kept.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= step) kept.push(p);
  }
  const tail = points[points.length - 1];
  const last = kept[kept.length - 1];
  if (tail && last && (tail.x !== last.x || tail.y !== last.y)) kept.push(tail);
  return kept;
}

const n = (v: number) => String(Math.round(v * 100) / 100);

/**
 * A hand-drawn line as an SVG path: through the middles between its points, each point a curve's control (smooth,
 * still through its ends); one point is a dot (a line of no length, drawn with round ends).
 */
export function strokePath(points: readonly Point[]): string {
  const first = points[0];
  if (!first) return '';
  if (points.length === 1) return `M${n(first.x)} ${n(first.y)}L${n(first.x)} ${n(first.y)}`;
  if (points.length === 2) return `M${n(first.x)} ${n(first.y)}L${n(points[1]!.x)} ${n(points[1]!.y)}`;
  let d = `M${n(first.x)} ${n(first.y)}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const p = points[i]!;
    const next = points[i + 1]!;
    d += `Q${n(p.x)} ${n(p.y)} ${n((p.x + next.x) / 2)} ${n((p.y + next.y) / 2)}`;
  }
  const last = points[points.length - 1]!;
  return `${d}L${n(last.x)} ${n(last.y)}`;
}

/** A mark as an SVG path, in frame pixels: what the viewer shows and what is burned into the frame are this path. */
export function markPath(mark: Mark): string {
  if (mark.tool === 'pen') return strokePath(mark.points);
  if (mark.tool === 'box') {
    const r = boxOf(mark.a, mark.b);
    return `M${n(r.x)} ${n(r.y)}H${n(r.x + r.w)}V${n(r.y + r.h)}H${n(r.x)}Z`;
  }
  const head = arrowHead(mark.a, mark.b, mark.width);
  const shaft = `M${n(mark.a.x)} ${n(mark.a.y)}L${n(mark.b.x)} ${n(mark.b.y)}`;
  return head ? `${shaft}M${n(head[0].x)} ${n(head[0].y)}L${n(mark.b.x)} ${n(mark.b.y)}L${n(head[1].x)} ${n(head[1].y)}` : shaft;
}

/** Whether a mark is big enough to keep (`min`, frame pixels): a box or an arrow of a click is not. */
export function markKept(mark: Mark, min: number): boolean {
  if (mark.tool === 'pen') return mark.points.length > 0;
  return Math.hypot(mark.b.x - mark.a.x, mark.b.y - mark.a.y) >= min;
}

/** The marks' paths scaled by `k` (the frame drawn at another size than the stage's), widths with them. */
export function scaleMark(mark: Mark, k: number): Mark {
  const p = (q: Point): Point => ({ x: q.x * k, y: q.y * k });
  return mark.tool === 'pen'
    ? { tool: 'pen', points: mark.points.map(p), width: mark.width * k }
    : { tool: mark.tool, a: p(mark.a), b: p(mark.b), width: mark.width * k };
}

/** What draws a path on a canvas: a 2D context's few calls used here (and Path2D's maker, a page's own). */
export interface MarkPainter {
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  stroke(path: Path2D): void;
  save(): void;
  restore(): void;
}

/**
 * The marks drawn on a canvas showing the frame at `scale` × its stage size (1: full size): in `color`, round ends and
 * corners, as the viewer showed them.
 */
export function paintMarks(ctx: MarkPainter, marks: readonly Mark[], color: string, scale: number, makePath: (d: string) => Path2D): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const mark of marks) {
    const shown = scale === 1 ? mark : scaleMark(mark, scale);
    ctx.lineWidth = shown.width;
    ctx.stroke(makePath(markPath(shown)));
  }
  ctx.restore();
}

/**
 * The moment as the person reads it: `2:14`, `2:14.5` between seconds (to a tenth), `1:02:14` past an hour.
 */
export function timeWords(ms: number): string {
  const tenths = Math.max(0, Math.round(ms / 100));
  const whole = Math.floor(tenths / 10);
  const tenth = tenths % 10;
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const ss = `${String(s).padStart(2, '0')}${tenth ? `.${tenth}` : ''}`;
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** The marked frame's file name: its moment in it, nothing a file name may not have (`frame-2m14.5s.png`). */
export function markedFrameName(ms: number): string {
  const tenths = Math.max(0, Math.round(ms / 100));
  const m = Math.floor(tenths / 600);
  const s = (tenths % 600) / 10;
  return `frame-${m}m${s}s.png`;
}
