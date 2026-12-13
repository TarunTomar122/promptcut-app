/**
 * What Auto is doing on the film (lib/auto-run.ts), said in two places.
 *
 * `ProcessingVeil`, over the timeline while Auto writes the edit: a soft light sweeping left to right across the
 * tracks and a card that says what it is on in its own words (how much of the take it has heard, the words it heard
 * last), how far through it is, about how long is left and why, and a Stop (what it finished is kept; Auto on the left
 * picks it up again); the timeline out of reach until it is done (a change made meanwhile would be written over).
 *
 * `RunStatus`, in the timeline toolbar's own status place (between the tools and the switches, where "Applying…" and
 * a failed drop are said): work that leaves the timeline free (a step that only looks, searches or plans; the sound
 * balanced by itself; a file brought in) and, for a few seconds after, what it set, with an Undo. In the row's flow:
 * it covers nothing, and a line too long for its place ends in an ellipsis (the whole of it in its tooltip).
 */
import { X } from 'lucide-react';
import type { AutoRun } from '../lib/auto-run';
import styles from './ProcessingVeil.module.css';

function StopButton({ run, small }: { run: AutoRun; small?: boolean }) {
  return (
    <button type="button" className={small ? styles.inlineButton : styles.stop} aria-disabled={run.stopping} aria-busy={run.stopping} onClick={() => { if (!run.stopping) void run.stop(); }}
      title={run.stopFailed ? "Couldn’t confirm the stop. The edit may still be running." : "Stop this edit. Completed changes stay on the timeline."}>
      {run.stopping ? 'Stopping…' : run.stopFailed ? 'Retry stop' : 'Stop'}
    </button>
  );
}

/** Whether `run` is said in the toolbar (RunStatus) rather than over the timeline. */
export const runIsStatus = (run: AutoRun | null): run is AutoRun => Boolean(run && !run.quiet && (run.stopped || run.note || !run.blocking));

/** `onUndo`: takes back what the run that just ended set (given only while that is the step an undo would take). */
export function RunStatus({ run, onUndo }: { run: AutoRun; onUndo?: (() => void) | null }) {
  const ended = Boolean(run.stopped || run.note);
  const text = ended ? run.step ?? run.title : run.step && run.step !== run.title ? `${run.title} · ${run.step}` : run.title;
  const whole = [run.stopFailed ? 'Couldn’t confirm the stop' : null, text, !ended && run.left ? run.left : null, run.detail ?? null].filter(Boolean).join(' · ');
  return (
    <span className={styles.status} role="status" aria-live="polite" data-processing-strip="" data-tone={run.failed || run.stopFailed ? 'warn' : ended ? 'done' : 'busy'}>
      {ended || run.stopFailed
        ? run.note && !run.failed ? <svg className={styles.check} viewBox="0 0 12 12" aria-hidden><path d="M2.5 6.4l2.3 2.3 4.7-5.2" /></svg> : null
        : <span className={styles.spinner} aria-hidden />}
      <span className={styles.statusText} title={whole}>
        {run.stopFailed ? 'Couldn’t confirm the stop' : ended ? text : <><span className={styles.statusTitle}>{run.title}</span>{run.step && run.step !== run.title ? ` · ${run.step}` : ''}</>}
        {!ended && run.left ? <span className={styles.statusLeft}> · {run.left}</span> : null}
      </span>
      {ended && onUndo ? <button type="button" className={styles.inlineButton} onClick={onUndo}>Undo</button> : null}
      {ended && run.dismiss ? (
        <button type="button" className={styles.dismiss} aria-label="Dismiss update" onClick={run.dismiss}><X size={13} aria-hidden /></button>
      ) : null}
      {!ended && run.canStop !== false ? <StopButton run={run} small /> : null}
    </span>
  );
}

export function ProcessingVeil({ run, live = false }: { run: AutoRun; live?: boolean }) {
  /* its first moment, or the edit drawn on the timeline as it is made (LiveEditLayer, said in the toolbar): the timeline
     held, nothing over it */
  if (run.quiet || (live && run.blocking)) {
    return run.blocking ? <div className={styles.hold} data-processing-veil="" onPointerDownCapture={(e) => { e.preventDefault(); e.stopPropagation(); }} /> : null;
  }
  /* said in the toolbar (RunStatus); a long step in the background also runs a hairline along the timeline's top edge */
  const inToolbar: boolean = runIsStatus(run);
  if (inToolbar) {
    return run.stopped || run.note || run.canStop === false ? null : <span className={styles.edge} aria-hidden />;
  }
  const pct = run.progress != null ? Math.round(run.progress * 100) : null;
  return (
    <div
      className={styles.veil} role="status" aria-live="polite" data-processing-veil=""
      /* nothing under it is reached while it is there (a click, a drag, a wheel or a key), but its own Stop */
      onPointerDownCapture={(e) => { if ((e.target as HTMLElement).closest('button')) return; e.preventDefault(); e.stopPropagation(); }}
      onWheelCapture={(e) => e.stopPropagation()}
      onKeyDownCapture={(e) => { if (e.key === 'Tab' || ((e.target as HTMLElement).closest('button') && (e.key === 'Enter' || e.key === ' '))) return; e.preventDefault(); e.stopPropagation(); }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className={styles.sweep} aria-hidden />
      <span className={styles.card}>
        <span className={styles.head}>
          <span className={styles.spinner} aria-hidden />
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
          <span className={styles.lock}>{run.stopFailed ? 'Couldn’t confirm the stop. The edit may still be running.' : 'Editing resumes when this finishes.'}</span>
          {run.canStop !== false ? <StopButton run={run} /> : null}
        </span>
      </span>
    </div>
  );
}
