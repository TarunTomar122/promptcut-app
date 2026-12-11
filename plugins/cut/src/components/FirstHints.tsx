import * as React from 'react';
import * as ReactDOM from 'react-dom';
import { projectEvents } from 'promptcut/studio';
import styles from './FirstHints.module.css';

/**
 * Two one-time hints for someone new, after Auto's cut lands and its edit has been drawn: where the cuts are (Auto),
 * then how to point the chat at a part (drag across the ruler). One at a time, each gone for good once done or waved
 * off, and none after a person's third cut.
 */
const KEY = 'promptcut.hints.v1';
const LAST_CUT = 3;
type Seen = { cuts: number; auto?: boolean; range?: boolean };
const read = (): Seen => { try { return { cuts: 0, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return { cuts: 0 }; } };
const write = (seen: Seen) => { try { localStorage.setItem(KEY, JSON.stringify(seen)); } catch { /* storage off */ } };

type Id = 'auto' | 'range';
type Spot = { el: Element; side: 'top' | 'bottom' | 'right'; text: string };
/* Auto's panel draws in its own shadow root: its host is found once and kept while it is on the page */
let autoHost: Element | null = null;
const cutCount = () => {
  if (!autoHost?.isConnected) autoHost = [...document.querySelectorAll('*')].find((e) => e.shadowRoot?.querySelector('[data-review]')) ?? null;
  return autoHost?.shadowRoot?.querySelector('[data-review]') ?? null;
};
const SPOTS: Record<Id, () => Spot | null> = {
  /* the "23 cuts" under the new length, else (Auto's panel closed) its tab */
  auto: () => {
    const count = cutCount();
    if (count) return { el: count, side: 'bottom', text: 'Click to see what got cut. You can put any cut back.' };
    const tab = document.querySelector('[data-library-kind="autocut"]');
    return tab ? { el: tab, side: 'right', text: 'Open Auto to see what got cut.' } : null;
  },
  range: () => {
    const ruler = document.querySelector('[data-zoom-layer="content"][role="slider"]');
    return ruler ? { el: ruler, side: 'top', text: 'Drag here to select part of your video. Then tell the chat what to change.' } : null;
  },
};

export function FirstHints({ projectId, drawing, ranged }: { projectId: string; drawing: boolean; ranged: boolean }) {
  const [seen, setSeen] = React.useState(read);
  const [landed, setLanded] = React.useState(false);
  React.useEffect(() => projectEvents(projectId, (event) => {
    if (event.type !== 'plugin' || event.plugin !== 'autocut') return;
    const data = event.data as { type?: string; status?: string } | null;
    if (data?.type !== 'run' || data.status !== 'done') return;
    const now = read();
    now.cuts += 1;
    write(now);
    setSeen(now);
    setLanded(true);
  }), [projectId]);

  const done = React.useCallback((id: Id) => setSeen((now) => { const next = { ...read(), ...now, [id]: true }; write(next); return next; }), []);
  const id: Id | null = !landed || drawing || seen.cuts > LAST_CUT ? null : !seen.auto ? 'auto' : !seen.range ? 'range' : null;

  /* the range hint is done by doing it */
  React.useEffect(() => { if (ranged && landed) done('range'); }, [ranged, landed, done]);
  /* the Auto hint, by a click in Auto's panel (its own shadow root) */
  React.useEffect(() => {
    if (id !== 'auto') return undefined;
    const down = (event: PointerEvent) => {
      if (event.composedPath().some((n) => n instanceof HTMLElement && n.shadowRoot)) done('auto');
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [id, done]);

  const at = useSpot(id);
  if (!id || !at) return null;
  const { rect, side, text } = at;
  const style: React.CSSProperties = side === 'right' ? { left: rect.right + 12, top: Math.max(rect.top, 44) }
    : side === 'bottom' ? { left: Math.max(8, rect.left - 14), top: rect.bottom + 12 }
      : { left: rect.left + 24, top: rect.top - 12 };
  return ReactDOM.createPortal(
    <div className={styles.hint} data-side={side} style={style} role="status">
      <p>{text}</p>
      <button type="button" onClick={() => done(id)}>Got it</button>
    </div>,
    document.body,
  );
}

/** Where the hint's thing is on screen, followed as the window and panels move; null while it is not there or not seen. */
function useSpot(id: Id | null) {
  const [spot, setSpot] = React.useState<{ rect: DOMRect; side: Spot['side']; text: string } | null>(null);
  React.useEffect(() => {
    if (!id) { setSpot(null); return undefined; }
    const look = () => {
      const found = SPOTS[id]();
      let r = found?.el.getBoundingClientRect();
      /* a wide strip (the ruler, scrolled) counts where it shows: inside the first box above it that clips */
      for (let up = found?.el.parentElement; r && up; up = up.parentElement) {
        if (!/hidden|auto|scroll|clip/.test(getComputedStyle(up).overflowX)) continue;
        const box = up.getBoundingClientRect();
        const left = Math.max(r.left, box.left);
        r = new DOMRect(left, r.top, Math.max(0, Math.min(r.right, box.right) - left), r.height);
        break;
      }
      const shown = found && r && r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0;
      setSpot((before) => (!shown ? null
        : before && before.text === found.text && before.rect.left === r!.left && before.rect.top === r!.top && before.rect.width === r!.width ? before
          : { rect: r!, side: found.side, text: found.text }));
    };
    look();
    const timer = window.setInterval(look, 400);
    window.addEventListener('resize', look);
    return () => { window.clearInterval(timer); window.removeEventListener('resize', look); };
  }, [id]);
  return spot;
}
