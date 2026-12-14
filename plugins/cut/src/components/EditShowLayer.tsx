/**
 * Any change to the film made from outside the timeline (the chat's edits, music laid, B-roll placed or arranged, a
 * launch film or a reel written, an Auto step undone) shown on the timeline as an editor doing it by hand, the way
 * Auto's cut is (LiveEditLayer): the cursor goes to each change in turn and makes it — a new clip drops into its
 * place, a clip taken out is struck through and closes up, a clip moved or trimmed slides from where it was — each
 * said beside the cursor ("Music · Lo-fi morning", "B-roll · desk.mp4", "Caption").
 *
 * Worked out on the timeline's own rows: the rows as they were before the change and as they are once the timeline
 * shows it (`seq` goes up when an outside change is shown), clip by clip (by film.html's clip id). Many changes at
 * once play together, one after another in a quick ripple. Drawn in the timeline's content, never taking a click.
 */
import React from 'react';
import type { LiveRow } from './LiveEditLayer';
import base from './LiveEditLayer.module.css';
import styles from './EditShowLayer.module.css';

type Spot = { clipId: string; startMs: number; endMs: number; top: number; height: number; title: string; kind: string; role: string; words?: string; cue: boolean; lane: string };
type Change =
  | { type: 'add'; now: Spot }
  | { type: 'remove'; was: Spot }
  | { type: 'move'; was: Spot; now: Spot; trim: boolean };

/** One by one up to this many; more play together. */
const ONE_BY_ONE = 10;
/** The whole show at most (ms), and how long each change holds after the cursor gets there. */
const MOST = 3400;
const HOLD = 1100;

function spotsOf(rows: readonly LiveRow[]): Map<string, Spot> {
  const out = new Map<string, Spot>();
  for (const row of rows) {
    for (const b of row.blocks) {
      if (!b.clipId || out.has(b.clipId)) continue;
      out.set(b.clipId, { clipId: b.clipId, startMs: b.startMs, endMs: b.endMs, top: row.top, height: row.height, title: b.title ?? '', kind: String(b.kind ?? ''),
        role: row.role, ...(b.words != null ? { words: String(b.words) } : {}), cue: Boolean(b.cue), lane: row.lane });
    }
  }
  return out;
}

const shapeOf = (spots: Map<string, Spot>) => [...spots.values()].map((s) => `${s.clipId}@${Math.round(s.startMs)}-${Math.round(s.endMs)}:${Math.round(s.top)}`).sort().join('|');

/** What changed between two sets of the timeline's clips. */
export function changesOf(was: Map<string, Spot>, now: Map<string, Spot>): Change[] {
  const out: Change[] = [];
  for (const [id, n] of now) {
    const w = was.get(id);
    if (!w) { out.push({ type: 'add', now: n }); continue; }
    const startMoved = Math.abs(w.startMs - n.startMs) > 40, endMoved = Math.abs(w.endMs - n.endMs) > 40;
    if (startMoved || endMoved || w.lane !== n.lane) out.push({ type: 'move', was: w, now: n, trim: w.lane === n.lane && (!startMoved || !endMoved) });
  }
  for (const [id, w] of was) if (!now.has(id)) out.push({ type: 'remove', was: w });
  const at = (c: Change) => (c.type === 'remove' ? c.was : c.now).startMs;
  return out.sort((a, b) => at(a) - at(b));
}

const name = (s: Spot) => (s.cue ? (s.words ?? s.title).slice(0, 28) : s.title.split('/').pop()?.slice(0, 32) ?? '');
function said(c: Change): string {
  const s = c.type === 'remove' ? c.was : c.now;
  if (c.type === 'remove') return s.cue ? 'Caption removed' : `Removed · ${name(s)}`;
  if (c.type === 'move') return c.trim ? `Trimmed · ${name(s)}` : `Moved · ${name(s)}`;
  if (s.cue) return `Caption · ${name(s)}`;
  if (s.role === 'audio') return /music|song|track|beat/i.test(s.lane + s.title) || s.endMs - s.startMs > 30_000 ? `Music · ${name(s)}` : `Sound · ${name(s)}`;
  if (s.words != null) return `Text · ${name(s)}`;
  if (s.role === 'video' || s.role === 'mg') return `B-roll · ${name(s)}`;
  return `Added · ${name(s)}`;
}
function summary(changes: Change[]): string {
  const adds = changes.filter((c) => c.type === 'add').length, removes = changes.filter((c) => c.type === 'remove').length;
  const moves = changes.length - adds - removes;
  return [adds ? `${adds} added` : '', removes ? `${removes} removed` : '', moves ? `${moves} moved` : ''].filter(Boolean).join(' · ');
}

export function EditShowLayer({ rows, pxPerMs, seq, quiet }: { rows: readonly LiveRow[]; pxPerMs: number; seq: number; quiet: boolean }) {
  const spots = React.useMemo(() => spotsOf(rows), [rows]);
  /* said of the spots alone: worked out when they change, not each time this is drawn (every clip's name, sorted) */
  const shape = React.useMemo(() => shapeOf(spots), [spots]);
  /* the rows as they were before the change: kept while nothing outside is waiting to be shown */
  const before = React.useRef<Map<string, Spot>>(spots);
  const beforeShape = React.useRef(shape);
  const handled = React.useRef(seq);
  const waitingSince = React.useRef(0);
  const [show, setShow] = React.useState<{ changes: Change[]; at: number; key: number } | null>(null);

  React.useEffect(() => {
    if (seq !== handled.current) {
      waitingSince.current ||= Date.now();
      /* the change shown: the rows are the new ones (a render or two after the film is) */
      if (shape !== beforeShape.current || Date.now() - waitingSince.current > 1500) {
        const changes = quiet ? [] : changesOf(before.current, spots);
        handled.current = seq;
        waitingSince.current = 0;
        if (changes.length && changes.length <= 400) setShow({ changes, at: Date.now(), key: seq });
        before.current = spots;
        beforeShape.current = shape;
      }
      return;
    }
    /* the person's own edits (or nothing): the rows as they are now are the ones to compare with next time */
    if (!show) { before.current = spots; beforeShape.current = shape; }
  });
  /* the show over: gone */
  React.useEffect(() => {
    if (!show) return undefined;
    const n = show.changes.length;
    const per = n <= ONE_BY_ONE ? Math.max(260, Math.min(650, MOST / n)) : 0;
    const length = (n <= ONE_BY_ONE ? per * n : 1600) + HOLD;
    const t = window.setTimeout(() => setShow(null), length);
    return () => window.clearTimeout(t);
  }, [show]);
  /* the cursor's step: one change after another */
  const [step, setStep] = React.useState(0);
  React.useEffect(() => {
    if (!show) { setStep(0); return undefined; }
    const n = show.changes.length;
    if (n > ONE_BY_ONE) { setStep(n); return undefined; }
    const per = Math.max(260, Math.min(650, MOST / n));
    setStep(1);
    let i = 1;
    const t = window.setInterval(() => { i += 1; setStep(i); if (i >= n) window.clearInterval(t); }, per);
    return () => window.clearInterval(t);
  }, [show]);

  if (!show) return null;
  const { changes } = show;
  const many = changes.length > ONE_BY_ONE;
  const ripple = many ? Math.min(45, 1500 / changes.length) : 0;
  const x = (ms: number) => Math.round(ms * pxPerMs);
  const current = changes[Math.min(Math.max(step, 1), changes.length) - 1]!;
  const focus = current.type === 'remove' ? current.was : current.now;
  const last = changes.at(-1)!;
  const lastSpot = last.type === 'remove' ? last.was : last.now;
  const cursor = many
    ? { left: x(lastSpot.startMs), top: lastSpot.top + lastSpot.height * 0.5, label: summary(changes), ms: 1500 }
    : { left: x(focus.startMs), top: focus.top + focus.height * 0.5, label: said(current), ms: 280 };

  return (
    <div className={base.layer} data-edit-show={changes.length} aria-hidden>
      {changes.slice(0, many ? changes.length : step).map((c, i) => {
        const delay = many ? `${Math.round(i * ripple)}ms` : '0ms';
        if (c.type === 'add') {
          const s = c.now;
          return <span key={`a${s.clipId}`} className={styles.drop} style={{ left: x(s.startMs), top: s.top + 2, height: Math.max(8, s.height - 4), width: Math.max(4, x(s.endMs) - x(s.startMs)), animationDelay: delay }} />;
        }
        if (c.type === 'remove') {
          const s = c.was;
          return <span key={`r${s.clipId}`} className={styles.gone} style={{ left: x(s.startMs), top: s.top + 2, height: Math.max(8, s.height - 4), width: Math.max(4, x(s.endMs) - x(s.startMs)), animationDelay: delay }} />;
        }
        const w = c.was, n = c.now;
        return (
          <span key={`m${n.clipId}`} className={styles.ghost}
            style={{ left: x(w.startMs), top: w.top + 2, height: Math.max(8, w.height - 4), width: Math.max(4, x(w.endMs) - x(w.startMs)), animationDelay: delay,
              ['--dx' as string]: `${x(n.startMs) - x(w.startMs)}px`, ['--dy' as string]: `${n.top - w.top}px`,
              ['--sx' as string]: String(Math.max(0.05, (x(n.endMs) - x(n.startMs)) / Math.max(1, x(w.endMs) - x(w.startMs)))) }} />
        );
      })}
      <span className={base.cursor} style={{ transform: `translate(${cursor.left}px, ${cursor.top}px)`, transitionDuration: `${cursor.ms}ms`, transitionTimingFunction: 'cubic-bezier(.3,.7,.2,1)' }}>
        <svg className={base.arrow} viewBox="0 0 16 22" width="15" height="20"><path d="M1.5 1.5v16.2l4.3-4.1 2.8 6.4 2.6-1.1-2.8-6.3h6z" /></svg>
        <b key={cursor.label} className={base.label}>{cursor.label}</b>
      </span>
    </div>
  );
}
