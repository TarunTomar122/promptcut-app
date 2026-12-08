/**
 * Track head controls shared by the timeline rows and their divider.
 */
import * as React from 'react';
import { Headphones, PanelLeftClose, PanelLeftOpen } from 'lucide-react';

import { useT } from 'promptcut/studio/react';
import { clampTrackHeight } from '../lib/track-heights';
import { Tooltip } from 'promptcut/studio/ui';

/** The divider reveals the panel toggle beside the pointer, without re-rendering the tracks as it moves. */
export function TrackHeadDividerToggle({ x, top = 0, bottom, collapsed, disabled, onToggle }: {
  x: number;
  bottom: number;
  /** where it starts: below the ruler, whose playhead flag and scrub stay the ruler's own */
  top?: number;
  collapsed: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const t = useT();
  const label = t(collapsed ? 'plugin.cut.timeline.expandTrackHeads' : 'plugin.cut.timeline.collapseTrackHeads');
  const follow = (e: React.PointerEvent<HTMLButtonElement>) => {
    const button = e.currentTarget;
    const y = e.clientY - button.getBoundingClientRect().top;
    button.style.setProperty('--track-toggle-y', `${Math.round(y)}px`);
  };
  return (
    <button
      type="button"
      aria-label={label}
      aria-expanded={!collapsed}
      disabled={disabled}
      data-track-head-divider=""
      className="group absolute z-[55] w-1.5 -translate-x-1/2 cursor-pointer outline-none disabled:pointer-events-none"
      style={{ left: x, top, bottom }}
      onPointerEnter={follow}
      onPointerMove={follow}
      onPointerLeave={(e) => e.currentTarget.style.removeProperty('--track-toggle-y')}
      onClick={onToggle}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none invisible absolute left-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center group-hover:visible group-focus-visible:visible"
        style={{ top: 'clamp(12px, var(--track-toggle-y, 50%), calc(100% - 34px))' }}
      >
        <span className="pointer-events-auto grid size-5 place-items-center rounded-[4px] border border-[var(--border-strong)] bg-[var(--bg-raised)] text-[var(--text)] shadow-sm group-focus-visible:outline group-focus-visible:outline-[var(--accent)]">
          {collapsed ? <PanelLeftOpen size={13} /> : <PanelLeftClose size={13} />}
        </span>
        <span className="absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap rounded-[4px] bg-[var(--bg-raised)] px-1.5 py-1 text-[12px] font-medium leading-none text-[var(--text)] shadow-sm">
          {label}
        </span>
      </span>
    </button>
  );
}

/** Solo: an S, on a filled accent chip when on (not told by color alone); ⌥-click soloes it alone. A 28 px target. */
/**
 * A track head's switch that is off: not drawn at rest and taking no room (the head is its track's name), shown while
 * its head (`group/head`, components/Timeline) is pointed at or holds the keyboard. One that is on (locked, turned off, muted, soloed) is always drawn.
 */
export const HEAD_QUIET = 'w-0 opacity-0 group-hover/head:w-7 group-hover/head:opacity-100 group-focus-within/head:w-7 group-focus-within/head:opacity-100 focus-visible:w-7 focus-visible:opacity-100';

export function SoloButton({ on, onToggle }: { on: boolean; onToggle: (only: boolean) => void }) {
  const t = useT();
  const label = on ? t('plugin.cut.editorTools.unsolo') : t('plugin.cut.editorTools.solo');
  return (
    <Tooltip label={label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={on}
        data-track-solo={on ? '1' : '0'}
        onPointerDown={(e) => {
          /* no focus on press: Space plays (as the other head buttons) */
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (e.detail > 0) e.currentTarget.blur();
          onToggle(e.altKey);
        }}
        onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') e.stopPropagation(); }}
        onKeyUp={(e) => { if (e.key === ' ') e.stopPropagation(); }}
        className={`${on ? 'w-7' : HEAD_QUIET} flex h-7 items-center justify-center overflow-hidden rounded-[5px] text-[12px] font-semibold leading-none outline-none transition-[color,background-color,opacity] focus-visible:shadow-[var(--focus-ring),0_0_0_1px_var(--accent)] ${
          on ? 'bg-[var(--accent)] font-bold text-[var(--on-accent)] hover:bg-[color-mix(in_srgb,var(--accent)_85%,var(--text))]' : 'text-[var(--editor-control)] hover:bg-[var(--bg-hover)]'
        }`}
      >
        <Headphones size={14} strokeWidth={on ? 2.4 : 2} aria-hidden />
      </button>
    </Tooltip>
  );
}

/**
 * The bottom edge of a track's head: dragged, the track gets taller or shorter (`onResize` as it goes, `done` at the
 * end); double-clicked, it goes back to its own height (null).
 */
export function TrackResizeHandle({ height, onResize }: {
  height: number;
  onResize: (height: number | null, done: boolean) => void;
}) {
  const t = useT();
  const start = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const y0 = e.clientY;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    let last = height;
    const move = (ev: PointerEvent) => {
      const next = clampTrackHeight(height + ev.clientY - y0);
      if (next !== last) { last = next; onResize(next, false); }
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      if (last !== height) onResize(last, true);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={t('plugin.cut.editorTools.resizeTrack')}
      title={t('plugin.cut.editorTools.resizeTrack')}
      data-track-resize=""
      onPointerDown={start}
      onDoubleClick={(e) => { e.stopPropagation(); onResize(null, true); }}
      className="absolute inset-x-0 -bottom-[3px] z-10 h-[6px] cursor-row-resize touch-none"
    />
  );
}
