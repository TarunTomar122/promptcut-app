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

const HINTS = {
  auto: { anchor: '[data-library-kind="autocut"]', side: 'right', text: 'Every cut is listed in Auto. Click one to hear it, or put it back.' },
  range: { anchor: '[data-zoom-layer="content"][role="slider"]', side: 'top', text: 'Drag across the ruler to pick a part, then tell the chat what to change.' },
} as const;
type Id = keyof typeof HINTS;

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

  const at = useAnchor(id ? HINTS[id].anchor : null);
  if (!id || !at) return null;
  const hint = HINTS[id];
  const style: React.CSSProperties = hint.side === 'right'
    ? { left: at.right + 12, top: Math.max(at.top, 44) }
    : { left: at.left + 24, top: at.top - 12 };
  return ReactDOM.createPortal(
    <div className={styles.hint} data-side={hint.side} style={style} role="status">
      <p>{hint.text}</p>
      <button type="button" onClick={() => done(id)}>Got it</button>
    </div>,
    document.body,
  );
}

/** Where the anchor is on screen, followed as the window and panels move; null while it is not there or not seen. */
function useAnchor(selector: string | null) {
  const [rect, setRect] = React.useState<DOMRect | null>(null);
  React.useEffect(() => {
    if (!selector) { setRect(null); return undefined; }
    const look = () => {
      const el = document.querySelector(selector);
      let r = el?.getBoundingClientRect();
      /* a wide strip (the ruler, scrolled) counts where it shows: inside the first box above it that clips */
      for (let up = el?.parentElement; r && up; up = up.parentElement) {
        if (!/hidden|auto|scroll|clip/.test(getComputedStyle(up).overflowX)) continue;
        const box = up.getBoundingClientRect();
        const left = Math.max(r.left, box.left);
        r = new DOMRect(left, r.top, Math.max(0, Math.min(r.right, box.right) - left), r.height);
        break;
      }
      const shown = r && r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0;
      setRect((before) => (!shown ? null : before && before.left === r.left && before.top === r.top && before.width === r.width ? before : r));
    };
    look();
    const timer = window.setInterval(look, 400);
    window.addEventListener('resize', look);
    return () => { window.clearInterval(timer); window.removeEventListener('resize', look); };
  }, [selector]);
  return rect;
}
