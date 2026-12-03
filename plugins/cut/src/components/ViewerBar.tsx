/**
 * The transport bar under the picture, laid out as Premiere's and Final Cut's are: the timecode on the left (where the
 * playhead is, then the film's length), the transport in the center (previous cut, a round play / pause, next cut), and
 * the meters, the playback settings and full screen grouped on the right. Every button is at least 28px square.
 */
import type React from 'react';
import { Maximize, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { useT } from 'promptcut/studio/react';
import { formatTimecode, mediaButton, useTimecodeFps } from '@promptcut/film/page';
import { LiveText, type PlaybackClock } from './LiveTime';
import { PlaybackMenu, type PlaybackSettings } from './PlaybackMenu';
import { Tooltip } from 'promptcut/studio/ui';

/** The icon size of the bar's 28px buttons (mediaButton below 22 is 28 × 28). */
const MEDIA_ICON = 18;
/** The lucide glyphs drawn in those buttons. */
const GLYPH = 16;

/** The round play / pause: 32px, the one control the eye goes to first. */
const PLAY_BUTTON =
  'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--editor-control)] outline-none transition '
  + 'bg-[color-mix(in_srgb,var(--text)_12%,transparent)] hover:bg-[color-mix(in_srgb,var(--text)_20%,transparent)] '
  + 'active:bg-[color-mix(in_srgb,var(--text)_26%,transparent)] focus-visible:ring-1 focus-visible:ring-[var(--accent)] '
  + 'aria-disabled:bg-[color-mix(in_srgb,var(--text)_6%,transparent)] aria-disabled:text-[var(--editor-control-disabled)]';

export function ViewerBar({
  timeMs,
  clock,
  totalMs,
  playing,
  meters,
  onTimecodeContextMenu,
  onPlayPause,
  onEditPoint,
  onFullscreen,
  playback,
  extra,
  after,
}: {
  timeMs: number;
  /** The time on the clock (playing, scrubbing): only the timecode follows it, the rest of the bar stays still. */
  clock?: PlaybackClock | null;
  totalMs: number;
  playing: boolean;
  /** The audio meters' button, beside the timecode (before it: the timecode's length may drop out of sight, see below). */
  meters?: React.ReactNode;
  onTimecodeContextMenu?: React.MouseEventHandler<HTMLSpanElement>;
  onPlayPause: () => void;
  /**
   * Jump the playhead to the previous (-1) or next (1) cut — a clip boundary, the ↑ / ↓ keys' `prev-cut` / `next-cut`.
   * Without it the bar has no previous / next buttons (the source viewer).
   */
  onEditPoint?: (dir: 1 | -1) => void;
  /** Full screen; the button is disabled while the film has no length. */
  onFullscreen?: () => void;
  /** Loop and speed (see PlaybackMenu). Without it there is no settings button. */
  playback?: PlaybackSettings | null;
  /** Shown before the buttons on the right (the source viewer: the part marked; the edit: the zoom). */
  extra?: React.ReactNode;
  /** Shown last, past a divider: buttons that are not the transport's (the viewer pane's panel toggles). */
  after?: React.ReactNode;
}) {
  const t = useT();
  /* a word not in the plugin's words yet reads as its fallback, never as its key */
  const word = (key: string, fallback: string) => {
    const said = t(key);
    return said === key ? fallback : said;
  };
  /* frames are counted at the project's rate: shown anew when it changes */
  const fps = useTimecodeFps();
  const playable = totalMs > 0;
  const playLabel = playing ? t('plugin.cut.viewer.pause') : t('plugin.cut.viewer.play');
  const prevLabel = word('plugin.cut.viewer.prevCut', 'Previous cut');
  const nextLabel = word('plugin.cut.viewer.nextCut', 'Next cut');
  /* no focus on click: the next Space would land on the button and draw a focus ring; Tab focus is kept */
  const keep = (e: React.MouseEvent) => e.preventDefault();

  /* `minmax(0,1fr)` rather than `1fr`: a 1fr column will not shrink below its content, and two full timecodes are 25
     characters — a narrow pane would push the transport over the timecode. These columns shrink and clip. */
  return (
    <div className="@container grid h-11 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 px-2.5">
      <div className="flex min-w-0 items-center gap-1.5">
        {meters}
        {/* Both timecodes keep the hour field. The line is one line tall and wraps where the length starts: in a pane
            too narrow for both, the length drops out of sight whole rather than being cut to "00:01:…" (and the text
            still reads "current / total" to the page). */}
        <span data-viewer-timecode="" onContextMenu={onTimecodeContextMenu}
          className="block h-5 min-w-0 overflow-hidden whitespace-normal break-normal text-[13px] leading-5 tabular-nums text-[var(--text)]">
          <LiveText clock={clock} timeMs={timeMs} format={(ms) => formatTimecode(ms, { fps })} className="whitespace-nowrap font-medium" />
          {' '}
          <span className="inline-block whitespace-nowrap text-[var(--text-muted)]">{'/ '}{formatTimecode(totalMs, { fps })}</span>
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        {onEditPoint ? (
          <span className="hidden @[20rem]:flex">
            <Tooltip label={prevLabel} action="prev-cut">
              <button type="button" data-viewer-edit="prev" aria-label={prevLabel} aria-disabled={!playable}
                onMouseDown={keep} onClick={() => { if (playable) onEditPoint(-1); }} className={mediaButton(false, MEDIA_ICON)}>
                <SkipBack size={GLYPH} fill="currentColor" strokeWidth={1.75} aria-hidden />
              </button>
            </Tooltip>
          </span>
        ) : null}
        <Tooltip label={playLabel} action="play-pause">
          <button
            type="button"
            onClick={() => { if (playable) onPlayPause(); }}
            aria-disabled={!playable}
            onMouseDown={keep}
            className={PLAY_BUTTON}
            aria-label={playLabel}
            data-viewer-play={playing ? 'pause' : 'play'}
          >
            {playing
              ? <Pause size={GLYPH} fill="currentColor" strokeWidth={0} aria-hidden />
              /* the triangle's weight is left of its box's middle: a pixel right looks centered in the circle */
              : <Play size={GLYPH} fill="currentColor" strokeWidth={0} aria-hidden className="translate-x-px" />}
          </button>
        </Tooltip>
        {onEditPoint ? (
          <span className="hidden @[20rem]:flex">
            <Tooltip label={nextLabel} action="next-cut">
              <button type="button" data-viewer-edit="next" aria-label={nextLabel} aria-disabled={!playable}
                onMouseDown={keep} onClick={() => { if (playable) onEditPoint(1); }} className={mediaButton(false, MEDIA_ICON)}>
                <SkipForward size={GLYPH} fill="currentColor" strokeWidth={1.75} aria-hidden />
              </button>
            </Tooltip>
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center justify-end gap-1">
        {extra}
        {playback ? (
          <PlaybackMenu settings={playback} disabled={!playable} size={MEDIA_ICON} />
        ) : null}
        {onFullscreen ? (
          <Tooltip label={t('plugin.cut.viewer.fullscreen')} action="preview-fullscreen">
            <button type="button" aria-label={t('plugin.cut.viewer.fullscreen')} aria-pressed={false} disabled={!playable}
              onMouseDown={keep} onClick={() => { if (playable) onFullscreen(); }} className={mediaButton(false, MEDIA_ICON)}>
              <Maximize size={GLYPH} strokeWidth={2} aria-hidden />
            </button>
          </Tooltip>
        ) : null}
        {after ? <>
          <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-[var(--border-strong)]" />
          {after}
        </> : null}
      </div>
    </div>
  );
}
