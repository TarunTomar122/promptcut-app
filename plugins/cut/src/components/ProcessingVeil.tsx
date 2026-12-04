/**
 * Over the timeline while Auto works on the film (lib/auto-run.ts). While it writes the edit: a soft light sweeping left
 * to right across the tracks and a card that says what it is on in its own words (how much of the take it has heard,
 * the words it heard last), how far through it is, about how long is left and why, and a Stop (what it finished is
 * kept; Auto on the left picks it up again); the timeline out of reach until it is done (a change made meanwhile would
 * be written over). While it only looks, searches or plans: a slim strip at the top, the timeline free.
 */
import type { AutoRun } from '../lib/auto-run';
import styles from './ProcessingVeil.module.css';

function StopButton({ run }: { run: AutoRun }) {
  return (
    <button type="button" className={styles.stop} disabled={run.stopping} onClick={() => void run.stop()}
      title="Stop the AI edit. What it finished is kept, and Auto on the left picks it up again">
      {run.stopping ? 'Stopping…' : 'Stop'}
    </button>
  );
}

export function ProcessingVeil({ run }: { run: AutoRun }) {
  /* its first moment: the timeline held, nothing shown (most small changes are done by then) */
  if (run.quiet) {
    return run.blocking ? <div className={styles.hold} data-processing-veil="" onPointerDownCapture={(e) => { e.preventDefault(); e.stopPropagation(); }} /> : null;
  }
  /* just stopped: where to pick it up */
  if (run.stopped) {
    return (
      <div className={styles.strip} role="status" aria-live="polite" data-processing-strip="">
        <span className={styles.stripChip}><span><strong>Stopped</strong> · {run.step}</span></span>
      </div>
    );
  }
  /* a step that only looks, searches or plans: a slim strip along the top, the timeline free to edit */
  if (!run.blocking) {
    return (
      <div className={styles.strip} role="status" aria-live="polite" data-processing-strip="">
        <span className={styles.stripLine} aria-hidden />
        <span className={styles.stripChip}>
          <span className={styles.dots} aria-hidden><i /><i /><i /></span>
          <span><strong>{run.title}</strong> · {run.step}{run.left ? ` · ${run.left}` : ''}</span>
          <span className={styles.stripNote}>Keep editing</span>
          <StopButton run={run} />
        </span>
      </div>
    );
  }
  const pct = run.progress != null ? Math.round(run.progress * 100) : null;
  return (
    <div
      className={styles.veil} role="status" aria-live="polite" data-processing-veil=""
      /* nothing under it is reached while it is there (a click, a drag, a wheel or a key), but its own Stop */
      onPointerDownCapture={(e) => { if ((e.target as HTMLElement).closest('button')) return; e.preventDefault(); e.stopPropagation(); }}
      onWheelCapture={(e) => e.stopPropagation()}
      onKeyDownCapture={(e) => { if ((e.target as HTMLElement).closest('button') && (e.key === 'Enter' || e.key === ' ')) return; e.preventDefault(); e.stopPropagation(); }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className={styles.sweep} aria-hidden />
      <span className={styles.card}>
        <span className={styles.head}>
          <span className={styles.dots} aria-hidden><i /><i /><i /></span>
          <strong>{run.title}</strong>
          {run.left ? <span className={styles.left}>{run.left}</span> : null}
        </span>
        <span className={styles.now}>
          {run.step}{run.stage ? <span className={styles.stage}> · {run.stage}</span> : null}
        </span>
        {run.said ? <span className={styles.said}>“…{run.said}”</span> : null}
        <span className={styles.bar} aria-hidden>
          <span className={pct == null ? styles.barIdle : styles.barFill} style={pct == null ? undefined : { width: `${Math.max(3, pct)}%` }} />
        </span>
        {run.why ? <span className={styles.why}>{run.why}</span> : null}
        <span className={styles.foot}>
          <span className={styles.lock}>Editing unlocks when it’s done</span>
          <StopButton run={run} />
        </span>
      </span>
    </div>
  );
}
