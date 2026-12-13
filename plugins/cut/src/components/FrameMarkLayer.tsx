/**
 * Mark a paused frame and send it to the chat. Over the viewer's picture while the film is paused, in an app that has
 * a chat (promptcut/studio `chat.attach`): a pen button. It starts Mark: a box, an arrow or a line drawn by hand over
 * the frame, in one bright color (the dark theme's --dawn), with undo and clear; "Send to chat" puts the frame with the
 * marks burned in into the message being written, as a pasted picture, with its moment after it ("at 2:14"), for the
 * person to say what to do with it. Esc, playing, or moving the playhead leaves Mark. Nothing is written in the film.
 *
 * The frame is the film drawn at the playhead by Studio's server on the film's own page, as an export draws it: every
 * track, title and look, fully seeked, at the film's own size (the covers' peek, `covers/peek`, up to its 2048 px
 * wide), not the viewer's screen pixels. The media route's frame of film.html (`media?what=frame`) is a thumbnail (a
 * quick seek, at most 960 px wide, JPEG at 70), taken only when the peek cannot be had; the viewer's picture as it is on
 * screen (the desktop app's capture) only when neither can. The marks are kept in the frame's pixels
 * (lib/frame-marks), so they land where they were drawn whatever size the viewer or the picture taken is.
 */
import * as React from 'react';
import { createPortal } from 'react-dom';
import { MoveUpRight, PencilLine, SendHorizontal, Square, Trash2, Undo2, X } from 'lucide-react';
import { appHost, chat, toast } from 'promptcut/studio';
import { useT } from 'promptcut/studio/react';
import { Tooltip } from 'promptcut/studio/ui';
import {
  contentRect, frameScale, markedFrameName, markKept, markPath, paintMarks, SCREEN_LINE_PX, SCREEN_MIN_PX, SCREEN_STEP_PX,
  timeWords, toFramePoint, type Mark, type MarkTool, type Point, type Size,
} from '../lib/frame-marks';
import { coverPeekUrl } from '@promptcut/film/page';
import { filmFrameUrl } from '../lib/export-moments';

const TOOLS: ReadonlyArray<{ tool: MarkTool; icon: typeof Square; key: string }> = [
  { tool: 'box', icon: Square, key: 'box' },
  { tool: 'arrow', icon: MoveUpRight, key: 'arrow' },
  { tool: 'pen', icon: PencilLine, key: 'pen' },
];

/* the bar's buttons: 28px, the viewer's own look (ViewerBar) */
const BUTTON_SHAPE = 'flex h-7 min-w-7 shrink-0 items-center justify-center gap-1.5 rounded-[6px] px-1.5 text-[12px] outline-none transition '
  + 'focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:pointer-events-none';
const BUTTON = `${BUTTON_SHAPE} text-[var(--text)] hover:bg-[var(--bg-hover)] disabled:text-[var(--editor-control-disabled)]`;
const PICKED = 'bg-[var(--bg-pressed)]';
const UNDO_KEYS = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform) ? '⌘Z' : 'Ctrl+Z';

/**
 * Whether the viewer `el` is in is one the person can work in now: in the page, shown, not made inert (the cover
 * design over the edit makes the viewer inert), and under no modal dialog.
 */
export function viewerActive(el: Element | null): boolean {
  if (!el?.isConnected || el.closest('[inert], [hidden]')) return false;
  if (typeof (el as HTMLElement).checkVisibility === 'function' && !(el as HTMLElement).checkVisibility({ visibilityProperty: true, opacityProperty: false } as CheckVisibilityOptions)) return false;
  const modal = document.querySelector('dialog:modal');
  return !modal || modal.contains(el);
}

/**
 * Whether a key is Mark's to take: pressed in the viewer Mark is on, or with nothing focused (the page itself); not in
 * a field, in the app's chat, or anywhere else in Studio (whose keys stay its own).
 */
function keyForMark(target: EventTarget | null, root: Element | null): boolean {
  const el = target as Element | null;
  if (!root || !el) return false;
  if (el === document.body || el === document.documentElement) return true;
  if (el.closest?.('input, textarea, select, [contenteditable="true"], [data-studio-host-panel]')) return false;
  const viewer = root.closest('[data-viewer-pane]') ?? root;
  return viewer.contains(el);
}

/** A send that no longer counts (Mark left, the playhead moved, another project): stopped without a word. */
class SendCancelled extends Error {}

/** The widest the covers' peek draws the film (film/server/covers.mjs coverPeek). */
const PEEK_MAX_W = 2048;

/**
 * The film drawn at `ms` by the server, at the stage's size (the peek), else its thumbnail; else the picture on screen
 * (`rect`); null: none of them.
 */
async function frameBitmap(projectId: string, ms: number, stage: Size, rect: () => DOMRect | null, signal: AbortSignal, live: () => boolean): Promise<ImageBitmap | null> {
  const going = () => { if (signal.aborted || !live()) throw new SendCancelled(); };
  const drawn = [coverPeekUrl(projectId, ms / 1000, Math.min(stage.w, PEEK_MAX_W)), filmFrameUrl(projectId, ms, stage.w)];
  for (const url of drawn) {
    try {
      const res = await fetch(url, { signal });
      if (res.ok) return await createImageBitmap(await res.blob());
    } catch { /* the next way */ }
    going();
  }
  /* the screen shows the frame marked only while the send still counts and the playhead has not moved: checked now,
     just before the picture is taken */
  going();
  const shown = rect();
  if (!shown || !appHost?.capture) return null;
  const shot = await appHost.capture({ x: shown.left, y: shown.top, width: shown.width, height: shown.height }).catch(() => null);
  going();
  if (!shot) return null;
  return createImageBitmap(await (await fetch(shot, { signal })).blob());
}

/** The frame with the marks burned in, a PNG of the frame's size. */
async function markedFrame(frame: ImageBitmap, marks: readonly Mark[], stage: Size, color: string): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = frame.width;
  canvas.height = frame.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no canvas');
  ctx.drawImage(frame, 0, 0);
  paintMarks(ctx, marks, color, frame.width / stage.w, (d) => new Path2D(d));
  return new Promise((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error('no picture'))), 'image/png'));
}

export function FrameMarkLayer({ projectId, stage, timeMs, playing, ready, viewer }: {
  viewer: React.RefObject<HTMLDivElement | null>;
  projectId: string;
  /** the film's size: the frame's pixels */
  stage: Size;
  /** the playhead, ms: the frame marked */
  timeMs: number;
  /** playing (or about to): no pen, and Mark ends */
  playing: boolean;
  /** the film is shown (drawn, not empty): no pen before */
  ready: boolean;
}) {
  const t = useT();
  const attach = chat.attach;
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [marking, setMarking] = React.useState(false);
  const [tool, setTool] = React.useState<MarkTool>('box');
  const [marks, setMarks] = React.useState<Mark[]>([]);
  const [draft, setDraft] = React.useState<Mark | null>(null);
  const [sending, setSending] = React.useState(false);
  /* the drag under way: where the picture was on screen as it began, and how far a point must move to be kept */
  const drag = React.useRef<{ rect: DOMRect; step: number; min: number } | null>(null);
  const draftRef = React.useRef<Mark | null>(null);
  draftRef.current = draft;
  const markedAt = React.useRef(timeMs);
  const timeNow = React.useRef(timeMs);
  timeNow.current = timeMs;

  /* each send its own number and its own way to stop: leaving Mark, the playhead moved, another project or the layer
     gone stops it (its fetches aborted), and what it made is then handed to nobody */
  const sendNo = React.useRef(0);
  const sendStop = React.useRef<AbortController | null>(null);
  const cancelSend = React.useCallback(() => {
    sendNo.current += 1;
    sendStop.current?.abort();
    sendStop.current = null;
    setSending(false);
  }, []);

  const leave = React.useCallback(() => {
    cancelSend();
    setMarking(false);
    setMarks([]);
    setDraft(null);
    drag.current = null;
  }, [cancelSend]);
  /* another project (the chat's message is that project's), or the layer gone */
  React.useEffect(() => () => leave(), [projectId, leave]);

  /* playing, another frame shown, or another canvas: the marks were of this one */
  const stageKey = `${stage.w}x${stage.h}`;
  const markedStage = React.useRef(stageKey);
  React.useEffect(() => {
    if (marking && (playing || !ready || timeMs !== markedAt.current || stageKey !== markedStage.current)) leave();
  }, [marking, playing, ready, timeMs, stageKey, leave]);
  /* the viewer no longer one to work in (made inert under the cover design, hidden, under a modal dialog): Mark ends,
     its keys with it. Checked after each render, and as the page's attributes change */
  React.useEffect(() => {
    if (marking && !viewerActive(rootRef.current)) leave();
  });
  React.useEffect(() => {
    if (!marking) return undefined;
    let frame = 0;
    const check = () => { frame = 0; if (!viewerActive(rootRef.current)) leave(); };
    const seen = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(check); });
    seen.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['inert', 'hidden', 'open', 'style', 'class'] });
    return () => { seen.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, [marking, leave]);

  const viewSize = (rect: DOMRect): Size => ({ w: rect.width, h: rect.height });
  const pointOf = (e: React.PointerEvent, rect: DOMRect): Point => toFramePoint({ x: e.clientX - rect.left, y: e.clientY - rect.top }, viewSize(rect), stage);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || sending) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const k = frameScale(viewSize(rect), stage);
    drag.current = { rect, step: SCREEN_STEP_PX * k, min: SCREEN_MIN_PX * k };
    e.currentTarget.setPointerCapture(e.pointerId);
    const at = pointOf(e, rect);
    const width = SCREEN_LINE_PX * k;
    setDraft(tool === 'pen' ? { tool, points: [at], width } : { tool, a: at, b: at, width });
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const now = drag.current;
    const mark = draftRef.current;
    if (!now || !mark) return;
    const at = pointOf(e, now.rect);
    if (mark.tool === 'pen') {
      const last = mark.points[mark.points.length - 1]!;
      if (Math.hypot(at.x - last.x, at.y - last.y) < now.step) return;
      setDraft({ ...mark, points: [...mark.points, at] });
    } else setDraft({ ...mark, b: at });
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const now = drag.current;
    const mark = draftRef.current;
    drag.current = null;
    setDraft(null);
    if (!now || !mark) return;
    const at = pointOf(e, now.rect);
    const done: Mark = mark.tool === 'pen'
      ? { ...mark, points: [...mark.points, ...(mark.points.at(-1)?.x === at.x && mark.points.at(-1)?.y === at.y ? [] : [at])] }
      : { ...mark, b: at };
    if (markKept(done, now.min)) setMarks((list) => [...list, done]);
  };

  const send = React.useCallback(async () => {
    if (!attach || sending) return;
    const no = ++sendNo.current;
    sendStop.current?.abort();
    const stop = new AbortController();
    sendStop.current = stop;
    setSending(true);
    const at = timeMs;
    /* still this send, Mark still on this frame and the viewer still one to work in */
    const live = () => sendNo.current === no && !stop.signal.aborted && timeNow.current === at && viewerActive(rootRef.current);
    const going = () => { if (!live()) throw new SendCancelled(); };
    /* where the frame is on screen now (for the app's capture, the last way) */
    const shownRect = () => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect) return null;
      const view = contentRect(viewSize(rect), stage);
      return new DOMRect(rect.left + view.x, rect.top + view.y, view.w, view.h);
    };
    let frame: ImageBitmap | null = null;
    try {
      frame = await frameBitmap(projectId, at, stage, shownRect, stop.signal, live);
      going();
      if (!frame) throw new Error(t('plugin.cut.mark.noFrame'));
      /* the marks' one color, as the viewer showed them */
      const root = rootRef.current;
      const color = (root ? getComputedStyle(root).getPropertyValue('--dawn').trim() : '') || 'currentColor';
      const picture = await markedFrame(frame, marks, stage, color);
      going();
      const bytes = await picture.arrayBuffer();
      going();
      attach({
        files: [{ name: markedFrameName(at), type: 'image/png', bytes }],
        text: `${t('plugin.cut.mark.at').replace('{time}', timeWords(at))} `,
      });
      leave();
    } catch (error) {
      if (!(error instanceof SendCancelled) && sendNo.current === no) {
        toast(t('plugin.cut.mark.failed').replace('{reason}', error instanceof Error ? error.message : String(error)), { error: true });
      }
    } finally {
      frame?.close();
      if (sendNo.current === no) { sendStop.current = null; setSending(false); }
    }
  }, [attach, sending, projectId, timeMs, stage, marks, t, leave]);

  /* Esc leaves; ⌘Z (Ctrl+Z) and Delete take the last mark back; Enter sends. Before Studio's own keys, which would
     undo an edit of the film or remove a clip; keys typed in a field or in the chat are left alone */
  const sendRef = React.useRef(send);
  sendRef.current = send;
  React.useEffect(() => {
    if (!marking) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || !viewerActive(rootRef.current) || !keyForMark(e.target, rootRef.current)) return;
      const mod = e.metaKey || e.ctrlKey;
      const take = () => { e.preventDefault(); e.stopImmediatePropagation(); };
      if (e.key === 'Escape') { take(); leave(); }
      else if ((mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') || (!mod && (e.key === 'Backspace' || e.key === 'Delete'))) {
        take();
        setMarks((list) => list.slice(0, -1));
      } else if (!mod && e.key === 'Enter') { take(); void sendRef.current(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [marking, leave]);

  if (!attach) return null;
  if (!marking) {
    if (playing || !ready) return null;
    // Keep the pen in the viewer corner, clear of a portrait title. Only
    // the drawing surface needs to live inside the zoomed picture.
    const start = (
      <div data-capture-hide="" data-theme="dark" className="pointer-events-none absolute inset-0 z-30">
        <Tooltip label={t('plugin.cut.mark.start')}>
          <button type="button" data-frame-mark-start="" aria-label={t('plugin.cut.mark.start')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { markedAt.current = timeMs; markedStage.current = stageKey; setMarking(true); }}
            className="pointer-events-auto absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-overlay)] text-[var(--text)] opacity-80 shadow-[var(--shadow-sm)] outline-none transition hover:opacity-100 focus-visible:ring-1 focus-visible:ring-[var(--accent)]">
            <PencilLine size={14} aria-hidden />
          </button>
        </Tooltip>
      </div>
    );
    return viewer.current ? createPortal(start, viewer.current) : start;
  }

  const shown = draft ? [...marks, draft] : marks;
  return (
    <div ref={rootRef} data-frame-mark="" data-theme="dark" className="absolute inset-0 z-30 select-none" style={{ cursor: 'crosshair' }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
      onContextMenu={(e) => e.preventDefault()}>
      <svg data-capture-hide="" data-frame-marks="" className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${stage.w} ${stage.h}`} preserveAspectRatio="xMidYMid meet" aria-hidden>
        {shown.map((mark, i) => (
          <path key={i} d={markPath(mark)} fill="none" strokeWidth={mark.width} strokeLinecap="round" strokeLinejoin="round" style={{ stroke: 'var(--dawn)' }} />
        ))}
      </svg>
      <div data-capture-hide="" role="toolbar" aria-label={t('plugin.cut.mark.toolbar')}
        onPointerDown={(e) => e.stopPropagation()}
        className="absolute left-1/2 top-2 flex max-w-[calc(100%-16px)] -translate-x-1/2 flex-wrap items-center justify-center gap-0.5 rounded-[8px] bg-[var(--bg-overlay)] p-0.5 shadow-[var(--shadow-md)]"
        style={{ cursor: 'default' }}>
        {TOOLS.map(({ tool: one, icon: Icon, key }) => (
          <Tooltip key={one} label={t(`plugin.cut.mark.${key}`)} side="bottom">
            <button type="button" data-frame-mark-tool={one} aria-label={t(`plugin.cut.mark.${key}`)} aria-pressed={tool === one}
              onMouseDown={(e) => e.preventDefault()} onClick={() => setTool(one)} className={`${BUTTON} ${tool === one ? PICKED : ''}`}>
              <Icon size={15} aria-hidden style={tool === one ? { color: 'var(--dawn)' } : undefined} />
            </button>
          </Tooltip>
        ))}
        <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-[var(--border-strong)]" />
        <Tooltip label={t('plugin.cut.mark.undo')} shortcut={UNDO_KEYS} side="bottom">
          <button type="button" data-frame-mark-undo="" aria-label={t('plugin.cut.mark.undo')} disabled={!marks.length || sending}
            onMouseDown={(e) => e.preventDefault()} onClick={() => setMarks((list) => list.slice(0, -1))} className={BUTTON}>
            <Undo2 size={15} aria-hidden />
          </button>
        </Tooltip>
        <Tooltip label={t('plugin.cut.mark.clear')} side="bottom">
          <button type="button" data-frame-mark-clear="" aria-label={t('plugin.cut.mark.clear')} disabled={!marks.length || sending}
            onMouseDown={(e) => e.preventDefault()} onClick={() => setMarks([])} className={BUTTON}>
            <Trash2 size={15} aria-hidden />
          </button>
        </Tooltip>
        <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-[var(--border-strong)]" />
        <button type="button" data-frame-mark-send="" disabled={sending} aria-busy={sending}
          onMouseDown={(e) => e.preventDefault()} onClick={() => void send()}
          className={`${BUTTON_SHAPE} bg-[var(--primary)] px-2 font-medium text-[var(--on-primary)] hover:bg-[var(--primary-hover)] disabled:opacity-70`}>
          <SendHorizontal size={14} aria-hidden />
          {sending ? t('plugin.cut.mark.sending') : t('plugin.cut.mark.send')}
        </button>
        <Tooltip label={t('plugin.cut.mark.leave')} shortcut="Esc" side="bottom">
          <button type="button" data-frame-mark-leave="" aria-label={t('plugin.cut.mark.leave')}
            onMouseDown={(e) => e.preventDefault()} onClick={leave} className={BUTTON}>
            <X size={15} aria-hidden />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}
