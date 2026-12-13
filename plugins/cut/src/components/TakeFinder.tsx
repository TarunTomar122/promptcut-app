import React from 'react';
import { ShotPicker } from './ShotPicker';
import { shotWindow } from '../lib/shot-selection';
import { ScriptCut, emptyScript, type ScriptNote, type ScriptState } from './ScriptCut';
import { cutawayLayout } from 'promptcut/kernel/cutaway-layout';
import { coverProblem, coversAt, type Excerpt, type Stage } from '../lib/excerpts';
import type { Line, Phrase, ScriptMatch } from '../lib/script-match';
import { clearScriptSessions, findScriptSession, sameLine, sameLines, saveScriptSession, updateCut,
  type Decision, type FileId, type ScriptSession } from '../lib/script-session';
import { ArrowDown, ArrowUp, Check, ChevronLeft, Film, Loader2, MessageSquarePlus, Pause, Play, AudioLines, Plus, Search, X } from 'lucide-react';
import { chat, type MediaSources, type ProjectFile } from 'promptcut/studio';
import { useVideoPlayback } from 'promptcut/studio/react';
import { readLines, type SpeechProgress as Progress } from '../lib/read-lines';
import styles from './TakeFinder.module.css';

type Results = {
  files: { file: string; status: string; lines: Phrase[] }[];
  groups: { confidence: 'likely' | 'unsure'; lines: Line[] }[];
};
const name = (path: string) => path.split('/').at(-1);
const clock = (ms: number) => Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0') + '.' + Math.floor(ms / 100) % 10;
const range = (line: Line) => clock(line.start) + '–' + clock(line.end);
const identity = (f: ProjectFile): FileId => ({ path: f.path, size: f.size, mtimeMs: f.mtimeMs });
type Session = ScriptSession<Results, ScriptMatch>;
type Rebuild = { lines: Line[]; notes: ScriptNote[]; choices: Decision[] };
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

// The main player's audio remains the clock. The insert is always silent, even
// on its first frame and when switching between files during Play all.
function PreviewCutaway({ main, sources, file, cut, origin, stage, shape }: {
  main: React.RefObject<HTMLVideoElement | null>; sources: MediaSources; file: ProjectFile;
  cut: NonNullable<Excerpt['cutaway']>; origin: number; stage?: Stage; shape?: Stage;
}) {
  const ref = React.useRef<HTMLVideoElement>(null);
  const image = React.useRef<HTMLImageElement>(null);
  const playback = useVideoPlayback(file, sources);
  const [failed, setFailed] = React.useState(false);
  React.useLayoutEffect(() => {
    const audio = main.current, cover = ref.current ?? image.current;
    if (!audio || !cover) return;
    let raf = 0, started = false;
    const tick = () => {
      cancelAnimationFrame(raf);
      const elapsed = audio.currentTime * 1000 - origin - cut.offset;
      const visible = elapsed >= 0 && elapsed < cut.end - cut.start;
      if (cover instanceof HTMLImageElement) {
        cover.style.visibility = visible ? 'visible' : 'hidden';
        if (!audio.paused) raf = requestAnimationFrame(tick);
        return;
      }
      const wanted = (cut.start + Math.max(0, elapsed)) / 1000;
      if (cover.readyState >= 1 && !cover.seeking && elapsed < cut.end - cut.start &&
          Math.abs(cover.currentTime - wanted) > (audio.paused ? .025 : .1)) cover.currentTime = wanted;
      cover.style.visibility = visible && cover.readyState >= 2 ? 'visible' : 'hidden';
      if (visible && !audio.paused && !audio.seeking) {
        if (!started) {
          started = true;
          void cover.play().catch(e => { if (e.name !== 'AbortError') setFailed(true); });
        }
      } else if (started) { started = false; cover.pause(); }
      if (!audio.paused) raf = requestAnimationFrame(tick);
    };
    const events = ['play', 'pause', 'seeked', 'loadedmetadata', 'loadeddata'];
    for (const el of [audio, cover]) for (const event of events) el.addEventListener(event, tick);
    tick();
    return () => {
      for (const el of [audio, cover]) for (const event of events) el.removeEventListener(event, tick);
      cancelAnimationFrame(raf);
      if (cover instanceof HTMLVideoElement) cover.pause();
    };
  }, [cut, origin, playback.src, main]);
  if (failed || playback.failed) return <small className={styles.coverError}>Cutaway preview unavailable</small>;
  const box = stage && shape && cutawayLayout(stage, shape, cut).box;
  const placement = box && stage ? {
    left: box.x / stage.w * 100 + '%', top: box.y / stage.h * 100 + '%',
    width: box.w / stage.w * 100 + '%', height: box.h / stage.h * 100 + '%', borderRadius: '2.55% / 4.5%',
  } : {};
  if (file.kind === 'image') return <img ref={image} data-cutaway-preview="" alt="" src={playback.src}
    style={{ position:'absolute', inset:0, width:'100%', height:'100%', visibility:'hidden', background:'black',
      objectFit:cut.fill ? 'cover' : 'contain', ...placement }} onError={() => setFailed(true)}/>;
  return playback.src ? <video ref={ref} data-cutaway-preview="" muted playsInline preload="auto" src={playback.src}
    style={{ visibility: 'hidden', background: 'black', objectFit:cut.fill ? 'cover' : 'contain', ...placement }} onError={playback.onError}/> : null;
}

function Listen({ file, line, sources, preview, advance, cancel, overlays, stage }: {
  file: ProjectFile; line: Excerpt; sources: MediaSources; overlays?: { file: ProjectFile; cut: NonNullable<Excerpt['cutaway']>; shape?: Stage }[]; stage?: Stage;
  preview: boolean; advance: () => void; cancel: () => void;
}) {
  const ref = React.useRef<HTMLVideoElement>(null);
  const playback = useVideoPlayback(file, sources);
  const callbacks = React.useRef({ advance, cancel });
  callbacks.current = { advance, cancel };
  const [playing, setPlaying] = React.useState(false);
  const [error, setError] = React.useState(false);
  React.useLayoutEffect(() => {
    const video = ref.current;
    if (playback.failed) callbacks.current.cancel();
    if (!video) return;
    let raf = 0, done = false;
    const stop = () => { video.pause(); cancelAnimationFrame(raf); };
    const finish = () => {
      if (done) return;
      done = true;
      stop();
      if (preview) callbacks.current.advance();
    };
    const check = () => {
      if (video.currentTime * 1000 >= line.end) finish();
      else if (!video.paused) raf = requestAnimationFrame(check);
    };
    video.onplay = () => { done = false; setPlaying(true); check(); };
    video.onended = finish;
    video.onpause = () => { setPlaying(false); cancelAnimationFrame(raf); };
    const ready = () => {
      if (done) return;
      video.currentTime = line.start / 1000;
      if (preview) void video.play().catch(e => {
        if (done || e.name === 'AbortError') return;
        setError(true);
        callbacks.current.cancel();
      });
    };
    if (video.readyState >= 1) ready();
    else video.onloadedmetadata = ready;
    const hide = () => { if (document.hidden) { stop(); callbacks.current.cancel(); } };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', stop);
    return () => {
      done = true;
      video.onpause = video.onplay = video.onloadedmetadata = video.onended = null;
      stop();
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', stop);
    };
  }, [line.file, line.start, line.end, playback.src, playback.failed, preview]);
  const toggle = () => {
    const video = ref.current;
    if (!video) return;
    if (preview) { cancel(); return; }
    if (!video.paused) { video.pause(); return; }
    setError(false);
    if (video.currentTime * 1000 >= line.end - 20 || video.currentTime * 1000 < line.start) video.currentTime = line.start / 1000;
    void video.play().catch(e => { if (e.name !== 'AbortError') setError(true); });
  };
  return <button className={styles.player} onClick={toggle} disabled={!playback.src || playback.failed}
    aria-label={playing ? 'Pause excerpt' : 'Play excerpt'}>
    <div className={styles.frame} data-cut-frame={stage ? stage.w + 'x' + stage.h : undefined}
      style={stage ? { aspectRatio: stage.w / stage.h, width: 'min(100cqw, ' + (stage.w / stage.h * 100) + 'cqh)', height: 'auto' } : undefined}>
    {playback.src && <video playsInline ref={ref} src={playback.src} preload="auto" onError={playback.onError} />}
    {file.kind === 'audio' && !overlays?.length && <AudioLines size={54} color="white" aria-hidden="true"/>}
    {overlays?.map(({ file, cut, shape }) => <PreviewCutaway key={JSON.stringify(cut)} main={ref} file={file} sources={sources} cut={cut} origin={line.start} stage={stage} shape={shape}/>)}
    </div>
    <span>{playback.failed || error ? 'Preview unavailable' : playback.preparing ? 'Preparing preview…' : playing ? <Pause size={16}/> : <Play size={16}/>}</span>
  </button>;
}

interface Props {
  projectId: string;
  files: ProjectFile[];
  sources: MediaSources;
  close: () => void;
  inClip: boolean;
  afterCue?: number;
  stage?: Stage;
  photos?: ProjectFile[];
  insert: (lines: Excerpt[], append: boolean) => Promise<boolean>;
}

export function TakeFinder({ projectId, files, sources, close, inClip, afterCue, insert, photos, stage }: Props) {
  const modal = React.useRef<HTMLDialogElement>(null);
  const active = React.useRef<AbortController | null>(null);
  const adding = React.useRef(false);
  const [chosen, choose] = React.useState(() => new Set(files.slice(0, 200).map(f => f.path)));
  const [progress, setProgress] = React.useState<Progress | null>(null);
  const [error, setError] = React.useState('');
  const [results, setResults] = React.useState<Results | null>(null);
  const [scriptMode, setScriptMode] = React.useState(false);
  const [scriptState, setScriptState] = React.useState<ScriptState>(emptyScript);
  // The cut as the script last built it, and the choices it came from: tells hand edits apart from script changes.
  const [built, setBuilt] = React.useState<Line[] | null>(null);
  const [builtChoices, setBuiltChoices] = React.useState<Decision[] | null>(null);
  const [rebuild, setRebuild] = React.useState<Rebuild | null>(null);
  const [readFiles, setReadFiles] = React.useState<FileId[]>([]);
  const [resume, setResume] = React.useState<Session | null>(() => findScriptSession<Results, ScriptMatch>(projectId, files.map(identity)));
  const forget = React.useRef(false);
  const inserted = React.useRef(false);
  const [notes, setNotes] = React.useState<ScriptNote[]>([]);
  const [script, writeScript] = React.useState('');
  const [takes, setTakes] = React.useState(false);
  const destination = inClip || afterCue != null;
  const [append, setAppend] = React.useState(false);
  const [picking, pickShot] = React.useState(false);
  const footage = React.useMemo(() => [...files.filter(f=>f.kind==='video'), ...(photos ?? [])],[files,photos]);
  const [excluded, exclude] = React.useState<Set<Excerpt>>(() => new Set());
  const [sequence, setSequence] = React.useState<Excerpt[]>([]);
  const [previewIndex, previewAt] = React.useState<number | null>(null);
  const preview = previewIndex != null;
  const [arrange, setArrange] = React.useState(false);
  const [discard, setDiscard] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [picked, select] = React.useState<Line | null>(null);
  const [working, setWorking] = React.useState(false);
  const [limit, setLimit] = React.useState(100);
  React.useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => { active.current?.abort(); dialog.close(); };
  }, []);
  // Keep the script work in memory (never on disk) for this project and these exact recordings.
  const keep = React.useRef(() => {});
  keep.current = () => {
    if (forget.current || !results || !readFiles.length) return;
    const done = inserted.current;
    saveScriptSession<Results, ScriptMatch>({ projectId, files: readFiles, results, match: scriptState.match, script,
      choices: scriptState.choices, explicit: scriptState.explicit, active: scriptState.active,
      cut: done ? [] : sequence, built: done ? null : built, builtChoices: done ? null : builtChoices, notes: done ? [] : notes });
  };
  React.useEffect(() => () => keep.current(), []);
  const restore = (s: Session, data: Results) => {
    choose(new Set(s.files.map(f => f.path)));
    setQuery(''); setTakes(false); setResults(data); setReadFiles(s.files);
    writeScript(s.script);
    setScriptState(s.match ? { match: s.match, choices: s.choices, active: s.active, explicit: s.explicit } : { ...emptyScript, explicit: s.explicit });
    setSequence(s.cut); setBuilt(s.built); setBuiltChoices(s.builtChoices); setNotes(s.notes as ScriptNote[]);
    select(s.cut[0] ?? null); setLimit(Math.max(100, s.cut.length));
    if (s.cut.length) setArrange(true); else if (s.script.trim()) setScriptMode(true);
    setResume(null);
  };
  const startFresh = () => { clearScriptSessions(projectId); setResume(null); };
  const start = async (session?: Session) => {
    const read = session ? files.filter(f => session.files.some(s => s.path === f.path)) : files.filter(f => chosen.has(f.path));
    if (active.current || !read.length) return;
    const controller = active.current = new AbortController();
    setError('');
    setProgress({ file: '', message: '' });
    try {
      const data = await readLines<Results>(projectId, { files: read.map(f => f.path) }, controller.signal, setProgress);
      if (controller.signal.aborted) return;
      if (session) { restore(session, data); return; }
      setQuery(''); setLimit(100); select(null); setTakes(false); setResults(data); setReadFiles(read.map(identity));
      setScriptState(emptyScript); setBuilt(null); setBuiltChoices(null); setNotes([]);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Couldn’t read the recordings.');
    } finally {
      if (active.current === controller) { active.current = null; setProgress(null); }
    }
  };
  const groups = React.useMemo(() => {
    if (!results) return [];
    if (arrange) return [{ label: 'In this order', lines: sequence }];
    const q = norm(query);
    const matches = (l: Phrase) => !q || norm(l.text).includes(q);
    // Preserve the other options even if only one version matches the search.
    if (takes) return results.groups.flatMap((g, i) => g.lines.some(matches)
      ? [{ label: 'Take group ' + (i + 1) + (g.confidence === 'unsure' ? ' · Check wording' : ''), lines: g.lines }] : []);
    return results.files.flatMap(f => {
      const lines = f.lines.filter(matches).map(l => ({ ...l, file: f.file }));
      return lines.length ? [{ label: f.file, lines }] : [];
    });
  }, [query, results, takes, arrange, sequence]);
  const shown = groups.flatMap(g => g.lines);
  const selected: Excerpt | null = (previewIndex != null ? sequence[previewIndex] : null) ?? (picked && shown.includes(picked) ? picked : (takes && !arrange && norm(query) ? shown.find(l => norm(l.text).includes(norm(query))) : shown[0])) ?? null;
  const same = (l: Line) => l.file === selected?.file && l.start === selected.start && l.end === selected.end;
  const included = sequence.some(same);
  // A full sentence and one of its clauses can be listed in different tabs.
  const overlaps = !included && !arrange && selected && sequence.some(l =>
    l.file === selected.file && Math.min(l.end, selected.end) - Math.max(l.start, selected.start) > 0);
  const chosenLines = React.useMemo(() => sequence.map(l => excluded.has(l) ? { ...l, cutaway: undefined } : l), [sequence, excluded]);
  const duration = sequence.reduce((n, l) => n + l.end - l.start, 0);
  const move = (i: number, by: number) => {
    previewAt(null);
    const next = [...sequence];
    const [item] = next.splice(i, 1);
    if (by) { next.splice(i + by, 0, item!); select(item!); }
    if (!by) setNotes(old => old.map(n => n.take === item ? { ...n, take: null } : n));
    if (!next.length) { setArrange(false); setQuery(''); setNotes([]); }
    setSequence(next);
  };
  const file = files.find(f => f.path === selected?.file);
  const family = new Set((sequence.length ? sequence : selected ? [selected] : []).map(l => files.find(f => f.path === l.file)?.kind));
  const narration = family.size === 1 && family.has('audio') && !chosenLines.some(l => l.cutaway?.voice);
  const mixed = !narration && family.has('audio');
  const pictured = chosenLines.filter(l => l.cutaway?.voice).length;
  const bareVoices = chosenLines.filter(l => !l.cutaway?.voice && files.some(f => f.path === l.file && f.kind === 'audio')).length;
  const issue = coverProblem(chosenLines, path => files.some(f => f.path === path && f.kind === 'video'));
  const overlays = !issue && arrange && selected ? coversAt(chosenLines, sequence.indexOf(selected)).flatMap(cut => {
    const file = files.find(f => f.path === cut.file) ?? photos?.find(f => f.path === cut.file);
    return file ? [{ file, cut, shape: cut.shape }] : [];
  }) : [];
  const unavailable = results?.files.filter(f => f.status === 'unavailable') ?? [];
  const silent = results?.files.filter(f => f.status === 'silent' || f.status === 'no-audio') ?? [];
  const dismiss = () => { previewAt(null); if (picking) { pickShot(false); return; } if (rebuild) { setRebuild(null); return; } if (!adding.current) { if (scriptMode) setScriptMode(false); else if (sequence.length || script.trim()) setDiscard(true); else close(); } };
  const add = async () => {
    if (!selected || !file || adding.current || issue) return;
    previewAt(null);
    adding.current = true;
    setError(''); setWorking(true);
    try {
      if (await insert(sequence.length ? chosenLines : [selected], append && destination && !narration)) { inserted.current = true; close(); }
      else setError('Couldn’t insert this line. Check that the destination track is unlocked.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Couldn’t insert this line. Check the current edit and try again.'); }
    finally { adding.current = false; setWorking(false); }
  };
  const cutState = !sequence.length ? 'none' : built && sameLines(sequence, built) ? 'built' : built ? 'edited' : 'picked';
  const reviewScript = (lines: Line[], next: ScriptNote[], choices: Decision[], force = false) => {
    const plan = force ? { lines, kept: false } : updateCut(sequence, built, builtChoices, choices, lines);
    if ('conflict' in plan) { setRebuild({ lines, notes: next, choices }); return; }
    previewAt(null); setRebuild(null);
    setNotes(next); setBuilt(lines); setBuiltChoices(choices);
    // A second review of the same script must not discard shots selected by hand.
    const available = sequence.slice();
    const reviewed = plan.lines.map(line => {
      const i = available.findIndex(l => sameLine(l,line));
      return i < 0 ? { ...line } : available.splice(i,1)[0]!;
    });
    setSequence(reviewed); select(reviewed[0] ?? null); setLimit(Math.max(100, reviewed.length));
    setArrange(true); setScriptMode(false);
  };
  const reworded = (l: Line) => notes.some(n => n.take && sameLine(n.take, l));
  const ask = () => {
    if (!file || !selected || !chat.ask) return;
    close();
    const describe = (l: Excerpt) => JSON.stringify(l.file) + ' (' + l.start / 1000 + '–' + l.end / 1000 + ' source seconds), ' + JSON.stringify(l.text)
      + (l.cutaway ? ' + muted cutaway ' + JSON.stringify(l.cutaway.file) + ' (' + l.cutaway.start/1000 + '–' + l.cutaway.end/1000
        + ' source seconds), ' + Math.abs(l.cutaway.offset)/1000 + (l.cutaway.offset < 0 ? 's before this clip begins' : 's into this clip') : '');
    const text = arrange
      ? 'Use these excerpts in order, keeping each one editable:\n' + chosenLines.map((line, i) => (i + 1) + '. ' + describe(line)).join('\n')
      : 'Use this take from ' + describe(selected);
    const context = arrange && notes.length ? '\n\nScript decisions (keep the recorded wording and leave skipped lines out)\n' +
      notes.map(n => n.take ? 'Line ' + n.index + ' · Script ' + JSON.stringify(n.expected) + ' → recording ' + JSON.stringify(n.take.text)
        : 'Skipped line ' + n.index + ' · ' + JSON.stringify(n.expected)).join('\n') : '';
    chat.ask({ text: text + context, refs: [], send: false });
  };
  let offset = 0;
  return <dialog ref={modal} role="dialog" aria-label="Find a line" className={styles.modal} data-take-finder=""
    onCancel={e => { e.preventDefault(); if (rebuild) setRebuild(null); else if (discard) setDiscard(false); else dismiss(); }} onKeyDown={e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (rebuild) setRebuild(null); else if (discard) setDiscard(false); else dismiss(); }
    }}>
    {picking ? <header>
      <button onClick={()=>pickShot(false)}><ChevronLeft size={16}/>Back to cut</button>
      <h2>Choose a shot · Line {sequence.indexOf(selected!)+1}</h2>
    </header> : <header>
      {scriptMode && !rebuild && <button aria-label={sequence.length ? 'Back to your cut' : 'Back to lines'} onClick={() => setScriptMode(false)}><ChevronLeft size={18}/></button>}
      {results && !scriptMode && !sequence.length && !discard && <button type="button" aria-label="Choose recordings" onClick={() => { setError(''); setResults(null); }} disabled={working}><ChevronLeft size={18}/></button>}
      <h2>{scriptMode ? 'Match your script' : 'Find a line'}</h2>
      {results && (!sequence.length || scriptState.match) && !scriptMode && !discard && <button className={styles.cut} disabled={working}
        onClick={() => { previewAt(null); setScriptMode(true); }}>{scriptState.match ? 'Script matches' : 'Match script'}</button>}
      {sequence.length > 0 && !discard && !scriptMode && <button className={styles.cut} aria-pressed={arrange} disabled={working}
        onClick={() => { previewAt(null); setArrange(!arrange); setLimit(100); }}>
        {arrange ? 'Find more lines' : 'Arrange · ' + sequence.length + ' · ' + clock(duration)}
      </button>}
      {!discard && <button type="button" aria-label="Close" disabled={working} onClick={dismiss}><X size={18}/></button>}
    </header>}
    {error && <div role="alert" className={styles.error}>{error}</div>}
    {picking && selected && file ? <ShotPicker project={projectId} files={footage} text={selected.text}
      window={shotWindow(chosenLines,sequence.indexOf(selected),path=>files.some(f=>f.path===path && f.kind==='video'))}
      preview={(video,shot)=><Listen file={file} line={selected} sources={sources} stage={stage}
        overlays={[{file:video,cut:shot,shape:shot.shape}]}
        preview={false} advance={()=>{}} cancel={()=>{}}/>}
      apply={shot=>{
        const replacement = {...selected,cutaway:shot};
        setSequence(sequence.map(l=>l===selected?replacement:l));
        if (excluded.has(selected)) exclude(new Set([...excluded].filter(l=>l!==selected)));
        select(replacement); pickShot(false);
      }}/> : rebuild ? <div className={styles.setup} role="alert" data-script-rebuild="">
      <strong>Rebuild your cut from the script?</strong>
      <p>{cutState === 'picked'
        ? 'Your cut has lines you picked by hand. Rebuilding replaces them with the script’s takes, in script order.'
        : 'You changed the cut by hand, and a take you just chose has no place in it. Rebuilding puts every chosen take back in script order and drops your reordering, removals and added lines.'}</p>
      <div className={styles.actions}>
        <button onClick={() => reviewScript(rebuild.lines, rebuild.notes, rebuild.choices, true)}>Rebuild in script order</button>
        <button autoFocus className={styles.primary} onClick={() => setRebuild(null)}>Keep my cut</button>
      </div>
    </div> : discard ? <div className={styles.setup} role="alert">
      <strong>Close without inserting?</strong>
      <p>You can continue in Find a line while this project is open.</p>
      <div className={styles.actions}>
        <button onClick={() => { forget.current = true; startFresh(); close(); }}>Discard and close</button>
        <button onClick={close}>Close</button>
        <button autoFocus className={styles.primary} onClick={() => setDiscard(false)}>Keep choosing</button>
      </div>
    </div> : !results ? <div className={styles.setup}>
      {progress ? <div className={styles.loading}>
        <Loader2 size={24} className="motion-safe:animate-spin"/>
        <strong role="status">Listening on this device</strong>
        <span>{name(progress.file)} {progress.message}</span>
        <button onClick={() => active.current?.abort()}>Stop</button>
      </div> : <>
        {resume && <div className={styles.resume} data-script-resume="">
          <div>
            <strong>Carry on where you left off</strong>
            <small>{[resume.script.trim() && 'Script · ' + (resume.match?.passages.length ?? resume.script.split(/\n+/).filter(l => l.trim()).length) + ' lines',
              resume.explicit.length && resume.explicit.length + ' choices',
              resume.cut.length && 'cut of ' + resume.cut.length,
              resume.files.length + (resume.files.length === 1 ? ' recording' : ' recordings')].filter(Boolean).join(' · ')}</small>
            {!resume.results && <small>Reads the recordings again first.</small>}
          </div>
          <div className={styles.actions}>
            <button onClick={startFresh}>Start fresh</button>
            <button className={styles.primary} onClick={() => { if (resume.results) restore(resume, resume.results); else void start(resume); }}>Continue</button>
          </div>
        </div>}
        <p>Find a line, compare takes or match a whole script to your recordings. Speech is processed on this device.</p>
        <div className={styles.choice}><b>{chosen.size} of {files.length} selected</b>
          <button onClick={() => choose(chosen.size ? new Set() : new Set(files.slice(0, 200).map(f => f.path)))}>{chosen.size ? 'Clear' : files.length > 200 ? 'Select first 200' : 'Select all'}</button></div>
        <div className={styles.files}>
          {files.map(f => <label key={f.path} title={f.path}>
            <input type="checkbox" checked={chosen.has(f.path)} disabled={chosen.size >= 200 && !chosen.has(f.path)}
              onChange={() => { const set = new Set(chosen); if (set.has(f.path)) set.delete(f.path); else set.add(f.path); choose(set); }}/>
            {f.kind === 'audio' ? <AudioLines size={15}/> : <Film size={15}/>}<span>{name(f.path)}</span>{f.durationMs ? <small>{clock(f.durationMs)}</small> : null}
          </label>)}
        </div>
        <button className={styles.primary} onClick={() => void start()} disabled={!chosen.size}>Read recordings</button>
      </>}
    </div> : scriptMode ? <ScriptCut files={results.files} script={script} write={writeScript} state={scriptState} update={setScriptState}
      hint={cutState === 'built' ? 'Your cut updates to these choices.'
        : cutState === 'edited' ? 'Your edited cut keeps its order: changed takes swap in place, skipped lines drop out.'
        : cutState === 'picked' ? 'You’ll be asked before this replaces the lines you picked by hand.' : undefined}
      back={() => setScriptMode(false)} review={(lines, next, choices) => reviewScript(lines, next, choices)} player={line => {
        const recording = files.find(f => f.path === line.file);
        return recording && <Listen key={JSON.stringify([line.file,line.start,line.end])} line={line} file={recording}
          sources={sources} preview={false} cancel={() => {}} advance={() => {}}/>;
      }}/> : <div className={styles.review}>
      <div className={styles.browse}>
        {arrange ? <div className={styles.order}>
          <strong>Your cut · {clock(duration)}</strong>
          <p>{pictured && !bareVoices ? 'Each voiceover has a matching video. Picture and sound stay editable on separate tracks.'
            : mixed
            ? 'Voiceovers go on a separate audio track. Add a picture over each voiceover to avoid a black screen.'
            : narration ? 'Add these lines together as a voiceover without moving your video.'
            : 'Insert these lines together on the main track or add them to a chat draft.'}</p>
          <div className={styles.orderActions}>
          <button className={styles.cut} disabled={working} onClick={() => { select(sequence[0]!); previewAt(preview ? null : 0); }}>
            {preview ? <><Pause size={14}/>Stop preview · {previewIndex + 1}/{sequence.length}</> : <><Play size={14}/>Play all lines</>}
          </button>
          </div>
        </div> : <><label className={styles.search}><Search size={15}/><input autoFocus type="search" placeholder="Search what you said" aria-label="Search what you said"
          value={query} onChange={e => { setQuery(e.target.value); select(null); setLimit(100); }} /></label>
        <div className={styles.tabs}>
          <button aria-pressed={!takes} onClick={() => { setTakes(false); setLimit(100); }}>All lines</button>
          <button aria-pressed={takes} disabled={!results.groups.length} onClick={() => { setTakes(true); setLimit(100); }}>Alternate takes · {results.groups.length}</button>
        </div></>}
        <div className={styles.list} key={arrange ? 'cut' : String(takes) + query}>
          {issue && <p role="alert">{issue}</p>}
          {arrange && notes.length > 0 && <details className={styles.coverage} data-script-notes="">
            <summary>{notes.filter(n => !n.take).length} skipped · {notes.filter(n => n.take).length} with different wording</summary>
            {notes.map(n => <p key={n.index} data-note={n.take ? 'reworded' : 'skipped'}>
              <strong>Line {n.index} · {n.take ? 'Different wording' : 'Skipped · not in the cut'}</strong>
              <span>Script “{n.expected}”</span>{n.take && <span>Using “{n.take.text}”</span>}
            </p>)}
            {scriptState.match && <button className={styles.cut} onClick={() => { previewAt(null); setScriptMode(true); }}>Change takes in script matches</button>}
          </details>}
          {!arrange && unavailable.length > 0 && <p role="alert">Couldn’t read {unavailable.map(f => name(f.file)).join(', ')}. Check the files and speech model in Settings.</p>}
          {!arrange && silent.length > 0 && <details><summary>No speech detected · {silent.length}</summary>{silent.map(f => <p key={f.file}>{name(f.file)}</p>)}</details>}
          {groups.map(g => {
            const lines = g.lines.slice(0, Math.max(0, limit - offset));
            offset += g.lines.length;
            return lines.length ? <section key={g.label}>
              <h3 title={g.label}>{takes || arrange ? g.label : name(g.label)}</h3>
              {lines.map((l: Excerpt, i) => <div key={i} className={styles.row}>
                <button disabled={working} aria-pressed={selected === l} onClick={() => { previewAt(null); select(l); }}>
                  <small>{arrange && (i + 1) + '. '}{(takes || arrange) && name(l.file) + ' · '}{range(l)}{arrange && reworded(l) && <em className={styles.flag}> · Different wording</em>}{l.cutaway && !excluded.has(l) && (l.cutaway.voice ? ' · With video' : l.cutaway.offset < 0 ? ' · B-roll over join' : ' · B-roll')}</small>{l.text}
                </button>
                {arrange && <div className={styles.moves}>
                  <button disabled={!i || working} aria-label={'Move line ' + (i+1) + ' earlier'} onClick={() => move(i, -1)}><ArrowUp size={14}/></button>
                  <button disabled={i === sequence.length-1 || working} aria-label={'Move line ' + (i+1) + ' later'} onClick={() => move(i, 1)}><ArrowDown size={14}/></button>
                  <button disabled={working} aria-label={'Remove line ' + (i+1)} onClick={() => move(i, 0)}><X size={14}/></button>
                </div>}
              </div>)}
            </section> : null;
          })}
          {shown.length > limit && <button onClick={() => setLimit(limit + 100)}>Show more lines</button>}
          {shown.length === 0 && <p>{query ? 'No matching lines. Try a shorter phrase.' : 'No spoken lines to show.'}</p>}
        </div>
      </div>
      <div className={styles.detail}>
        {selected && file ? <>
          <Listen key={JSON.stringify([selected.file, selected.start, selected.end])} line={selected} file={file} sources={sources}
            stage={overlays.length ? stage : undefined} overlays={overlays}
            preview={preview} cancel={() => previewAt(null)} advance={() => {
              if (previewIndex == null) return;
              const next = sequence[previewIndex + 1];
              select(next ?? selected);
              previewAt(next ? previewIndex + 1 : null);
            }}/>
          <small title={file.path}>{name(file.path)} · {range(selected)}</small>
          <p>{selected.text}</p>
          {overlaps && <small role="status">Part of this line is in your cut. Adding it will repeat those words.</small>}
          {narration && !arrange && !sequence.length && <small>Adds a voiceover at the playhead. Your picture stays in place.</small>}
          {arrange && footage.length>0 && <button className={styles.cut} disabled={working} onClick={()=>{
            previewAt(null); select(selected); setError(''); pickShot(true);
          }}><Film size={15}/>{selected.cutaway ? 'Change shot' : file.kind==='audio' ? 'Choose video for voiceover' : 'Add B-roll to line'}</button>}
          {selected.cutaway && <label className={styles.include} title={selected.cutaway.file}>
            <input type="checkbox" checked={!excluded.has(selected)} disabled={working} onChange={e => {
              const next = new Set(excluded);
              if (e.target.checked) next.delete(selected); else next.add(selected);
              exclude(next);
            }}/>{selected.cutaway.voice ? 'Voiceover picture' : 'B-roll'} · {name(selected.cutaway.file)} · {((selected.cutaway.end - selected.cutaway.start) / 1000).toFixed(1)}s
            {selected.cutaway.offset < 0 && ' · starts ' + (-selected.cutaway.offset / 1000) + 's before this line'}
          </label>}
          {selected.cutaway && !excluded.has(selected) && stage && (() => {
            const shot=selected.cutaway, shape=shot.shape;
            if (!shape || Math.abs(shape.w/shape.h - stage.w/stage.h) <= .01 * stage.w/stage.h) return null;
            return <label className={styles.include}>
              <input type="checkbox" checked={!!shot.fill} disabled={working} onChange={e => {
                previewAt(null);
                const next = { ...selected, cutaway:{...shot,fill:e.target.checked || undefined} };
                setSequence(sequence.map(line => line === selected ? next : line)); select(next);
              }}/>Fill frame · crop edges
            </label>;
          })()}
          {destination && !narration && <div className={styles.tabs}>
            <button disabled={working} aria-pressed={!append} onClick={() => setAppend(false)}>{afterCue != null ? 'After caption · ' + clock(afterCue) : inClip ? 'Split at playhead' : 'At playhead'}</button>
            <button disabled={working} aria-pressed={append} onClick={() => setAppend(true)}>Add at end</button>
          </div>}
          <div className={styles.actions}>
            {!arrange && <button disabled={working || included} onClick={() => setSequence([...sequence, selected])}>
              {included ? <><Check size={15}/>In your cut</> : <><Plus size={15}/>{sequence.length ? 'Add line' : 'Build a cut'}</>}
            </button>}
            {chat.ask && (arrange || !sequence.length) && <button disabled={working} onClick={ask}><MessageSquarePlus size={15}/>Add to chat</button>}
            <button disabled={working || !!issue} className={styles.primary} onClick={() => void add()}>{working ? <Loader2 size={15} className="motion-safe:animate-spin"/> : <Plus size={15}/>}{narration ? 'Add voiceover' : append && destination ? 'Insert at end' : afterCue != null ? 'Insert after caption' : arrange ? 'Insert cut at playhead' : sequence.length ? 'Insert ' + sequence.length + (sequence.length === 1 ? ' line' : ' lines') : 'Insert at playhead'}</button>
          </div>
        </> : <span>Choose a line to hear it in the original recording.</span>}
      </div>
    </div>}
  </dialog>;
}
