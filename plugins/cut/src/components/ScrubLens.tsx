/**
 * The scrub lens: while a clip's edge is trimmed, the playhead dragged or a range pulled on the ruler, a small picture
 * beside the pointer — the exact frame there, its timecode (m:ss.ff) and, for a trim, the frames either side of the
 * cut (the one left out dimmed), so the person sees where the cut lands without looking away to the viewer.
 *
 * It costs the drag nothing: one element, fixed over the page and never in its flow (no layout moves), taking no
 * pointer; it follows the pointer by its transform once a frame, outside React; React renders it only when the frame
 * it shows changes. Its pictures are what is in memory first (the timeline's thumbnails, through `source.frame` with
 * `exact` false), and the decoded frame is asked for only once the pointer rests on a frame LENS_REST_MS: a fast drag
 * asks the frame server for nothing. A picture asked for replaces the one shown only once it has loaded, so the lens
 * never blinks empty. Sizes, placement and frame choice are lib/scrub-lens's.
 */
import * as React from 'react';
import { createPortal } from 'react-dom';
import { useT } from 'promptcut/studio/react';
import { frameAt, type TimelineBlock } from '@promptcut/film/page';

import { parseStripCell, stripCellStyle } from '../lib/thumb-strips';
import {
  LENS_GAP, LENS_KEEP, LENS_PAD, LENS_REST_MS, LENS_TIME_H, lensFrames, lensPlacement, lensSize, lensTimecode, type LensFrame,
  type LensMode,
} from '../lib/scrub-lens';

/** Where the lens's pictures come from (the editor: its thumbnails in memory, the frame server). */
export interface LensFrameSource {
  /** The film's shape, width over height. */
  aspect: number;
  /**
   * A clip's picture at a film time (on the frame grid), along the clip's own source times even past its edges (a trim
   * pulls them out). `exact` false: only a picture already in memory near it, or null; true: the decoded frame's
   * address. Null where the clip has no picture.
   */
  frame: (block: TimelineBlock, filmMs: number, exact: boolean) => string | null;
}

/** What the lens shows: a scrub's time (`block`: the picture clip there), or a trim's edge (`block`: the clip trimmed). */
export interface LensShow {
  mode: LensMode;
  ms: number;
  block: TimelineBlock | null;
  /** ⇧ is stepping the edge a frame at a time. */
  fine?: boolean;
}

export interface ScrubLensHandle {
  show: (what: LensShow) => void;
  hide: () => void;
}

/** The lens, mounted once by the timeline and driven through its handle. */
export const ScrubLens = React.forwardRef<ScrubLensHandle, { source?: LensFrameSource | undefined; fps: number }>(
  function ScrubLens({ source, fps }, ref) {
    const t = useT();
    const box = React.useRef<HTMLDivElement>(null);
    const [shown, setShown] = React.useState<LensShow | null>(null);
    const shownRef = React.useRef<LensShow | null>(null);
    /* the pointer, read from window: the drags that drive the lens hold it captured */
    const pointer = React.useRef({ x: -1, y: -1 });
    const raf = React.useRef(0);
    const strip = shown != null && shown.mode !== 'scrub';
    const size = lensSize(source?.aspect ?? 16 / 9, strip);
    const sizeRef = React.useRef(size);
    sizeRef.current = size;

    const place = React.useCallback(() => {
      raf.current = 0;
      const el = box.current;
      if (!el || !shownRef.current) return;
      const { w, h } = sizeRef.current;
      const at = lensPlacement({ x: pointer.current.x, y: pointer.current.y, w, h, viewW: window.innerWidth, viewH: window.innerHeight });
      el.style.transform = `translate3d(${Math.round(at.left)}px, ${Math.round(at.top)}px, 0)`;
    }, []);
    const schedule = React.useCallback(() => {
      if (!raf.current) raf.current = requestAnimationFrame(place);
    }, [place]);

    React.useEffect(() => {
      const track = (e: PointerEvent) => {
        pointer.current.x = e.clientX;
        pointer.current.y = e.clientY;
        if (shownRef.current) schedule();
      };
      window.addEventListener('pointerdown', track, { capture: true, passive: true });
      window.addEventListener('pointermove', track, { capture: true, passive: true });
      return () => {
        window.removeEventListener('pointerdown', track, true);
        window.removeEventListener('pointermove', track, true);
        if (raf.current) cancelAnimationFrame(raf.current);
        raf.current = 0;
      };
    }, [schedule]);
    /* a trim's strip changes the height: placed again with it */
    React.useLayoutEffect(() => { if (shown) place(); }, [shown != null, strip, size.h, place]); // eslint-disable-line react-hooks/exhaustive-deps

    React.useImperativeHandle(ref, () => ({
      show(what) {
        const was = shownRef.current;
        /* the same frame of the same clip in the same way: nothing to draw again */
        if (was && was.mode === what.mode && was.block?.id === what.block?.id && Boolean(was.fine) === Boolean(what.fine)
          && was.block?.src === what.block?.src && frameAt(was.ms, fps) === frameAt(what.ms, fps)) return;
        shownRef.current = what;
        setShown(what);
      },
      hide() {
        if (!shownRef.current) return;
        shownRef.current = null;
        setShown(null);
      },
    }), [fps]);

    /* resting: the exact frames, LENS_REST_MS after the frame shown last changed */
    const frames = shown ? lensFrames(shown.mode, shown.ms, fps) : [];
    const key = shown ? `${shown.mode}|${shown.block?.id ?? ''}|${frames.map((f) => Math.round(f.ms)).join(',')}` : '';
    const [restedKey, setRestedKey] = React.useState('');
    React.useEffect(() => {
      if (!key) return undefined;
      const timer = window.setTimeout(() => setRestedKey(key), LENS_REST_MS);
      return () => window.clearTimeout(timer);
    }, [key]);
    const rested = key !== '' && restedKey === key;

    /* the exact frames of this rest, fetched under one AbortController: a new rest or the lens hidden aborts what is
       still on its way, and the frame server stops cutting it (derived.mjs frame). What came is kept, a few dozen
       pictures, as object URLs the lens draws at once when the pointer comes back to them */
    const exactOf = (f: LensFrame) => (shown?.block && source ? source.frame(shown.block, f.ms, true) : null);
    const wanted = rested ? [...new Set(frames.map(exactOf).filter((u): u is string => u != null))] : [];
    const wantedKey = wanted.join('\n');
    const fetched = React.useRef(new Map<string, string>());
    const [, setFetchedTick] = React.useState(0);
    React.useEffect(() => {
      const urls = wantedKey ? wantedKey.split('\n').filter((u) => !fetched.current.has(u)) : [];
      if (!urls.length) return undefined;
      const rest = new AbortController();
      for (const url of urls) {
        void fetch(url, { signal: rest.signal, credentials: 'same-origin' })
          .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(String(res.status)))))
          .then((blob) => {
            if (rest.signal.aborted) return;
            const kept = fetched.current;
            kept.set(url, URL.createObjectURL(blob));
            /* the oldest let go of past LENS_KEEP */
            for (const [old, objectUrl] of kept) {
              if (kept.size <= LENS_KEEP) break;
              kept.delete(old);
              URL.revokeObjectURL(objectUrl);
            }
            setFetchedTick((n) => n + 1);
          }, () => { /* aborted, or not there: the picture in memory stays */ });
      }
      return () => rest.abort();
    }, [wantedKey]);
    React.useEffect(() => () => {
      for (const objectUrl of fetched.current.values()) URL.revokeObjectURL(objectUrl);
      fetched.current.clear();
    }, []);

    /* a gap (no clip there): no picture, not the last clip's */
    const picture = (f: LensFrame): { src: string | null; exact: boolean } => {
      if (!shown?.block || !source) return { src: null, exact: false };
      const exactUrl = rested ? exactOf(f) : null;
      const exact = exactUrl ? fetched.current.get(exactUrl) : undefined;
      return exact ? { src: exact, exact: true } : { src: source.frame(shown.block, f.ms, false), exact: false };
    };
    const gap = shown != null && (!shown.block || !source);
    const main = frames.find((f) => f.role === 'at');

    return createPortal(
      <div
        ref={box}
        aria-hidden
        data-scrub-lens={shown ? shown.mode : undefined}
        data-lens-ms={main ? Math.round(main.ms) : undefined}
        data-lens-rested={rested ? '' : undefined}
        className="pointer-events-none fixed left-0 top-0 z-[2000] select-none overflow-hidden"
        style={{
          display: shown ? 'block' : 'none',
          width: size.w,
          height: size.h,
          padding: LENS_PAD,
          contain: 'layout paint size',
          willChange: 'transform',
          background: 'var(--menu-bg)',
          border: '1px solid var(--menu-border)',
          borderRadius: 'var(--menu-radius)',
          boxShadow: 'var(--menu-shadow)',
          color: 'var(--menu-text)',
        }}
      >
        {shown && main ? (
          <>
            <LensPicture {...picture(main)} empty={gap} width={size.w - 2 * LENS_PAD} height={size.pictureH} radius={4} lensKey="main" />
            {strip ? (
              <div className="flex" style={{ gap: LENS_GAP, marginTop: LENS_GAP }}>
                {frames.map((f, i) => (
                  <div key={i} data-lens-cell={f.role} className="relative shrink-0"
                    style={{ width: size.cellW, height: size.cellH, opacity: f.role === 'cut' ? 0.4 : 1 }}>
                    <LensPicture {...picture(f)} empty={gap} width={size.cellW} height={size.cellH} radius={3} lensKey={`cell-${i}`} />
                    {f.role === 'at' ? (
                      <span className="absolute inset-0 rounded-[3px]" style={{ boxShadow: 'inset 0 0 0 2px var(--accent)' }} />
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
            <div className="flex items-center justify-between tabular-nums"
              style={{ height: LENS_TIME_H, marginTop: LENS_GAP, fontSize: 11, lineHeight: `${LENS_TIME_H}px`, fontFamily: 'var(--font-mono)' }}>
              <span data-lens-time="">{lensTimecode(main.ms, fps)}</span>
              {shown.fine ? <span style={{ color: 'var(--accent)' }}>{t('plugin.cut.timeline.lens.fine')}</span> : null}
            </div>
          </>
        ) : null}
      </div>,
      document.body,
    );
  },
);

/**
 * One picture of the lens. A new address is loaded aside and replaces the one shown once it is in, so a drag past
 * frames not yet in memory shows the last picture rather than blinking empty. `empty`: no clip there, so no picture
 * at all (the viewer's own empty color), not the last one. A picture of a file's strip (lib/thumb-strips) is drawn
 * from the strip's image, already loaded by the timeline.
 */
function LensPicture({ src, exact, empty, width, height, radius, lensKey }: {
  src: string | null; exact: boolean; empty: boolean; width: number; height: number; radius: number; lensKey: string;
}) {
  const [drawn, setDrawn] = React.useState<{ src: string; exact: boolean } | null>(null);
  React.useEffect(() => {
    if (empty) { setDrawn(null); return undefined; }
    if (!src || (src === drawn?.src && exact === drawn.exact)) return undefined;
    const cell = parseStripCell(src);
    let live = true;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => { if (live) setDrawn({ src, exact }); };
    img.src = cell ? cell.src : src;
    /* already in the browser's memory: at once */
    if (img.complete && img.naturalWidth > 0) setDrawn({ src, exact });
    return () => { live = false; img.onload = null; };
  }, [src, exact, empty, drawn]);
  const cell = drawn ? parseStripCell(drawn.src) : null;
  const state = empty ? 'empty' : drawn && drawn.src === src && drawn.exact ? 'exact' : 'stale';
  return (
    <div className="overflow-hidden" data-lens-frame={lensKey} data-lens-state={state}
      style={{ width, height, borderRadius: radius, background: empty ? 'var(--bg-viewer)' : 'var(--bg-field)' }}>
      {drawn && !empty ? (
        cell ? (
          <span className="block h-full w-full" data-lens-picture={lensKey} data-lens-src={state} style={stripCellStyle(cell, width, height)} />
        ) : (
          <img src={drawn.src} alt="" draggable={false} data-lens-picture={lensKey} data-lens-src={state}
            className="block h-full w-full object-cover" />
        )
      ) : null}
    </div>
  );
}
