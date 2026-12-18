/**
 * Promptcut's home: one prompt to start from (words, footage, or both) under a serif headline, quick starts under it
 * (HomeStart); then the person's own videos (ProjectsView draws them), and under those the library of videos to copy
 * (HomeLibrary). The same composer handles files and words, including on a return visit.
 *
 * - Words (with or without footage): a project is made (named from the words), the footage brought into its assets,
 *   and the project opens on a new conversation whose first message is the words (as the home chat does).
 * - One clip can go straight to Auto cut. For a group, offer to make an editable first cut together.
 * - A library video: it plays in the platform's own player; "Copy this style" opens Make it like that with its link.
 */
import * as React from 'react';
import { ArrowUp, AudioLines, Clapperboard, Copy, Image as ImageIcon, Loader2, Mic, Play, Plus, Scissors, Upload, X } from 'lucide-react';
import { kindOf, fileKey, type Kind } from '@/lib/home-media';
import mark from './promptcut-mark.png';
import { api } from '@/api';
import { handOffEdit } from '@/lib/edit-request';
import { SettingsModal } from './settings/SettingsModal';
import { studioHost } from '@/lib/host';
import { openProject } from '@/lib/navigate';
import { VIDEO_LIBRARY as bundled } from '@/lib/video-library';
import { LITE_EDIT, projectNameOf, useFootageStart } from './DropStart';
import { CreativeLaunchDialog } from './HorizonCard';
import { ShortStyles } from './ShortStyles';
import { LaunchDialog } from './LaunchStart';
import { bringIn, ReelDialog } from './ReelStart';
import styles from './HomeStart.module.css';

type LibraryItem = { id: string; url: string; cover: string; length: string; title: string; embed?: string; via?: string; wide?: boolean };
type Library = { updated: string; categories: { name: string; items: LibraryItem[] }[] };

/* the library is kept on the website, so new videos show without an update; the copy in the app until it answers */
const LIBRARY_URL = 'https://promptcut.pro/library.json';
let fetched: Promise<Library | null> | null = null;
function useLibrary(): Library {
  const [library, setLibrary] = React.useState<Library>(bundled as unknown as Library);
  React.useEffect(() => {
    fetched ??= fetch(LIBRARY_URL, { signal: AbortSignal.timeout(6000) })
      .then((r) => (r.ok ? r.json() : null))
      .then((got: Library | null) => (got?.categories?.every((c) => Array.isArray(c.items)) ? got : null))
      .catch(() => null);
    let live = true;
    void fetched.then((got) => { if (live && got) setLibrary(got); });
    return () => { live = false; };
  }, []);
  return library;
}

/* a video to try Promptcut on without one of your own: Tarun talking about Promptcut (2½ minutes, ums and all), from the
   release server; fetched when asked (never in the background), kept for the rest of the session */
const SAMPLE_URL = 'https://promptcut-releases.tarat211.workers.dev/sample';
let sample: File | null = null;
async function getSample(signal: AbortSignal, progress: (percent: number | null) => void): Promise<File> {
  if (sample) return sample;
  const res = await fetch(SAMPLE_URL, { signal }).catch(() => null);
  if (!res?.ok || !res.body) throw new Error('The sample video could not be downloaded. Check your internet and try again.');
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const parts: BlobPart[] = [];
  let got = 0;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value as BlobPart);
    got += value.length;
    progress(total ? Math.min(99, Math.round((got / total) * 100)) : null);
  }
  signal.throwIfAborted();
  if (!got || (total && got < total && !res.headers.has('content-encoding'))) throw new Error('The sample download was incomplete. Try again.');
  sample = new File(parts, 'Promptcut sample.mp4', { type: 'video/mp4', lastModified: Date.now() });
  return sample;
}

const isVideo = (f: File) => kindOf(f) === 'video';
const KIND_LABEL: Record<Kind, string> = { video: 'Video', picture: 'Photo', sound: 'Audio' };
/** "2 videos, 1 photo, 1 audio file", in the order the kinds first appear. */
function countOf(files: File[]): string {
  const counts = new Map<Kind, number>();
  for (const f of files) { const k = kindOf(f); if (k) counts.set(k, (counts.get(k) ?? 0) + 1); }
  const word: Record<Kind, [string, string]> = { video: ['video', 'videos'], picture: ['photo', 'photos'], sound: ['audio file', 'audio files'] };
  return [...counts].map(([k, n]) => `${n} ${word[k][n === 1 ? 0 : 1]}`).join(', ');
}
const mmss = (seconds: number) => { const sec = Math.round(seconds); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); };
/** A project's name from what was asked: its first words, as the home chat names one. */
const nameFrom = (text: string) => text.replace(/\s+/g, ' ').trim().split(' ').slice(0, 6).join(' ').replace(/[^\p{L}\p{N} '&-]/gu, '').slice(0, 60) || 'New video';

export type HomeSelection = { files: File[]; busy: boolean; brief?: string };

/** Only read frames for visible attachments. Keep one small still per clip, never a row of live players. */
function TakePoster({ file }: { file: File }) {
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const [state, setState] = React.useState<'waiting' | 'ready' | 'failed'>('waiting');
  const [duration, setDuration] = React.useState('');
  React.useEffect(() => {
    const target = canvas.current!;
    let release: (() => void) | undefined;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      const video = document.createElement('video');
      const url = URL.createObjectURL(file);
      const fail = () => { setState('failed'); release?.(); };
      const timer = window.setTimeout(fail, 8000);
      release = () => {
        clearTimeout(timer);
        video.onloadedmetadata = video.onseeked = video.onerror = null;
        video.removeAttribute('src');
        video.load();
        URL.revokeObjectURL(url);
        release = undefined;
      };
      video.muted = true;
      video.playsInline = true;
      video.onloadedmetadata = () => {
        // Chromium can report loadeddata for a detached video before a frame is drawable.
        video.currentTime = video.duration > 0 ? Math.min(.4, video.duration / 3) : 0;
        if (Number.isFinite(video.duration)) setDuration(mmss(video.duration));
      };
      video.onseeked = () => {
        const ctx = target.getContext('2d');
        if (!ctx || !video.videoWidth || !video.videoHeight) { fail(); return; }
        const scale = Math.max(target.width / video.videoWidth, target.height / video.videoHeight);
        const w = video.videoWidth * scale, h = video.videoHeight * scale;
        try {
          ctx.drawImage(video, (target.width - w) / 2, (target.height - h) / 2, w, h);
          setState('ready');
        } catch { setState('failed'); }
        release?.();
      };
      video.onerror = fail;
      video.src = url;
    });
    observer.observe(target);
    return () => { observer.disconnect(); release?.(); };
  }, [file]);
  return <span className={styles.poster} data-poster={state}>
    <canvas width={144} height={96} ref={canvas} aria-hidden />
    {state !== 'ready' && <Clapperboard size={17} />}
    {duration && <time>{duration}</time>}
    <span className={styles.playTake}><Play size={14} fill="currentColor" /></span>
  </span>;
}

/** Runs `read` once the target scrolls into view. */
function whenSeen(target: Element, read: () => () => void) {
  let release: (() => void) | undefined;
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    release = read();
  });
  observer.observe(target);
  return () => { observer.disconnect(); release?.(); };
}

/** A photo as one small still: decoded at thumbnail size, drawn once, nothing large kept. */
function PhotoPoster({ file }: { file: File }) {
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const [state, setState] = React.useState<'waiting' | 'ready' | 'failed'>('waiting');
  React.useEffect(() => whenSeen(canvas.current!, () => {
    let live = true;
    const target = canvas.current!;
    void createImageBitmap(file, { resizeWidth: target.width * 2, resizeQuality: 'low' }).then(bitmap => {
      const ctx = target.getContext('2d');
      if (live && ctx && bitmap.width && bitmap.height) {
        const scale = Math.max(target.width / bitmap.width, target.height / bitmap.height);
        const w = bitmap.width * scale, h = bitmap.height * scale;
        ctx.drawImage(bitmap, (target.width - w) / 2, (target.height - h) / 2, w, h);
        setState('ready');
      } else if (live) setState('failed');
      bitmap.close();
    }, () => { if (live) setState('failed'); });
    return () => { live = false; };
  }), [file]);
  return <span className={styles.poster} data-poster={state} data-kind="picture">
    <canvas width={144} height={96} ref={canvas} aria-hidden />
    {state !== 'ready' && <ImageIcon size={17} />}
    <span className={styles.playTake}><ImageIcon size={14} /></span>
  </span>;
}

/** A recording or a track: an audio mark and its length, read from its header only. */
function SoundPoster({ file }: { file: File }) {
  const mark = React.useRef<HTMLSpanElement>(null);
  const [duration, setDuration] = React.useState('');
  React.useEffect(() => whenSeen(mark.current!, () => {
    const audio = document.createElement('audio');
    const url = URL.createObjectURL(file);
    audio.preload = 'metadata';
    const release = () => {
      audio.onloadedmetadata = audio.onerror = null;
      audio.removeAttribute('src');
      audio.load();
      URL.revokeObjectURL(url);
    };
    audio.onloadedmetadata = () => { if (Number.isFinite(audio.duration)) setDuration(mmss(audio.duration)); release(); };
    audio.onerror = release;
    audio.src = url;
    return release;
  }), [file]);
  return <span ref={mark} className={styles.poster} data-poster="ready" data-kind="sound">
    <AudioLines size={18} />
    {duration && <time>{duration}</time>}
    <span className={styles.playTake}><Play size={14} fill="currentColor" /></span>
  </span>;
}

function Poster({ file }: { file: File }) {
  const kind = kindOf(file);
  return kind === 'picture' ? <PhotoPoster file={file} /> : kind === 'sound' ? <SoundPoster file={file} /> : <TakePoster file={file} />;
}

function TakePreview({ file, close }: { file: File; close: () => void }) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = React.useState(false);
  const kind = kindOf(file) ?? 'video';
  React.useLayoutEffect(() => {
    const dialog = ref.current!;
    const media = dialog.querySelector<HTMLMediaElement | HTMLImageElement>('[data-preview-media]')!;
    const url = URL.createObjectURL(file);
    media.src = url;
    dialog.showModal();
    return () => {
      dialog.close();
      if (media instanceof HTMLMediaElement) { media.pause(); media.removeAttribute('src'); media.load(); }
      else media.removeAttribute('src');
      URL.revokeObjectURL(url);
    };
  }, [file]);
  return (
    <dialog ref={ref} className={styles.player} aria-label={file.name}
      onKeyDown={e => {
        if (e.key === 'Escape' && !document.fullscreenElement) { e.preventDefault(); e.stopPropagation(); close(); }
      }}
      onCancel={e => { e.preventDefault(); close(); }}
      onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <div className={styles.takePreview}>
        <header><span>{file.name}</span><button type="button" aria-label="Close preview" onClick={close}><X size={18} /></button></header>
        {kind === 'picture' ? <img data-preview-media="" alt={file.name} hidden={failed} onError={() => setFailed(true)} />
          : kind === 'sound' ? <div className={styles.soundPreview}><AudioLines size={34} aria-hidden />
            <audio data-preview-media="" controls preload="metadata" aria-label={file.name} hidden={failed} onError={() => setFailed(true)} /></div>
            : <video data-preview-media="" playsInline controls preload="auto" aria-label={file.name} hidden={failed} onError={() => setFailed(true)} />}
        {failed && <p role="status">Preview unavailable. You can still try importing this {kind === 'picture' ? 'photo' : kind === 'sound' ? 'audio file' : 'clip'}.</p>}
      </div>
    </dialog>
  );
}

function ConnectionHelp() {
  const host = studioHost?.agents;
  const [state, setState] = React.useState<'checking'|'ready'|'setup'|'unknown'>('checking');
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    if (!host) return;
    let active = true, version = 0;
    const show = (agents: Awaited<ReturnType<typeof host.list>>) => {
      if (!active) return;
      setState(agents.some(a => a.shown && a.status === 'ready' && !a.connectionIssue) ? 'ready'
        : agents.some(a=>a.shown && a.status === 'checking') ? 'checking' : 'setup');
    };
    const read = () => {
      const order = ++version;
      void host.list().then(agents => { if (order === version) show(agents); })
        .catch(()=>{ if (active && order === version) setState('unknown'); });
    };
    const off = host.onChange(agents => { version++; show(agents); });
    read();
    window.addEventListener('focus',read);
    return () => { active=false; off(); window.removeEventListener('focus',read); };
  }, [host,open]);
  if (!host) return null;
  return <>
    {(state === 'setup' || state === 'unknown') && <div className={styles.connection} data-home-connect="">
      <div><strong>{state === 'setup' ? 'Connect an AI to start editing' : 'Check your AI connection'}</strong>
        <span>Choose an account you already use. Your footage and draft stay here.</span></div>
      <button type="button" onClick={()=>setOpen(true)}>Connect AI</button>
    </div>}
    {open && <SettingsModal open section="agents" onClose={()=>setOpen(false)} />}
  </>;
}

export function HomeStart({ returning = false, onSelection }: { returning?: boolean; onSelection: (selection: HomeSelection) => void }) {
  const canEdit = Boolean(studioHost?.conversations?.startEdit);
  const { start: startCut, busy: cutBusy, error: cutError, clearError, openSaved, starter } = useFootageStart();
  const [text, setText] = React.useState('');
  const [files, setFiles] = React.useState<File[]>([]);
  const [oneClip, setOneClip] = React.useState(false);
  const [frame, setFrame] = React.useState('');
  const [lengthGoal, setLengthGoal] = React.useState('');
  React.useEffect(() => {
    if (files.length < 2) { setFrame(''); setLengthGoal(''); }
  }, [files.length]);
  const [preview, setPreview] = React.useState<File | null>(null);
  const [over, setOver] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [savedEdit, setSavedEdit] = React.useState<string | null>(null);
  /* a project made for an AI brief whose files did not all land: Start again finishes it, never a second project */
  const [partial, setPartial] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const draft = React.useRef<{ id: string; landed: Map<string, string> } | null>(null);
  /* a cut started: what went wrong with an earlier try goes */
  const cutFrom = async (videos: File[]) => {
    if (lock.current) return;
    lock.current = true;
    setError(null);
    try { if (await startCut(videos)) setFiles([]); }
    finally { lock.current = false; }
  };
  /* the footage opened in the editor as it is: on the timeline, nothing cut and no agent asked */
  const openFrom = async (videos: File[]) => {
    if (lock.current) return;
    lock.current = true;
    setError(null); setNotice(null);
    try { if (await startCut(videos, undefined, { open: true })) setFiles([]); }
    finally { lock.current = false; }
  };
  const [download, setDownload] = React.useState<AbortController | null>(null);
  React.useEffect(() => () => download?.abort(), [download]);
  /* no video of their own to hand: the sample, cut as a dropped one is */
  const trySample = async () => {
    if (lock.current) return;
    lock.current = true;
    setError(null);
    const controller = new AbortController();
    clearError();
    setDownload(controller);
    try {
      setBusy('Getting the sample video…');
      const file = await getSample(controller.signal, (percent) => setBusy(percent === null ? 'Getting the sample video…' : `Getting the sample video… ${percent}%`));
      controller.signal.throwIfAborted();
      setDownload(null);
      setBusy(null);
      await startCut([file]);
    } catch {
      if (!controller.signal.aborted) setError('The sample couldn’t be downloaded. Check your connection and try again.');
    } finally {
      setDownload(null);
      setBusy(null);
      lock.current = false;
    }
  };
  const [reel, setReel] = React.useState<{ link: string; files: File[] } | null>(null);
  const [launch, setLaunch] = React.useState<{ files: File[]; brief: string; pitch?: boolean } | null>(null);
  const shownBusy = busy ?? cutBusy;
  const working = Boolean(shownBusy);
  React.useLayoutEffect(() => { onSelection({ files, busy: working, brief: text }); }, [files, working, text, onSelection]);
  React.useLayoutEffect(() => () => onSelection({ files: [], busy: false }), [onSelection]);
  const filePicker = React.useRef<HTMLInputElement>(null);
  const cutPicker = React.useRef<HTMLInputElement>(null);
  const box = React.useRef<HTMLTextAreaElement>(null);
  const lock = React.useRef(false);

  const addFiles = (got: File[]) => {
    if (lock.current) return;
    clearError();
    setNotice(null);
    /* a Lite edit with its video: it goes on where Lite left it, as a drop on the cut does */
    if (got.some((f) => LITE_EDIT.test(f.name))) { cutFrom(got); return; }
    const usable = got.filter(f => kindOf(f));
    if (!usable.length) { setError(got.some((f) => f.size === 0) ? 'That file is empty.' : 'Add a video, photo or audio file.'); return; }
    const next = new Map(files.map(file => [fileKey(file), file]));
    for (const file of usable) if (!next.has(fileKey(file))) next.set(fileKey(file), file);
    const skipped = got.length - usable.length;
    setError(next.size > 20 ? 'Only the first 20 files were added. Remove one to make room.' :
      next.size === files.length ? 'That file is already attached.' :
        skipped ? `${skipped} ${skipped === 1 ? 'file was' : 'files were'} skipped. Add videos, photos or audio.` : null);
    if (files.length < 2 || usable.some(f => !isVideo(f))) setOneClip(false);
    setFiles([...next.values()].slice(0, 20));
    box.current?.focus();
  };
  const removeFile = (f: File) => {
    clearError(); setError(null); setNotice(null);
    setFiles(now => now.filter(n => n !== f));
    box.current?.focus();
  };
  /* nothing attached and nothing being finished: a later Start makes a fresh project */
  React.useEffect(() => { if (!files.length && !busy) { draft.current = null; setPartial(null); } }, [files.length, busy]);

  const videoCount = files.filter(isVideo).length;
  /* photos or audio attached: only an AI brief takes them; Auto cut stays for video alone */
  const mixed = videoCount < files.length;
  const multi = canEdit && files.length > 1;
  const together = multi && !text.trim() && (!oneClip || mixed) && videoCount > 0;
  /* photos and audio with no video: say what to make of them first */
  const needsBrief = !text.trim() && files.length > 0 && !videoCount;
  const submit = async () => {
    const said = text.trim();
    if (lock.current || (!said && !files.length)) return;
    if (needsBrief) { setError('Describe the video to make from these files.'); box.current?.focus(); return; }
    if (!said && !together) {
      if (mixed) { setError('Auto cut works on videos only. Describe your edit to use photos and audio too.'); return; }
      cutFrom(files); return;
    }
    const open = studioHost?.conversations?.startEdit;
    if (said.length > 80000) { setError('Shorten the request before sending it to chat.'); return; }
    if (!open) { setError('Open Promptcut to ask for an edit.'); return; }
    lock.current = true;
    setError(null); setNotice(null);
    clearError();
    const sending = files;
    try {
      if (!draft.current) {
        setBusy('Making the project…');
        const first = sending.find(isVideo) ?? sending[0];
        const project = await api.newProject(together && first ? projectNameOf(first) : nameFrom(said));
        draft.current = { id: project.id, landed: new Map() };
      }
      const made = draft.current;
      /* one file at a time, in order: what landed is known if the next one fails, and not brought in twice */
      const base = `projects/${encodeURIComponent(made.id)}`;
      for (const [i, file] of sending.entries()) {
        if (made.landed.has(fileKey(file))) continue;
        setBusy(`Bringing in ${file.name} (${i + 1}/${sending.length})…`);
        // eslint-disable-next-line no-await-in-loop
        const [path] = await bringIn(base, [file], 'assets');
        if (!path) throw new Error(`${file.name} could not be imported.`);
        made.landed.set(fileKey(file), path);
      }
      const names = sending.map(file => made.landed.get(fileKey(file))!);
      const request = together
        ? (mixed
          ? 'Make one editable first cut from my material. Look through the videos and photos and listen to the audio. Choose the strongest material for the story.'
          : 'Make one editable first cut from these clips. Look through all of them and listen to the audio. Choose the strongest material for the story.')
        : said;
      const direction = multi && videoCount > 0 && (!oneClip || mixed) ? [
        frame && 'Frame it for ' + frame + '.',
        lengthGoal && 'Aim for about ' + lengthGoal + '.',
      ].filter(Boolean).join(' ') : '';
      const brief = [request, direction, together &&
        'Put the first cut directly on my blank timeline so I can play it. Keep the clips editable. Give me a one-line summary.'].filter(Boolean).join(' ');
      const list = mixed
        ? `My files, in this order: ${sending.map((file, i) => `${JSON.stringify(names[i])} (${KIND_LABEL[kindOf(file)!].toLowerCase()})`).join(', ')}`
        : `My footage: ${names.map(name => JSON.stringify(name)).join(', ')}`;
      const message = names.length ? `${brief}\n\n${list}` : said;
      setBusy('Opening…');
      setPartial(null);
      if (!await handOffEdit(open, { projectId: made.id, message, firstSource: names[sending.findIndex(isVideo)] ?? names[0] })) {
        setSavedEdit(made.id);
        return;
      }
      draft.current = null;
      setSavedEdit(null);
      setText(''); setFiles([]);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      const made = draft.current;
      if (made && !made.landed.size) {
        /* nothing landed: no empty project left in the list */
        draft.current = null;
        setPartial(null);
        setError(reason);
        await api.deleteProject(made.id).catch(() => {});
      } else if (made) {
        setPartial(made.id);
        setError(`${reason} ${made.landed.size} of ${sending.length} files ${made.landed.size === 1 ? 'is' : 'are'} saved in the project. Press Start to bring in the rest, or open the project.`);
      } else setError(reason);
    } finally {
      setBusy(null);
      lock.current = false;
    }
  };

  const auto = !text.trim() && files.length > 0 && !together && !mixed;
  const action = together ? 'Make first cut' : auto ? (starter ? 'Auto cut' : 'Import') : 'Start';
  /* videos alone and nothing asked: they can be opened as they are, to edit by hand */
  const plain = Boolean(starter) && !text.trim() && videoCount > 0 && !mixed;
  const shownError = error ?? cutError;
  const openPitch = (files: File[], brief: string) => {
    /* Launch takes videos and one picture as the logo: what it leaves out stays here, and is said */
    const left = files.filter(f => kindOf(f) === 'sound').length + Math.max(0, files.filter(f => kindOf(f) === 'picture').length - 1);
    setNotice(left ? `Launch video uses your videos and one photo as the logo. The other ${left === 1 ? 'file stays' : `${left} files stay`} here.` : null);
    setLaunch({files, brief, pitch: true});
  };

  return (
    <div
      className={styles.home} data-home-start="" data-over={over || undefined} data-returning={returning || undefined}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); setOver(false); addFiles([...e.dataTransfer.files]); }}
    >
      <section className={styles.hero} aria-label="Start">
        <span className={styles.glow} aria-hidden />
        {returning ? <h1 className={styles.title}>What are we making <span>today?</span></h1> : (
          <div className={styles.lead}>
            <img className={styles.mark} src={mark} alt="" width={44} height={44} draggable={false} />
            <h1 className={styles.title}>Start your <span>first video</span></h1>
          </div>
        )}
        <div className={styles.start}>
        {canEdit && <ConnectionHelp />}
        <form className={styles.prompt} onSubmit={(e) => { e.preventDefault(); void submit(); }} data-busy={shownBusy ? '' : undefined}>
          {files.length ? (
            <div className={styles.files} data-home-files="">
              {files.map((f) => (
                <div key={fileKey(f)} className={styles.file} data-kind={kindOf(f)} data-first={auto && starter && files.length > 1 && files[0] === f || undefined}>
                  <button type="button" disabled={working} className={styles.previewTake} title={f.name}
                    aria-label={`Preview ${f.name}`} onClick={() => setPreview(f)}>
                    <Poster file={f} />
                    <span className={styles.fileText}>
                      <span className={styles.filename}>{f.name}</span>
                      <span className={styles.fileKind}>{KIND_LABEL[kindOf(f) ?? 'video']}</span>
                    </span>
                  </button>
                  {auto && starter && files.length > 1 && (
                    <button type="button" className={styles.mainClip} disabled={working}
                      aria-label={`Use ${f.name} for Auto cut`} aria-pressed={files[0] === f}
                      onClick={() => setFiles([f, ...files.filter(file => file !== f)])}>
                      <Scissors size={12} />{files[0] === f ? 'Main clip' : 'Set as main'}
                    </button>
                  )}
                  <button type="button" className={styles.remove} disabled={working} aria-label={`Remove ${f.name}`}
                    onClick={() => removeFile(f)}>
                    <X size={13} />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          {multi && videoCount > 0 && <div className={styles.draftOptions}>
          {multi && starter && !mixed && (
            <div role="group" className={styles.cutMode} aria-label="How to use your footage">
              <button type="button" disabled={working} aria-pressed={!oneClip} onClick={() => setOneClip(false)}>Edit together with AI</button>
              <button type="button" disabled={working || Boolean(text.trim())}
                title={text.trim() ? 'Clear your edit request to use Auto cut' : undefined}
                aria-pressed={oneClip} onClick={() => setOneClip(true)}>Auto cut one clip</button>
            </div>
          )}
          {(!oneClip || mixed) && <div className={styles.goals}>
            <select disabled={working} aria-label="Video format" value={frame} onChange={e => setFrame(e.target.value)}>
              <option value="">Auto format</option>
              <option value="vertical 9:16">Vertical 9:16</option>
              <option value="wide 16:9">Wide 16:9</option>
              <option value="square 1:1">Square 1:1</option>
            </select>
            <select disabled={working} aria-label="Target length" value={lengthGoal} onChange={e => setLengthGoal(e.target.value)}>
              <option value="">Auto length</option>
              {['15 seconds','30 seconds','1 minute','3 minutes','5 minutes','10 minutes'].map(t => <option key={t}>{t}</option>)}
            </select>
          </div>}
          </div>}
          <textarea
            ref={box} rows={2} value={text} disabled={Boolean(shownBusy)}
            placeholder={needsBrief ? 'Describe the video to make from these files…' : together || (multi && !oneClip) ? 'What’s the story? Leave this blank to let AI choose the best moments.' : files.length ? 'Describe your edit, or press Enter to ' + (starter ? 'auto cut' : 'import') + '…' : 'Drop footage, photos or audio here, or describe your edit…'}
            onChange={(e) => { setText(e.target.value); if (e.target.value.trim()) setOneClip(false); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }}
            aria-label="Describe your video"
          />
          <div className={styles.promptBar}>
            <button type="button" className={styles.attach} disabled={working} aria-label="Add footage" title="Add videos, photos or audio" onClick={() => filePicker.current?.click()}><Plus size={16} />Add footage</button>
            <span className={styles.promptNote} role="status">{shownBusy ?? (together ? (mixed ? `All ${files.length} files · ${countOf(files)}` : `All ${files.length} clips`) : auto && starter ? (files.length === 1 ? 'Cut this video' : 'Cut the main clip only') : files.length && text.trim() ? 'Edit with AI · ' + (mixed ? countOf(files) : files.length + (files.length === 1 ? ' clip' : ' clips')) : needsBrief ? `${countOf(files)} · describe your video` : files.length ? `${countOf(files)} added` : '')}</span>
            {download && busy ? <button type="button" className={styles.cancel} onClick={() => download.abort()}>Cancel</button> : null}
            {plain && !working ? <button type="button" className={styles.openPlain} data-open-plain=""
              title={files.length > 1 ? 'Open in the editor without cutting. The first clip goes on the timeline, the others in Media.' : 'Open in the editor without cutting'}
              onClick={() => void openFrom(files)}>Just open it</button> : null}
            <button type="submit" className={styles.send} aria-label={action} data-action={(auto || together) && !working || undefined} disabled={Boolean(shownBusy) || (!text.trim() && !files.length) || needsBrief}>
              {shownBusy ? <Loader2 size={16} className={styles.spin} /> : together ? <>{action}<ArrowUp size={15} /></> : auto ? <>{starter ? <Scissors size={14} /> : <Upload size={14} />}{action}</> : <ArrowUp size={16} strokeWidth={2.4} />}
            </button>
          </div>
          {auto && starter && files.length > 1 ? <p className={styles.hint}>Auto cut uses the main clip. The other clips stay in Media.</p> : null}
        </form>
        {savedEdit && <p role="alert" className={styles.error}>We couldn’t confirm that chat opened. Check the project before sending again.
          <button className={styles.recover} type="button" disabled={working} onClick={() => { openProject(savedEdit); setSavedEdit(null); draft.current = null; }}>Open project</button>
        </p>}
        {shownError ? <p className={styles.error} role="alert">{shownError}
          {!error && openSaved ? <button className={styles.recover} type="button" disabled={working} onClick={openSaved}>Open project</button> : null}
          {error && partial ? <button className={styles.recover} type="button" disabled={working} onClick={() => { openProject(partial); }}>Open project</button> : null}
        </p> : null}
        {notice ? <p className={styles.hint} role="status">{notice}</p> : null}
        <div className={styles.chips}>
          <button type="button" onClick={() => void trySample()} disabled={Boolean(shownBusy)} data-try-sample=""><Play size={14} /> Try a sample video</button>
          {starter && !files.length ? <button type="button" disabled={working} onClick={() => cutPicker.current?.click()}><Scissors size={14} /> Cut a talking head</button> : null}
          {canEdit ? <button type="button" disabled={working} onClick={() => setReel({ link: text.match(/https?:\/\/[^\s]+/i)?.[0] ?? '', files })}><Copy size={14} /> Copy video style</button> : null}
          {canEdit ? <button type="button" disabled={working} onClick={() => setLaunch({ files, brief: text })}><Clapperboard size={14} /> Launch video</button> : null}
          <button type="button" disabled={working} onClick={() => { setText(current => [current.trim(), 'Turn this podcast into three short clips with captions'].filter(Boolean).join('\n')); box.current?.focus(); }}><Mic size={14} /> Podcast clips</button>
        </div>
        </div>
        {preview && <TakePreview file={preview} close={() => setPreview(null)} />}
        <input ref={filePicker} type="file" accept="video/*,image/*,audio/*,.promptcut" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) addFiles(f); }} />
        <input ref={cutPicker} type="file" accept="video/*,.promptcut" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) cutFrom(f); }} />
      </section>
      {reel ? <ReelDialog initialBrief={text} initial={reel.files} initialLink={reel.link} onClose={() => setReel(null)} /> : null}
      {launch?.pitch ? <LaunchDialog initialBrief={launch.brief} initial={launch.files} onClose={() => setLaunch(null)} /> :
        launch ? <CreativeLaunchDialog initialBrief={launch.brief} initial={launch.files} pitch={openPitch} close={() => setLaunch(null)} /> : null}
    </div>
  );
}

function LibraryCover({ item }: { item: LibraryItem }) {
  const [missing, setMissing] = React.useState(false);
  return (
    <>
      <span className={styles.cover} data-missing={missing || undefined}>
        {missing ? <span className={styles.posterTitle}>{item.title}</span> :
          <img src={item.cover} alt="" loading="lazy" draggable={false} referrerPolicy="no-referrer" onError={() => setMissing(true)} />}
        {item.length ? <span className={styles.len}>{item.length}</span> : null}
        <span className={styles.play}><Play size={14} fill="currentColor" /></span>
      </span>
      <span className={styles.cardTitle}>{missing ? item.via || 'Video reference' : item.title}</span>
    </>
  );
}

// Keep the old gallery unmounted while Home features creator styles only.
const showVideoGallery = false;
export function HomeLibrary({ selection }: { selection: HomeSelection }) {
  if (!studioHost?.conversations?.startEdit) return null;
  return (
    <div className={`${styles.home} ${styles.below}`} data-home-library="" inert={selection.busy}>
      <ShortStyles initial={selection.files} initialBrief={selection.brief ?? ''} />
      {showVideoGallery && <VideoGallery selection={selection} />}
    </div>
  );
}

function VideoGallery({ selection }: { selection: HomeSelection }) {
  const library = useLibrary();
  const [reel, setReel] = React.useState<{ link: string; files: File[] } | null>(null);
  const [playing, setPlaying] = React.useState<LibraryItem | null>(null);
  /* every video in one grid, each once; the last tile, a link of their own, fills what the last row leaves */
  const items = library.categories.flatMap((c) => c.items).filter((it, i, all) => all.findIndex((o) => o.id === it.id) === i);
  const grid = React.useRef<HTMLDivElement>(null);
  const [cols, setCols] = React.useState(6);
  React.useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return undefined;
    const read = () => setCols(Math.max(1, getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length));
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, [items.length]);
  const [link, setLink] = React.useState('');
  const [linkError, setLinkError] = React.useState<string | null>(null);
  const copyLink = () => {
    const typed = link.trim();
    const got = /^https?:\/\//i.test(typed) ? typed : `https://${typed}`;
    if (!/^https?:\/\/[^\s/]+\.[^\s/]+\/?\S*$/i.test(got)) { setLinkError('Paste a link to a video, like an Instagram reel or a YouTube video.'); return; }
    setLinkError(null);
    setReel({ link: got, files: selection.files });
  };
  return (
    <>
        {(items.length > 0) && <section className={styles.library} aria-label="Copy a video you love" data-video-library="">
          <div className={styles.libHead}>
            <h2>Copy a video you love</h2>
          </div>
          <div className={styles.grid} ref={grid}>
            {items.map((it) => (
              <button key={it.id} type="button" className={styles.card} onClick={() => setPlaying(it)} data-library-item={it.id}>
                <LibraryCover key={it.cover} item={it} />
              </button>
            ))}
            <form className={styles.own} style={{ gridColumn: `span ${cols - (items.length % cols) || cols}` }} data-library-own=""
              onSubmit={(e) => { e.preventDefault(); copyLink(); }}>
              <span className={styles.ownBox}>
                <span className={styles.ownTitle}>Your own pick</span>
                <span className={styles.ownText}>Seen a video you want yours to look like? Paste its link.</span>
                <input type="text" inputMode="url" spellCheck={false} value={link} placeholder="instagram.com/reel/… or youtube.com/…" aria-label="Link to a video to copy"
                  onChange={(e) => { setLink(e.target.value); setLinkError(null); }} />
                {linkError ? <span className={styles.ownError} role="alert">{linkError}</span> : null}
                <button type="submit" disabled={!link.trim()}>Copy this style</button>
              </span>
            </form>
          </div>
        </section>}

      {playing ? (
        <LibraryPlayer
          item={playing}
          onClose={() => setPlaying(null)}
          onCopy={() => { const link = playing.url; setPlaying(null); setReel({ link, files: selection.files }); }}
        />
      ) : null}
      {reel ? <ReelDialog initialBrief={selection.brief} initial={reel.files} initialLink={reel.link} onClose={() => setReel(null)} /> : null}
    </>
  );
}

/** A library video in its platform's own player, beside the way to copy it. */
function LibraryPlayer({ item, onClose, onCopy }: { item: LibraryItem; onClose: () => void; onCopy: () => void }) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  React.useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const embed = item.embed ?? (/pinterest\./.test(item.url) ? `https://assets.pinterest.com/ext/embed.html?id=${encodeURIComponent(item.id)}` : null);
  return (
    <dialog
      ref={dialog} className={styles.player} aria-label={item.title}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className={styles.playerBody}>
        <div className={styles.frame} data-wide={item.wide || undefined}>
          {embed ? <iframe src={embed} title={item.title} scrolling="no" allow="autoplay; fullscreen; encrypted-media" referrerPolicy="origin" /> : <img src={item.cover} alt="" referrerPolicy="no-referrer" />}
        </div>
        <div className={styles.side}>
          <button type="button" className={styles.close} aria-label="Close" onClick={onClose}><X size={16} /></button>
          <h3>{item.title}</h3>
          {item.length ? <p className={styles.meta}>{item.length}</p> : null}
          <p className={styles.about}>Use this video as a reference for pacing and style. Add your own clips next.</p>
          <button type="button" className={styles.copy} onClick={onCopy}>Copy this style</button>
        </div>
      </div>
    </dialog>
  );
}
