import { readKeptValue } from 'promptcut/kernel/brand-compat';
import { Ban, Check, CircleAlert, FolderOpen, Loader2, Play, RotateCcw, X } from 'lucide-react';
import React from 'react';

import { Popover } from 'promptcut/studio/ui';

import { useT } from 'promptcut/studio/react';
import { appHost as studioHost, projectEvents, studioConnection } from 'promptcut/studio';
import {
  basenameOf, cancelExport, endedHeadline, formatBytes, formatDuration, jobIsActive, latestAttempts, listExports, mergeExportJobs, openExport, retryExport,
  revealExport, type ExportJob,
} from '@promptcut/film/page';

/* A card stays until the person closes it: a finished export is found where it was left, its file one click away.
   Closed ones stay closed while Studio runs, the project or the page opened again or not (its exports are this
   launch's): kept in the tab's session storage, which may refuse (a private window), then for as long as the page. */
const closedByProject = new Map<string, Set<string>>();
const CLOSED_KEY = 'promptcut.exportTray.closed';
function closedOf(projectId: string): Set<string> {
  const known = closedByProject.get(projectId);
  if (known) return known;
  let ids: string[] = [];
  try { ids = JSON.parse(readKeptValue(sessionStorage, `${CLOSED_KEY}.${projectId}`) ?? '[]'); } catch { /* nothing kept */ }
  return new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []);
}
function keepClosed(projectId: string, ids: Set<string>) {
  closedByProject.set(projectId, ids);
  try { sessionStorage.setItem(`${CLOSED_KEY}.${projectId}`, JSON.stringify([...ids])); } catch { /* kept for this page only */ }
}

export interface ExportTrayHandle {
  /** Track and reveal newly queued exports, even before the event stream catches up. */
  push: (jobs: ExportJob[]) => void;
}


/**
 * `onError`: a finished export that could not be opened or shown (its file moved or deleted since), in a sentence.
 */
export const ExportTray = React.forwardRef<ExportTrayHandle, { projectId: string; onCompare: (job: ExportJob) => void; savedRevision: () => Promise<string | undefined>; onError?: (message: string) => void }>(function ExportTray({ projectId, onCompare, savedRevision, onError }, ref) {
  const t = useT();
  const fileAction = (run: Promise<void>) => { void run.catch(() => onError?.(t('plugin.cut.exportTray.fileGone'))); };
  const [jobs, setJobs] = React.useState<ExportJob[]>([]);
  const [open, setOpen] = React.useState(false);
  const id = React.useId();
  const trigger = React.useRef<HTMLButtonElement>(null);
  const panel = React.useCallback((node: HTMLElement | null) => { node?.focus({ preventScroll: true }); }, []);
  const [dismissed, setDismissed] = React.useState<Set<string>>(() => closedOf(projectId));
  const pending = React.useRef(new Set<string>());
  const [busy, setBusy] = React.useState(new Set<string>());
  const [issues, setIssues] = React.useState<Record<string, string>>({});
  const cancelling = (job: ExportJob) => jobIsActive(job) && (job.cancelling || busy.has(job.id));
  const jobsRef = React.useRef(jobs);
  jobsRef.current = jobs;
  const refresh = React.useRef<() => void>(() => {});
  const act = async (job: ExportJob) => {
    if (pending.current.has(job.id) || cancelling(job)) return;
    pending.current.add(job.id);
    setBusy(new Set(pending.current));
    setIssues(prev => ({ ...prev, [job.id]: '' }));
    const cancel = jobIsActive(job);
    try {
      if (cancel) {
        await cancelExport(projectId, job.id);
      } else {
        const saved = await savedRevision();
        const revision = job.kind === 'project' ? undefined : saved;
        const retry = await retryExport(projectId, job.id, revision);
        setJobs(prev => mergeExportJobs(prev, [retry]));
      }
    } catch (error) {
      const message = cancel ? t('plugin.cut.exportTray.cancelFailed')
        : error instanceof Error && 'code' in error && error.code === 'export-edit-changed'
          ? t('plugin.cut.exportTray.changed') : t('plugin.cut.exportTray.retryFailed');
      setIssues(prev => ({ ...prev, [job.id]: message }));
    } finally {
      pending.current.delete(job.id);
      setBusy(new Set(pending.current));
      refresh.current();
    }
  };

  /* in an app with tabs: this project's tab shows how far its exports have got (none running: nothing) */
  const running = jobs.filter(jobIsActive);
  const share = running.length ? Math.floor((running.reduce((sum, j) => sum + (j.progress ?? 0), 0) / running.length) * 100) / 100 : null;
  const current = running.find((job) => job.status === 'running' && !cancelling(job));
  // Keep the native progress value on the whole export. The visible label
  // can show the current step without making an inactive tab jump backwards.
  const grading = current?.phase === 'preparing' && current.grades;
  const pct = grading ? Math.floor(100 * gradeFraction(grading)) || (grading.processed ? 0 : null)
    : current && current.phase !== 'preparing' && current.progress > 0 ? overallPercent(current) : null;
  const currentPhase = current ? phaseLabel(current, t) : '';
  const percentage = pct != null ? `${pct || '<1'}%` : '';
  const gradeStage = grading && current
    ? t(current.ask?.kind === 'video' && current.ask.cameraFinish ? 'plugin.cut.exportTray.cleaningShort' : 'plugin.cut.exportTray.gradingShort')
      + (percentage ? ' ' + percentage : '')
    : null;
  const exportStage = gradeStage ?? (pct == null && running.length
    ? currentPhase || t(running.some(cancelling) ? 'plugin.cut.exportTray.cancelling' : 'plugin.cut.exportTray.queued') : null);
  const overall = current ? overallPercent(current) / 100 : share;
  React.useEffect(() => {
    studioHost?.tabs?.report({ exporting: overall, exportStage });
  }, [overall, exportStage]);

  React.useImperativeHandle(ref, () => ({
    push: (queued) => {
      const here = queued.filter(job => job.project === projectId);
      if (!here.length) return;
      setJobs(prev => mergeExportJobs(prev, here));
      setOpen(true);
    },
  }), [projectId]);

  // The stream is immediate. Reconcile a missed final event on focus, reconnect
  // or while a job is quiet. Only work already known at read time can be lost.
  React.useEffect(() => {
    let live = true;
    let lastEvent = 0;
    let lastRead = 0;
    let checking = false;
    const read = async () => {
      if (checking || !live) return;
      checking = true;
      lastRead = Date.now();
      const active = new Map(jobsRef.current.filter(jobIsActive).map(j => [j.id, j.version]));
      try {
        const result = await listExports(projectId);
        if (live) setJobs(prev => mergeExportJobs(prev, result.exports, { active, stopped: t('plugin.cut.exportTray.studioStopped') }));
      } catch { /* Recheck active work when the connection returns. */ }
      finally { checking = false; }
    };
    refresh.current = read;
    const stop = projectEvents(projectId, (event) => {
      if (event.type !== 'plugin' || event.plugin !== 'film') return;
      const data = event.data as { type?: string; job?: ExportJob } | null;
      const job = data?.job;
      if (data?.type !== 'export' || !job || job.project !== projectId) return;
      lastEvent = Date.now();
      setJobs(prev => mergeExportJobs(prev, [job]));
    });
    const disconnect = studioConnection.subscribe(() => {
      if (studioConnection.get() === 'up') void read();
    });
    window.addEventListener('focus', read);
    void read();
    const timer = window.setInterval(() => {
      if (jobsRef.current.some(jobIsActive) && (Date.now() - lastEvent > 3500 || Date.now() - lastRead > 15000)) void read();
    }, 4000);
    return () => {
      live = false;
      stop();
      disconnect();
      window.removeEventListener('focus', read);
      window.clearInterval(timer);
    };
  }, [projectId, t]);

  const visible = latestAttempts(jobs).filter((j) => !dismissed.has(j.id));
  if (!visible.length) return null;

  const active = visible.filter(jobIsActive);
  const stopping = active.filter(cancelling).length;
  const ended = active.length ? null : endedHeadline(visible, t);

  const headline = ended ? ended.text
    : stopping === active.length ? t('plugin.cut.exportTray.cancelling')
      : active.length === 1 ? t('plugin.cut.exportTray.oneRunning')
        : t('plugin.cut.exportTray.running').replace('{n}', String(active.length - stopping));
  const badge = gradeStage || percentage || exportStage || visible.length;
  const detail = currentPhase || exportStage;
  const statusLabel = [headline, detail === headline ? '' : detail, percentage].filter(Boolean).join(' · ');
  const icon = !ended ? <Loader2 size={14} className="shrink-0 animate-spin motion-reduce:animate-none text-[var(--accent)]" />
    : ended.tone === 'warn' ? <CircleAlert size={14} className="shrink-0 text-[var(--warn)]" />
    : ended.tone === 'err' ? <CircleAlert size={14} className="shrink-0 text-[var(--err)]" />
      : ended.tone === 'muted' ? <Ban size={14} className="shrink-0 text-[var(--text-faint)]" />
        : <Check size={14} className="shrink-0 text-[var(--ok)]" />;

  return (
    <Popover open={open} onOpenChange={setOpen} align="end" clampToViewport layer={10060}
      onEscapeKeyDown={() => { setOpen(false); trigger.current?.focus({ preventScroll: true }); }}
      trigger={
      <button ref={trigger} type="button" data-export-queue-trigger="" aria-expanded={open} aria-controls={open ? id : undefined}
        aria-label={statusLabel}
        title={statusLabel}
        className="flex h-[26px] min-w-[48px] shrink-0 items-center justify-center gap-1 rounded-md bg-[var(--bg-hover)] px-1.5 text-[12px] font-medium tabular-nums text-[var(--text)] transition hover:bg-[var(--bg-pressed)]">
        {icon}
        <span className="max-w-32 truncate">{badge}</span>
      </button>
    }>
      <section ref={panel} id={id} tabIndex={-1} data-export-queue="" aria-label={headline}
        className="pointer-events-auto flex max-h-[var(--popover-max-h)] w-[min(360px,calc(100vw-24px))] flex-col overflow-hidden rounded-xl border outline-none border-[var(--border)] bg-[var(--bg-raised)] shadow-[var(--shadow-lg)]">
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-3.5 py-2.5">
          {icon}
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[var(--text)]" role="status">{headline}</span>
          {!active.length && (
            <button
              type="button"
              onClick={() => { const closed = new Set(jobs.map((j) => j.id)); keepClosed(projectId, closed); setDismissed(closed); setOpen(false); }}
              aria-label={t('plugin.cut.exportTray.close')}
              className="rounded-md p-1 text-[var(--text-faint)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
            >
              <X size={14} />
            </button>
          )}
        </div>
        <ul className="min-h-0 max-h-[320px] overflow-y-auto">
          {visible.map((job) => (
            <li key={job.id} className="border-b border-[var(--border)] px-3.5 py-2.5 last:border-b-0">
              <div className="flex items-center gap-2">
                <span title={job.ask?.name || job.name} className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--text)]">
                  {job.ask?.name || job.name || job.label || job.kind}
                </span>
                {(job.ask?.name || job.name) && job.label && <span className="max-w-[32%] truncate text-[12px] text-[var(--text-muted)]">{job.label}</span>}
                {jobIsActive(job) ? (
                  <button
                    type="button"
                    disabled={cancelling(job)}
                    onClick={() => void act(job)}
                    className="shrink-0 rounded-md px-1.5 py-0.5 text-[12px] text-[var(--text-muted)] transition enabled:hover:bg-[var(--bg-hover)] enabled:hover:text-[var(--err)] disabled:cursor-default disabled:opacity-50"
                  >
                    {t('plugin.cut.exportTray.cancel')}
                  </button>
                ) : job.status === 'done' && job.outputs[0] ? (
                  <span className="flex shrink-0 items-center gap-0.5">
                    {job.label === 'Preview' && job.ask?.kind === 'video' && job.ask.range && ['h264','hevc'].includes(job.ask.codec) &&
                      <button type="button" data-check-export="" className="rounded-md px-1.5 py-1 font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)]" onClick={()=>{setOpen(false);onCompare(job);}}>Compare</button>}
                    <button
                      type="button"
                      onClick={() => fileAction(openExport(projectId, job.id))}
                      title={t('plugin.cut.exportTray.open')}
                      aria-label={t('plugin.cut.exportTray.open')}
                      className="rounded-md p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
                    >
                      <Play size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={() => fileAction(revealExport(projectId, job.id))}
                      title={t('exportTray.reveal')}
                      aria-label={t('exportTray.reveal')}
                      className="rounded-md p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text)]"
                    >
                      <FolderOpen size={13} />
                    </button>
                  </span>
                ) : (job.status === 'failed' || job.status === 'cancelled') && (job.filmRev || job.kind === 'project') ? (
                  <button type="button" disabled={busy.has(job.id)} aria-busy={busy.has(job.id)}
                    title={t('plugin.cut.exportTray.retryHint')} onClick={() => void act(job)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--bg-hover)] px-2 py-1 text-[12px] font-medium text-[var(--accent)] enabled:hover:bg-[var(--bg-pressed)] disabled:opacity-60">
                    {busy.has(job.id) ? <Loader2 size={12} className="animate-spin motion-reduce:animate-none" /> : <RotateCcw size={12} />}
                    {t('plugin.cut.exportTray.retry')}
                  </button>
                ) : null}
              </div>
              <JobLine job={job} cancelling={Boolean(cancelling(job))} t={t} />
              {job.status === 'done' && (job.reusedFrom || job.colorSkipped) &&
                <div className="mt-1 flex items-center justify-between gap-2 text-xs">
                  {job.colorSkipped
                    ? <span role="alert" className="leading-snug text-[var(--warn)]">{t('plugin.film.exportTray.colorSkipped')}</span>
                    : <span className="truncate text-[var(--text-muted)]" title={job.reusedFrom}>Unchanged · copied from {job.reusedFrom}</span>}
                  <button type="button" disabled={busy.has(job.id)} onClick={() => void act(job)}
                    className="shrink-0 rounded-md px-1 py-1 font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)] disabled:opacity-60">{t('plugin.film.exportTray.renderAgain')}</button>
                </div>}
              {issues[job.id] && !cancelling(job) &&
                <p role="alert" className="mt-2 text-[12px] leading-snug text-[var(--err)]">{issues[job.id]}</p>}
            </li>
          ))}
        </ul>
        {active.length > stopping && <p className="shrink-0 border-t border-[var(--border)] px-3.5 py-2 text-[12px] text-[var(--text-muted)]">
          {t('plugin.cut.exportTray.background')}
        </p>}
      </section>
    </Popover>
  );
});

function gradeFraction(grades: NonNullable<ExportJob['grades']>) {
  return grades.estimated && grades.processed ? Math.min(.99, grades.processed / grades.estimated)
    : grades.done / Math.max(1, grades.total);
}

const phaseLabel = (job: ExportJob, t: (key: string) => string) => {
  if (job.phase === 'preparing' && job.grades) {
    const cleaning = job.ask?.kind === 'video' && job.ask.cameraFinish;
    const title = t(cleaning ? 'plugin.cut.exportTray.cleaning' : 'plugin.cut.exportTray.grading');
    if (job.grades.total > 1 && !job.grades.done) return title + ' · ' + t('plugin.cut.exportTray.sections').replace('{count}', String(job.grades.total));
    return job.grades.total > 1 ? `${title} · ${job.grades.done}/${job.grades.total}` : title;
  }
  return t(`plugin.cut.exportTray.phase.${job.phase ?? 'preparing'}`);
};

/** The whole export's progress, 0 to 99 while it runs (100 is done). */
function overallPercent(job: ExportJob) {
  const value = job.progress;
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(99, Math.floor(value * 100))) : 0;
}

/** How long the progress may stand still before the person is told the export is still working. */
const STALLED_MS = 30_000;

/** A clock for a running export: the time since it began, and whether its progress has stood still a long while. */
function useRunningClock(job: ExportJob) {
  const [now, setNow] = React.useState(Date.now);
  const processed = job.grades?.processed ?? job.grades?.done;
  const moved = React.useRef({ progress: job.progress, phase: job.phase, processed, at: Date.now() });
  if (job.progress !== moved.current.progress || job.phase !== moved.current.phase || processed !== moved.current.processed) {
    moved.current = { progress: job.progress, phase: job.phase, processed, at: Date.now() };
  }
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return { elapsed: Math.max(0, now - (job.startedAt ?? job.at)), stalled: now - moved.current.at > STALLED_MS };
}

/**
 * A running export as an editor shows one (CapCut, Premiere): how far the whole of it has got, on one bar that moves
 * on steadily (each step it is told glides to it in the time to the next), and what is left; the steps it goes
 * through are said in a word, and its details (frames, rate, encoder) are there to point at.
 */
function RunningLine({ job, t }: { job: ExportJob; t: (k: string) => string }) {
  const { elapsed, stalled } = useRunningClock(job);
  // Grading can take longer than encoding. The fixed preparation weight
  // in the whole-job estimate says very little about this phase.
  const grades = job.phase === 'preparing' ? job.grades : undefined;
  const fraction = grades ? gradeFraction(grades) : 0;
  const pct = grades ? Math.floor(100 * fraction) : overallPercent(job);
  const phaseTime = Date.now() - (job.phaseAt ?? job.startedAt ?? job.at);
  const remaining = stalled || !grades ? 0 : grades.estimated ? grades.remainingMs ?? 0
    : grades.done >= 2 && fraction > 0 && fraction < .99 && phaseTime > 4000
      ? phaseTime * (1 - fraction) / fraction : 0;
  const drawing = job.phase === 'rendering' && job.framesTotal > 0 && job.framesDone < job.framesTotal;
  const measured = grades ? fraction > 0 : job.phase !== 'preparing' && job.progress > 0 && Number.isFinite(job.progress);
  const status = phaseLabel(job, t);
  const frames = drawing ? t('plugin.cut.exportTray.frames').replace('{done}', String(job.framesDone)).replace('{total}', String(job.framesTotal)) : '';
  const cleaning = job.phase === 'preparing' && job.grades?.processed
    ? job.grades.processed === 1 ? '1 source frame processed'
      : t('plugin.cut.exportTray.processed').replace('{count}', job.grades.processed.toLocaleString()) : '';
  const left = remaining > 1000 ? '~' + formatDuration(Math.round(remaining)) + ' left in this step'
    : drawing && !stalled && job.etaMs != null && job.etaMs >= 1000
    ? t('plugin.cut.exportTray.remaining').replace('{time}', formatDuration(job.etaMs))
    : t('plugin.cut.exportTray.elapsed').replace('{time}', formatDuration(elapsed));
  const details = [
    job.framesTotal ? `${job.framesDone}/${job.framesTotal}` : '',
    job.rate ? `${job.rate.toFixed(job.rate < 10 ? 1 : 0)} fps` : '',
    job.encoder ?? '',
    job.phase ? phaseLabel(job, t) : '',
  ].filter(Boolean).join(' · ');
  return (
    <div className="mt-2" title={details || undefined}>
      {job.software ? <p className="mb-1.5 text-[12px] leading-snug text-[var(--warn)]">{t('plugin.cut.exportTray.software')}</p> : null}
      <div className="flex items-center justify-between gap-2 tabular-nums text-[13px]">
        <span role="status" data-export-phase={job.phase ?? 'preparing'} className="text-[var(--text)]">{status}</span>
        {measured && <span className="font-semibold text-[var(--text)]">{grades ? (pct || '<1') + '% of step' : (pct || '<1') + '%'}</span>}
      </div>
      <div role="progressbar" aria-label={status} aria-valuemin={0} aria-valuemax={100} aria-valuenow={measured ? pct : undefined}
        className="mt-2 h-[5px] overflow-hidden rounded-full bg-[var(--bg-field)]">
        <div className={measured ? 'h-full rounded-full bg-[var(--accent)] transition-[width] duration-300 ease-linear motion-reduce:transition-none'
          : 'h-full animate-pulse rounded-full bg-[var(--accent)] opacity-35 motion-reduce:animate-none'}
          style={measured ? { width: `${Math.max(pct, 1)}%` } : undefined} />
      </div>
      <div className="mt-1.5 flex items-baseline justify-between gap-2 text-[12px] tabular-nums text-[var(--text-muted)]">
        <span>{frames || cleaning || (job.audioPhase && job.audioPhase !== job.phase ? t(`plugin.cut.exportTray.phase.${job.audioPhase}`) : '')}</span>
        <span className="shrink-0">{left}</span>
      </div>
      {stalled && <p role="status" className="mt-1 text-[12px] text-[var(--warn)]">{t('plugin.cut.exportTray.stalled')}</p>}
    </div>
  );
}

function JobLine({ job, cancelling, t }: { job: ExportJob; cancelling: boolean; t: (k: string) => string }) {
  const [whole, setWhole] = React.useState(false);
  if (cancelling) {
    return <p className="mt-0.5 text-[12px] text-[var(--text-faint)]">{t('plugin.cut.exportTray.cancelling')}</p>;
  }
  if (job.status === 'waiting') {
    return <p className="mt-0.5 text-[12px] text-[var(--text-faint)]">{t('plugin.cut.exportTray.queued')}</p>;
  }
  if (job.status === 'running') return <RunningLine job={job} t={t} />;
  if (job.status === 'done') {
    const took = job.startedAt && job.finishedAt ? formatDuration(job.finishedAt - job.startedAt) : '';
    /* a transparent export with nothing see-through: the file is fine, the element paints its own background */
    const opaque = job.alpha != null && !job.alpha.any;
    return (
      <>
        {opaque && <p className="mt-0.5 text-[12px] leading-snug text-[var(--warn)]">{t('plugin.cut.exportTray.notTransparent')}</p>}
        {job.draftsRefused ? <p className="mt-0.5 break-words text-[12px] leading-snug text-[var(--warn)]">{t('plugin.cut.exportTray.draftsRefused').replace('{folder}', job.draftsRefused)}</p> : null}
        <p className="mt-0.5 truncate text-[12px] text-[var(--text-faint)]" title={job.outputs.join('\n')}>
          {[job.outputs.length === 1 ? basenameOf(job.outputs[0]!) : t('plugin.cut.exportTray.files').replace('{n}', String(job.outputs.length)),
            job.bytes ? formatBytes(job.bytes) : '', took ? t('plugin.cut.exportTray.took').replace('{time}', took) : ''].filter(Boolean).join(' · ')}
        </p>
      </>
    );
  }
  if (job.status === 'cancelled') {
    return <p className="mt-0.5 text-[12px] text-[var(--text-faint)]">{t('plugin.cut.exportTray.cancelled')}</p>;
  }
  /* a long failure is cut to three lines: a click (or the pointer resting on it) shows all of it */
  const error = job.diskFull ? t('plugin.cut.exportTray.diskFull') : job.error || t('plugin.cut.exportTray.failed');
  return (
    <p
      role="button"
      tabIndex={0}
      aria-expanded={whole}
      title={whole ? undefined : error}
      onClick={() => { if (!window.getSelection()?.toString()) setWhole((w) => !w); }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setWhole((w) => !w); } }}
      className={`mt-0.5 cursor-pointer whitespace-pre-wrap break-words text-[12px] leading-snug text-[var(--err)] ${whole ? 'select-text' : 'line-clamp-3'}`}
    >
      {error}
    </p>
  );
}
