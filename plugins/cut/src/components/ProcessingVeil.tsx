/**
 * Over the timeline while Auto works on the film (lib/auto-run.ts). While it writes the edit: a soft light sweeping left
 * to right across the tracks, what it is doing and about how long is left, and the timeline out of reach until it is
 * done (a change made meanwhile would be written over). While it only looks, searches or plans: a slim strip at the top,
 * and the timeline free.
 */
import type { AutoRun } from '../lib/auto-run';
import styles from './ProcessingVeil.module.css';

export function ProcessingVeil({ run }: { run: AutoRun }) {
  /* a step that only looks, searches or plans: a slim strip along the top, the timeline free to edit */
  if (!run.blocking) {
    return (
      <div className={styles.strip} role="status" aria-live="polite" data-processing-strip="">
        <span className={styles.stripLine} aria-hidden />
        <span className={styles.stripChip}>
          <span className={styles.dots} aria-hidden><i /><i /><i /></span>
          <span><strong>{run.title}</strong> · {run.step}{run.left ? ` · ${run.left}` : ''}</span>
          <span className={styles.stripNote}>Keep editing</span>
        </span>
      </div>
    );
  }
  return (
    <div
      className={styles.veil} role="status" aria-live="polite" data-processing-veil=""
      /* nothing under it is reached while it is there: not a click, a drag, a wheel or a key */
      onPointerDownCapture={(e) => { e.preventDefault(); e.stopPropagation(); }}
      onWheelCapture={(e) => e.stopPropagation()}
      onKeyDownCapture={(e) => { e.preventDefault(); e.stopPropagation(); }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className={styles.sweep} aria-hidden />
      <span className={styles.card}>
        <span className={styles.dots} aria-hidden><i /><i /><i /></span>
        <span className={styles.text}>
          <strong>{run.title}</strong>
          <small>{run.step}{run.left ? ` · ${run.left}` : ''}</small>
        </span>
        <span className={styles.lock}>Editing unlocks when it’s done</span>
      </span>
    </div>
  );
}
