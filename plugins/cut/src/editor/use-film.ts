/**
 * The film being edited: film.html as the server last wrote it, plus the edits made here since, already applied.
 *
 * An edit shows at once: it is applied here with the server's own code (server/ops.mjs), the picture is told, and the
 * edit is sent to be written, one request at a time, each against the revision the last one produced. When the
 * server answers that the film moved on without it (the agent removed the clip), the film here becomes the server's;
 * so it does when the folder's film, once every edit here is written, is not the one here (the agent wrote it a moment
 * before, and the server applied the edit on top). A film.html that cannot be read (the agent is halfway through
 * writing it, or wrote it wrong) is `broken`: the film here stays as it last was, and edits wait for it to be whole.
 *
 * Undo and redo are edits too, worked out by clip id from the film before and after (`inverse`), so undoing a move
 * puts that clip back without putting back what the agent changed meanwhile.
 *
 * A project need not have a film (src/project-folder.mjs). While it has none yet (`noFilmYet`: film.html was not there
 * as the project opened, and has not been since), the film here is an empty one, edited as any: the first edit written
 * starts the film (the server writes film.html). One that goes missing once it was there is waited for, as a film that
 * does not read is.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { alike, applyOps, DEFAULT_STAGE, EditError, FILM, filmApi, filmHead } from '@promptcut/film/page';
import { type Film, type Op, type ProjectFilm } from '@promptcut/film/page';
import { historyOps, inverse } from './undo';
import { styleOnly } from './style-only';
import { copyFilm, sameJson } from './film-json';
import { dropStep, historyWrites, moveStep, nextStep, pushStep, type Steps } from './steps';
import { ApiError, pluginApi, projectEvents } from 'promptcut/studio';
import { soundAfterEdit, soundEnabled } from '../lib/auto-sound';
import { startWork } from '../lib/auto-run';

export type FilmState = { value: Film; rev: string; autoSound?: boolean };

/** The film of a project with none yet: empty, at the stage's first size (plugins/film/lib/film-doc.mjs DEFAULT_STAGE). */
export const emptyFilm = (): Film => ({ stage: { ...DEFAULT_STAGE }, tracks: [] });
type FilmCandidate = FilmState & { head?: string; before: FilmState | null };

/**
 * One edit a person made here, undoable: what undoes it, what makes it again, and what to call it in the history.
 * `outside`: an edit of another file than film.html (a subtitle's times, in its transcript), undone and made again by
 * its own calls, which resolve to null or why they could not; its `undo` and `redo` are empty, unless the edit changed
 * film.html too (a layer pasted into a page of its own): then the other file is undone or made again first, and
 * film.html only once it is.
 */
export type Step = { undo: Op[]; redo: Op[]; label: string; at: number; outside?: OutsideStep };
export type OutsideStep = { undo: () => Promise<string | null>; redo: () => Promise<string | null> };

/**
 * The film of a project, editable. With `presentOnDraw` the workbench calls `present` once the candidate has drawn.
 * `onChange` then receives `presented` along with the committed film.
 */
export function useFilm(projectId: string, initial: FilmState | null, onChange: (value: Film, kind: 'edit' | 'server', head?: string, presented?: boolean) => void, onRead: (latest: ProjectFilm) => void, { presentOnDraw = false, editUnavailable = 'film.html cannot be read right now.', noFilmYet = () => false, saveFailed = 'That change could not be saved.' }: { presentOnDraw?: boolean; editUnavailable?: string; noFilmYet?: () => boolean;
  /** said when a write did not reach Studio at all (the browser's own words for that, `TypeError: Failed to fetch`, are never shown) */
  saveFailed?: string } = {}) {
  const noneYet = useRef(noFilmYet);
  noneYet.current = noFilmYet;
  const [state, setState] = useState<FilmState | null>(presentOnDraw ? null : initial);
  const [candidate, setCandidate] = useState<FilmCandidate | null>(null);
  const candidateRef = useRef(candidate);
  const requestLatest = useRef<((reload: boolean) => void) | null>(null);
  const refresh = useCallback(() => requestLatest.current?.(true), []);
  const reconcile = useCallback(() => requestLatest.current?.(false), []);
  const [error, setError] = useState<string | null>(null);
  /** The last unreadable revision, with diagnostics for the viewer's details. */
  const [broken, setBroken] = useState<{ rev: string; problems: string[] } | null>(null);
  const brokenRev = useRef<string | null>(null);
  /** edits applied here and not yet written */
  const pending = useRef(0);
  /* an edit is being written (the top bar says Saving, then Saved) */
  const [writing, setWriting] = useState(false);
  const [steps, setStepsState] = useState<Steps<Step>>({ done: [], undone: [] });
  /* the steps as they are now, ahead of the render: an undo pressed right after an edit (a nudge written the moment
     before it) undoes that edit, not the one before */
  const stepsRef = useRef(steps);
  const setSteps = useCallback((next: (s: Steps<Step>) => Steps<Step>) => {
    stepsRef.current = next(stepsRef.current);
    setStepsState(stepsRef.current);
  }, []);
  const ref = useRef(state);
  const queue = useRef(Promise.resolve());
  // Only fail readers that were waiting on a refused write. A later explicit
  // export can use the recovered timeline after the editor has reviewed it.
  const failedWrites = useRef(0);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [history] = useState(() => historyWrites(setHistoryBusy, error => setError(error instanceof Error ? error.message : String(error))));
  const settled = useCallback(async () => {
    let ok = true;
    do {
      if (!await history.settled()) ok = false;
      await queue.current;
    } while (history.busy() || pending.current);
    return ok;
  }, [history]);
  const changed = useRef(onChange);
  changed.current = onChange;
  const read = useRef(onRead);
  read.current = onRead;
  const prepare = useCallback((next: FilmCandidate | null) => {
    candidateRef.current = next;
    setCandidate(next);
  }, []);
  useEffect(() => {
    if (!initial || ref.current || candidateRef.current || brokenRev.current) return;
    if (presentOnDraw) prepare({ ...initial, before: null });
    else { ref.current = initial; setState(initial); }
  }, [initial, prepare, presentOnDraw]);

  /** The preview has drawn this exact revision. Commit the edit and its picture in the same render. */
  const present = useCallback((next: FilmCandidate) => {
    if (candidateRef.current !== next || next.before !== ref.current || pending.current) return false;
    prepare(null);
    const current = { value: next.value, rev: next.rev, autoSound: next.autoSound };
    ref.current = current;
    setState(current);
    changed.current(current.value, 'server', next.head, true);
    return true;
  }, [prepare]);

  /** Accept a disk snapshot only while it still belongs to this view and no newer edit superseded it. */
  const fromServer = useCallback(async ({ signal, accept = () => true, force = false, recover, reload = false }: { signal?: AbortSignal; accept?: () => boolean; force?: boolean; recover?: FilmState; reload?: boolean } = {}) => {
    const read0 = await filmApi.film(projectId, signal);
    if (!accept()) return 'stale';
    read.current(read0);
    /* no film yet: an empty one, which the first edit written starts */
    const latest = read0.filmMissing && noneYet.current() ? { ...read0, value: emptyFilm(), doc: emptyFilm() } : read0;
    if ((latest.filmMissing && !noneYet.current()) || !latest.doc || !latest.value) {
      prepare(null);
      brokenRev.current = latest.rev;
      setBroken(latest.filmMissing ? null : { rev: latest.rev, problems: latest.problems });
      return 'broken';
    }
    if (!force && !candidateRef.current && !brokenRev.current && latest.rev === ref.current?.rev) return 'current';
    if (!force && latest.rev === candidateRef.current?.rev) return 'current';
    if (brokenRev.current) { brokenRev.current = null; setBroken(null); setError(null); }
    const next = { value: latest.value, rev: latest.rev, autoSound: soundEnabled(latest.text) };
    /* a timeline with nothing on it has no picture to keep in step with: the new film shows on it at once (a first
       edit of a dozen new videos is long to draw), the preview drawing it after */
    const shownEmpty = Boolean(ref.current) && ref.current!.value.tracks.every((track) => !track.clips.length);
    /* nor has one whose clips only changed their style (a look put on): changed in place in the picture, at once (not
       when the picture asked to be loaded again: it could not change in place) */
    const restyled = !reload && Boolean(ref.current) && !candidateRef.current && styleOnly(ref.current!.value, next.value);
    if (presentOnDraw && !recover && !shownEmpty && !restyled) {
      prepare({ ...next, head: filmHead(latest.text), before: ref.current });
      return 'current';
    }
    /* Returning to the old revision after a failed save isn't an outside edit. A genuinely
       different revision still gets the conflict UI. */
    const local = recover && (next.rev === recover.rev || alike(next.value, ref.current?.value));
    prepare(null);
    ref.current = next;
    setState(next);
    changed.current(next.value, local ? 'edit' : 'server', filmHead(latest.text));
    return 'current';
  }, [projectId, prepare, presentOnDraw]);

  // Compare settled revisions. File notifications also fire on manual levels, Undo,
  // captions and our own mix. A pending check belongs only to the edit that queued it.
  const lastAudioCheck = useRef<FilmState | null>(null);
  const sound = useRef<ReturnType<typeof soundAfterEdit>>(null);
  const checkSound = useCallback((saved: FilmState) => {
    const previous = lastAudioCheck.current;
    if (previous?.rev !== saved.rev) {
      lastAudioCheck.current = saved;
      sound.current = saved.autoSound && previous
        ? soundAfterEdit(previous.value, saved.value, saved.rev, sound.current, () =>
          pluginApi('autocut').post(`projects/${encodeURIComponent(projectId)}/live-sound`, { revision: saved.rev }))
        : null;
    }
    return sound.current?.revision === saved.rev ? sound.current : null;
  }, [projectId]);
  const settledRev = writing ? null : state?.rev;
  useEffect(() => {
    const saved = ref.current;
    if (!saved || !settledRev || saved.rev !== settledRev) return;
    const check = checkSound(saved);
    if (!check?.pending) return;
    // During the idle delay make the upcoming automatic change visible.
    // The server reports actual measurements and provides a separate Undo.
    const notice = startWork(projectId, 'Auto Mix', 'Checking sound after your edit', { now: true });
    const timer = setTimeout(() => {
      notice.end();
      if (pending.current || history.busy() || brokenRev.current || (candidateRef.current ?? ref.current)?.rev !== settledRev) return;
      void check.finish().catch(() => {});
    }, 1750);
    return () => { clearTimeout(timer); notice.end(); };
  }, [checkSound, history, projectId, settledRev]);

  const savedRevision = useCallback(async () => {
    const before = failedWrites.current;
    if (!await settled()) throw new Error('The timeline could not be restored. Review the edit before exporting.');
    if (failedWrites.current !== before) throw new Error('The edit could not be saved. Check the timeline before exporting.');
    // The first film is already saved while its initial picture is drawing.
    // Once a preview exists, keep exporting that revision until the next is shown.
    const saved = ref.current;
    if (!saved) return candidateRef.current?.rev;
    // An export pressed before the idle timer runs still needs the new duck
    // timing. Use only the revision returned by this edit's own check.
    return checkSound(saved)?.finish() ?? saved.rev;
  }, [checkSound, settled]);
  /* One refresh at a time. A transient read failure must not lose the folder's only change event. A read started
     before another change or an optimistic edit is rechecked after it, instead of painting an older timeline. */
  useEffect(() => {
    const life = new AbortController();
    let wanted: { rev?: string; force: boolean; reload?: boolean } | null = null;
    let reading = false, failures = 0;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const sync = async () => {
      if (reading || retry || !wanted || life.signal.aborted) return;
      reading = true;
      try {
        await queue.current;
        if (life.signal.aborted || pending.current) return;
        const job = wanted;
        wanted = null;
        if (!job.force && job.rev && job.rev === ref.current?.rev && !brokenRev.current && !candidateRef.current) return;
        const before = ref.current;
        try {
          const result = await fromServer({
            signal: AbortSignal.any([life.signal, AbortSignal.timeout(8000)]), force: job.force, reload: job.reload,
            accept: () => !life.signal.aborted && !wanted && !pending.current && ref.current === before,
          });
          if (result === 'stale') wanted ??= job;
          failures = 0;
        } catch (error) {
          if (life.signal.aborted || wanted || (error instanceof ApiError && [401, 404, 410].includes(error.status))) return;
          if (failures < 4) {
            wanted = job;
            retry = setTimeout(() => { retry = null; void sync(); }, 250 * 2 ** failures++);
          }
        }
      } finally {
        reading = false;
        if (wanted) void sync();
      }
    };
    const request = (rev?: string, force = false, reload = false) => {
      wanted = { rev, force: force || Boolean(wanted?.force), reload: reload || Boolean(wanted?.reload) };
      failures = 0;
      if (retry) { clearTimeout(retry); retry = null; }
      void sync();
    };
    requestLatest.current = (reload) => request(undefined, reload, reload);
    const stop = projectEvents(projectId, (event) => {
      const film = event.type === 'followed' && (event.file == null || event.file === FILM);
      /* gone once it was there: waited for (one never there is none yet: noFilmYet) */
      if (film && event.missing) { if (!noneYet.current()) brokenRev.current ??= 'missing'; request(); }
      else if (film) request(event.rev, !event.rev);
      /* The stream's initial project snapshot comes after the watcher is attached. Catch a write between the
         first HTTP read and that attachment, and recheck when a temporarily missing file is reported. */
      else if (event.type === 'project') request();
      else if (event.type === 'plugin' && event.plugin === 'autocut') {
        const data = event.data as { type?: string; token?: string; label?: string } | null;
        if (data?.type !== 'edit-step' || typeof data.token !== 'string') return;
        const token = data.token;
        const take = async (direction: 'undo' | 'redo') => {
          /* said on the timeline should it take a moment (a long film written back) */
          const work = startWork(projectId, direction === 'undo' ? 'Undoing' : 'Redoing', data.label ?? 'Auto Cut');
          try { await pluginApi('autocut').post(`projects/${encodeURIComponent(projectId)}/history-step`, { token, direction }); }
          finally { work.end(); }
          request(undefined, true);
          return null;
        };
        setSteps((s) => pushStep(s, {
          undo: [], redo: [], label: data.label ?? 'Auto Cut', at: Date.now(), outside: { undo: () => take('undo'), redo: () => take('redo') },
        }));
        request(undefined, true);
      }
    });
    const visible = () => { if (document.visibilityState === 'visible') request(); };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('focus', visible);
    return () => {
      requestLatest.current = null;
      life.abort();
      if (retry) clearTimeout(retry);
      stop();
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('focus', visible);
    };
  }, [projectId, fromServer, setSteps]);

  /**
   * Apply `ops` here at once, then write them. Resolves once written: null, or why it was not (the film here is then
   * the folder's again). Resolves at once with the reason when the film here refuses them.
   */
  /* `quiet`: the caller says why it was refused itself (the inspector, beside its field), so `error` is not set.
     `one`: the step an undo or redo takes, moved to the other list once applied here */
  const run = useCallback((ops: Op[], record: 'do' | 'undo' | 'redo' = 'do', label = 'plugin.cut.history.stepEdit', quiet = false, one?: Step, outside?: OutsideStep): Promise<string | null> => {
    if (record === 'do' && history.busy()) return Promise.resolve('Wait for Undo or Redo to finish saving.');
    const current = ref.current;
    if (!current || !ops.length) return Promise.resolve(null);
    /* Keep the last good film and pause edits while its source is being updated or cannot be read. */
    if (brokenRev.current) {
      if (!quiet) setError(editUnavailable);
      return Promise.resolve(editUnavailable);
    }
    let after: Film;
    try { after = applyOps(copyFilm(current.value), ops) as Film; }
    catch (e) {
      const why = e instanceof EditError ? e.message : String(e);
      if (!quiet) setError(why);
      return Promise.resolve(why);
    }
    prepare(null);
    const before = current.value;
    const next = { ...current, value: after };
    ref.current = next;
    setState(next);
    setError(null);
    changed.current(after, 'edit');
    pending.current += 1;
    setWriting(true);
    const step: Step = { undo: inverse(before, after, ops), redo: historyOps(before, ops), label, at: Date.now(), ...(outside ? { outside } : {}) };
    setSteps((s) => (record === 'do' ? pushStep(s, step) : one ? moveStep(s, one, record) : s));
    const written = queue.current.then(async (): Promise<string | null> => {
      let done;
      try {
        done = await filmApi.edit(projectId, ref.current?.rev ?? null, ops, record === 'undo');
        if (typeof done?.rev !== 'string' || !done.value) throw new Error('Studio did not return the saved film.');
      } catch (e) {
        pending.current -= 1;
        if (!pending.current) setWriting(false);
        const why = e instanceof ApiError ? e.message : saveFailed;
        const recovered = pending.current ? 'stale' : await fromServer({
          signal: AbortSignal.timeout(8000), accept: () => !pending.current, force: true, recover: current,
        }).catch(() => 'failed');
        /* A disconnected response can follow a completed edit. Keep its history and captions
           only if a fresh read confirms a new revision and the entire planned film. */
        const saved = ref.current;
        if (recovered === 'current' && !pending.current && saved && saved.rev !== current.rev && alike(saved.value, after)) return null;
        if (record === 'do') setSteps((s) => ({ ...s, done: s.done.filter((x) => x !== step) }));
        if ((recovered === 'broken' || recovered === 'failed') && !pending.current) {
          /* the folder's film cannot be read: back to the film as it was before this edit (the note on the film says
             why, so it is not said again) */
          ref.current = current;
          setState(current);
          changed.current(current.value, 'edit');
          if (recovered === 'broken') {
            if (one && record !== 'do') setSteps((s) => moveStep(s, one, record === 'undo' ? 'redo' : 'undo'));
            if (!quiet) setError(editUnavailable);
            return editUnavailable;
          }
        }
        if (!quiet) setError(why);
        return why;
      }
      pending.current -= 1;
      if (!pending.current) setWriting(false);
      // History restores an exact revision. A new mix here would erase the redo stack.
      if (record !== 'do') {
        lastAudioCheck.current = { value: done.value, rev: done.rev };
        sound.current = null;
      }
      const here = ref.current;
      if (!here) return null;
      /* Every edit here written: the folder's film is the truth (another write came in under this one). */
      const theirs = pending.current === 0 ? done.value : null;
      if (theirs && (done.rebased || !sameJson(theirs, here.value))) {
        const next = { value: theirs, rev: done.rev, autoSound: soundEnabled(done.text) };
        const head = filmHead(done.text);
        if (presentOnDraw) prepare({ ...next, head, before: here });
        else {
          ref.current = next;
          setState(next);
          changed.current(theirs, 'server', head);
        }
      } else {
        ref.current = { ...here, rev: done.rev, autoSound: soundEnabled(done.text) };
        setState(ref.current);
      }
      return null;
    });
    queue.current = written.then(why => { if (why) failedWrites.current++; }, () => { failedWrites.current++; });
    return written;
  }, [projectId, fromServer, prepare, setSteps, editUnavailable, presentOnDraw, history]);

  /* a step of another file: moved between the lists at once, its call made in turn with the film's writes; one that
     cannot be undone now (a later change is in the way) goes back where it was, and says why. Resolves once made: true,
     or false when it could not be */
  const runOutside = useCallback((step: Step, kind: 'undo' | 'redo'): Promise<boolean> => {
    setError(null);
    setSteps((s) => moveStep(s, step, kind));
    const written = queue.current.then(async () => {
      const why = await step.outside![kind]().catch((e: unknown) => String(e instanceof Error ? e.message : e));
      if (why) {
        /* not made: said why, and the step stays where it was (to be undone once what was in the way is) */
        setError(why);
        setSteps((s) => moveStep(s, step, kind === 'undo' ? 'redo' : 'undo'));
      }
      return !why;
    });
    queue.current = written.then(() => {}, () => {});
    return written;
  }, [setSteps]);
  /** A step with captions changes them first. If the film refuses the write,
   * restore the captions before another step or an export can begin. */
  const step = useCallback(async (one: Step, kind: 'undo' | 'redo'): Promise<boolean> => {
    const ops = kind === 'undo' ? one.undo : one.redo;
    if (ops.length && brokenRev.current) { setError(editUnavailable); return false; }
    if (one.outside) {
      if (!await runOutside(one, kind)) return false;
      if (!ops.length) return true;
      const why = await run(ops, kind);
      if (!why) return true;
      const reverse = kind === 'undo' ? 'redo' : 'undo';
      const back = await one.outside[reverse]().catch((e: unknown) => String(e instanceof Error ? e.message : e));
      if (back) setError(`${why} ${back}`);
      setSteps((s) => moveStep(s, one, reverse));
      return false;
    }
    if (!ops.length) { setSteps((s) => moveStep(s, one, kind)); return true; }
    const before = ref.current;
    const why = await run(ops, kind, undefined, false, one);
    if (why && why !== editUnavailable) {
      // A temporary write failure can leave the film exactly as it was.
      // Keep that step retryable. An invalid operation never moved lists.
      const unchanged = before && before.rev === ref.current?.rev;
      setSteps(s => unchanged && (kind === 'undo' ? s.undone : s.done).includes(one)
        ? moveStep(s, one, kind === 'undo' ? 'redo' : 'undo')
        : dropStep(s, one));
    }
    return !why;
  }, [run, runOutside, setSteps, editUnavailable]);
  const turn = useCallback((kind: 'undo' | 'redo') => {
    history.submit(async () => {
      const one = nextStep(stepsRef.current, kind);
      return one ? step(one, kind) : true;
    });
  }, [history, step]);
  const undo = useCallback(() => turn('undo'), [turn]);
  const redo = useCallback(() => turn('redo'), [turn]);
  /** Undo or redo until `done` steps are done (the edit history's rows: click one to go back or forward to it), one
      step after another, each once the one before is taken (a step of another file waits for its write) */
  const rollbackTo = useCallback((done: number) => {
    history.submit(async () => {
      let { done: d, undone: u } = stepsRef.current;
      const order: Array<[Step, 'undo' | 'redo']> = [];
      while (d.length > done && d.length) { const one = d[d.length - 1]!; order.push([one, 'undo']); u = [...u, one]; d = d.slice(0, -1); }
      while (d.length < done && u.length) { const one = u[u.length - 1]!; order.push([one, 'redo']); d = [...d, one]; u = u.slice(0, -1); }
      for (const [one, kind] of order) if (!await step(one, kind)) return false;
      return true;
    });
  }, [history, step]);
  /** `outside`: another file this edit changed too, made already; one undo takes both back (see Step). */
  const edit = useCallback((ops: Op[], label?: string, quiet?: boolean, outside?: OutsideStep) => run(ops, 'do', label, quiet, undefined, outside), [run]);
  /** An edit of another file, made already: kept as a step, so ⌘Z undoes it in turn with the film's. */
  const record = useCallback((label: string, outside: OutsideStep) => {
    setSteps((s) => pushStep(s, { undo: [], redo: [], label, at: Date.now(), outside }));
  }, [setSteps]);
  /** The film was replaced as a whole (an earlier version put back): the edits made before are not undone into it. */
  const forget = useCallback(() => setSteps(() => ({ done: [], undone: [] })), [setSteps]);

  return {
    film: state?.value ?? null, rev: state?.rev ?? null, candidate, present, refresh, reconcile, savedRevision, error, broken, saving: writing || historyBusy, historyPending: history.busy, edit, record, undo, redo, rollbackTo, forget, steps,
    canUndo: steps.done.length > 0, canRedo: steps.undone.length > 0, settled: async () => { await settled(); },
  };
}
