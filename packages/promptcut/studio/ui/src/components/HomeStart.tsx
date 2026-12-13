/**
 * Promptcut's home: one prompt to start from (words, footage, or both) under a serif headline, quick starts under it
 * (HomeStart); then the person's own videos (ProjectsView draws them), and under those the library of videos to copy
 * (HomeLibrary). The first time, with no video yet, the start is the page's own: the beaver and "Start your first
 * video" at the left over the prompt, and beside the prompt a place to drop footage. Once there are videos it is a
 * short centred line over the prompt, so they come up into view.
 *
 * - Words (with or without footage): a project is made (named from the words), the footage brought into its assets,
 *   and the project opens on a new conversation whose first message is the words (as the home chat does).
 * - Footage alone: the cut starts as on a drop (DropStart's useFootageStart).
 * - A library video: it plays in the platform's own player; "Copy this style" opens Make it like that with its link.
 */
import * as React from 'react';
import { ArrowUp, Clapperboard, Copy, Loader2, Mic, Paperclip, Play, Plus, Scissors, Upload, X } from 'lucide-react';
import mark from './promptcut-mark.png';
import { api } from '@/api';
import { handOffEdit } from '@/lib/edit-request';
import { SettingsModal } from './settings/SettingsModal';
import { studioHost } from '@/lib/host';
import { openProject } from '@/lib/navigate';
import { VIDEO_LIBRARY as bundled } from '@/lib/video-library';
import { LITE_EDIT, importFootage, useFootageStart } from './DropStart';
import { LaunchDialog } from './LaunchStart';
import { ReelDialog } from './ReelStart';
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

const VIDEO = /\.(mp4|mov|m4v|mkv|webm|avi|mts|m2ts|hevc|3gp)$/i;
const isVideo = (f: File) => (f.type.startsWith('video/') || VIDEO.test(f.name)) && f.size > 0;
/** A project's name from what was asked: its first words, as the home chat names one. */
const nameFrom = (text: string) => text.replace(/\s+/g, ' ').trim().split(' ').slice(0, 6).join(' ').replace(/[^\p{L}\p{N} '&-]/gu, '').slice(0, 60) || 'New video';

const fileKey = (file: File) => `${file.name}:${file.size}:${file.lastModified}`;
export type HomeSelection = { files: File[]; busy: boolean; brief?: string };

/** Decode just the chosen take, without importing it or holding URLs for the rest of the folder. */
function SelectedTake({ file }: { file: File }) {
  const player = React.useRef<HTMLVideoElement>(null);
  const [decoded, setDecoded] = React.useState(false);
  const [seconds, setSeconds] = React.useState<number | null>(null);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    const el = player.current!;
    const src = URL.createObjectURL(file);
    setFailed(false); setDecoded(false); setSeconds(null);
    el.src = src;
    return () => { el.removeAttribute('src'); el.load(); URL.revokeObjectURL(src); };
  }, [file]);
  return (
    <>
      <video ref={player} muted playsInline preload="auto" onLoadedData={()=>setDecoded(true)} aria-hidden="true"
        onLoadedMetadata={e => {
          const el = e.currentTarget;
          if (Number.isFinite(el.duration) && el.duration > 0) {
            setSeconds(Math.round(el.duration));
            el.currentTime = Math.min(.5, el.duration / 3);
          }
        }}
        onError={() => setFailed(true)} />
      {!decoded || failed ? <span className={styles.unavailable}>{failed ? 'Preview unavailable' : 'Loading preview…'}</span> : null}
      <span className={styles.fileInfo}>
        <span>{file.name}</span>
        {seconds !== null ? <time>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</time> : null}
      </span>
      <span className={styles.more}><Plus size={13} />Add footage</span>
    </>
  );
}

/** The start. `returning`: the person has videos already, so it is short and centred; else the first video's own start. */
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
  const [over, setOver] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [savedEdit, setSavedEdit] = React.useState<string | null>(null);
  /* a cut started: what went wrong with an earlier try goes */
  const cutFrom = async (videos: File[]) => {
    if (lock.current) return;
    lock.current = true;
    setError(null);
    try { if (await startCut(videos)) setFiles([]); }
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
  const [launch, setLaunch] = React.useState<File[] | null>(null);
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
    /* a Lite edit with its video: it goes on where Lite left it, as a drop on the cut does */
    if (got.some((f) => LITE_EDIT.test(f.name))) { cutFrom(got); return; }
    const videos = got.filter(isVideo);
    if (!videos.length) { setError(got.some((f) => f.size === 0) ? 'That file is empty.' : 'Drop a video file.'); return; }
    const next = new Map(files.map(file => [fileKey(file), file]));
    for (const file of videos) if (!next.has(fileKey(file))) next.set(fileKey(file), file);
    setError(next.size > 20 ? 'Only the first 20 videos were added. Remove a clip to make room.' :
      next.size === files.length ? 'That footage is already attached.' :
        got.length !== videos.length ? 'Only non-empty videos were added.' : null);
    setFiles([...next.values()].slice(0, 20));
    box.current?.focus();
  };

  const submit = async () => {
    const said = text.trim();
    if (lock.current || (!said && !files.length)) return;
    /* footage alone: the cut, as on a drop */
    if (!said) { cutFrom(files); return; }
    const open = studioHost?.conversations?.startEdit;
    if (said.length > 80000) { setError('Shorten the request before sending it to chat.'); return; }
    if (!open) { setError('Open Promptcut to ask for an edit.'); return; }
    lock.current = true;
    setError(null);
    clearError();
    let made: string | null = null;
    try {
      setBusy('Making the project…');
      const project = await api.newProject(nameFrom(said));
      made = project.id;
      const names = files.length ? await importFootage(project.id, files, setBusy) : [];
      const message = names.length ? `${said}\n\nMy footage: ${names.map(name => JSON.stringify(name)).join(', ')}` : said;
      setBusy('Opening…');
      made = null;
      if (!await handOffEdit(open, { projectId: project.id, message, firstSource: names[0] })) {
        setSavedEdit(project.id);
        return;
      }
      setSavedEdit(null);
      setText(''); setFiles([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      if (made) await api.deleteProject(made).catch(() => {});
    } finally {
      setBusy(null);
      lock.current = false;
    }
  };

  const auto = !text.trim() && files.length > 0;
  const action = auto ? (starter ? 'Auto cut' : 'Import') : 'Start';
  const shownError = error ?? cutError;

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
        <div className={styles.startMain}>
        {canEdit && <ConnectionHelp />}
        <form className={styles.prompt} onSubmit={(e) => { e.preventDefault(); void submit(); }} data-busy={shownBusy ? '' : undefined}>
          {files.length ? (
            <div className={styles.files}>
              {files.map((f) => (
                <span key={fileKey(f)} className={styles.file} data-first={auto && starter && files.length > 1 && files[0] === f || undefined}>
                  {auto && starter && files.length > 1 ? (
                    <button type="button" className={styles.mainClip} disabled={working} title={f.name}
                      aria-label={`Use ${f.name} for Auto cut`} aria-pressed={files[0] === f}
                      onClick={() => setFiles([f, ...files.filter(file => file !== f)])}>
                      {files[0] === f ? <Scissors size={13} /> : <Clapperboard size={12} />}
                      <span>{f.name}</span>
                    </button>
                  ) : <><Clapperboard size={12} /><span title={f.name}>{f.name}</span></>}
                  <button type="button" disabled={working} aria-label={`Remove ${f.name}`} onClick={() => { clearError(); setError(null); setFiles((now) => now.filter((n) => n !== f)); box.current?.focus(); }}><X size={11} /></button>
                </span>
              ))}
            </div>
          ) : null}
          <textarea
            ref={box} rows={2} value={text} disabled={Boolean(shownBusy)}
            placeholder={files.length ? 'Describe your edit, or press Enter to ' + (starter ? 'auto cut' : 'import') + '…' : returning ? 'Describe your video, or drop your footage…' : 'Describe your video…'}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }}
            aria-label="Describe your video"
          />
          <div className={styles.promptBar}>
            <button type="button" className={styles.attach} disabled={working} aria-label="Add footage" title="Add footage" onClick={() => filePicker.current?.click()}><Paperclip size={15} /></button>
            <span className={styles.promptNote} role="status">{shownBusy ?? (auto && starter ? (files.length === 1 ? 'Cut this video' : 'Cut the marked clip · Keep the rest in Media') : files.length && text.trim() ? 'Edit with AI · ' + files.length + (files.length === 1 ? ' clip' : ' clips') : files.length ? `${files.length} ${files.length === 1 ? 'video' : 'videos'} added` : '')}</span>
            {download && busy ? <button type="button" className={styles.cancel} onClick={() => download.abort()}>Cancel</button> : null}
            <button type="submit" className={styles.send} aria-label={action} data-action={auto && !working || undefined} disabled={Boolean(shownBusy) || (!text.trim() && !files.length)}>
              {shownBusy ? <Loader2 size={16} className={styles.spin} /> : auto ? <>{starter ? <Scissors size={14} /> : <Upload size={14} />}{action}</> : <ArrowUp size={16} strokeWidth={2.4} />}
            </button>
          </div>
          {auto && starter && files.length > 1 ? <p className={styles.hint}>Select a clip to cut. The others go to Media.</p> : null}
        </form>
        {savedEdit && <p role="alert" className={styles.error}>We couldn’t confirm that chat opened. Check the project before sending again.
          <button className={styles.recover} type="button" disabled={working} onClick={() => { openProject(savedEdit); setSavedEdit(null); }}>Open project</button>
        </p>}
        {shownError ? <p className={styles.error} role="alert">{shownError}
          {!error && openSaved ? <button className={styles.recover} type="button" disabled={working} onClick={openSaved}>Open project</button> : null}
        </p> : null}
        <div className={styles.chips}>
          <button type="button" onClick={() => void trySample()} disabled={Boolean(shownBusy)} data-try-sample=""><Play size={14} /> Try a sample video</button>
          {starter && !files.length ? <button type="button" disabled={working} onClick={() => cutPicker.current?.click()}><Scissors size={14} /> Cut a talking head</button> : null}
          {canEdit ? <button type="button" disabled={working} onClick={() => setReel({ link: text.match(/https?:\/\/[^\s]+/i)?.[0] ?? '', files })}><Copy size={14} /> Copy video style</button> : null}
          {canEdit ? <button type="button" disabled={working} onClick={() => setLaunch(files)}><Clapperboard size={14} /> Launch video</button> : null}
          <button type="button" disabled={working} onClick={() => { setText(current => [current.trim(), 'Turn this podcast into three short clips with captions'].filter(Boolean).join('\n')); box.current?.focus(); }}><Mic size={14} /> Podcast clips</button>
        </div>
        </div>
        {/* the first time: where footage goes, beside the prompt (a drop anywhere on the page does the same); after
            that the prompt is enough (a video with its Lite .promptcut file goes on from where Lite left it) */}
        {returning ? null : (
          <button type="button" className={styles.drop} data-home-drop="" data-selected={files.length > 0 || undefined}
            aria-label={files.length ? 'Add more footage' : 'Choose a video'} disabled={Boolean(shownBusy)} onClick={() => filePicker.current?.click()}>
            {files[0] ? <SelectedTake key={fileKey(files[0])} file={files[0]} /> : <>
            <span className={styles.dropMark}><Upload size={18} strokeWidth={1.8} aria-hidden /></span>
            <b>Drop a video here</b>
            <span>or choose one</span></>}
          </button>
        )}
        </div>
        <input ref={filePicker} type="file" accept="video/*,.promptcut" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) addFiles(f); }} />
        <input ref={cutPicker} type="file" accept="video/*,.promptcut" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) cutFrom(f); }} />
      </section>
      {reel ? <ReelDialog initialBrief={text} initial={reel.files} initialLink={reel.link} onClose={() => setReel(null)} /> : null}
      {launch ? <LaunchDialog initialBrief={text} initial={launch} onClose={() => setLaunch(null)} /> : null}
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

/** The library of videos to copy, under the person's own videos: a video plays in its platform's player, "Copy this style" starts from it. */
export function HomeLibrary({ selection }: { selection: HomeSelection }) {
  const library = useLibrary();
  const canEdit = Boolean(studioHost?.conversations?.startEdit);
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
  }, [items.length, canEdit]);
  const [link, setLink] = React.useState('');
  const [linkError, setLinkError] = React.useState<string | null>(null);
  const copyLink = () => {
    const typed = link.trim();
    const got = /^https?:\/\//i.test(typed) ? typed : `https://${typed}`;
    if (!/^https?:\/\/[^\s/]+\.[^\s/]+\/?\S*$/i.test(got)) { setLinkError('Paste a link to a video, like an Instagram reel or a YouTube video.'); return; }
    setLinkError(null);
    setReel({ link: got, files: selection.files });
  };
  if (!canEdit || !items.length) return null;
  return (
    <div className={`${styles.home} ${styles.below}`} data-home-library="" inert={selection.busy}>
        <section className={styles.library} aria-label="Copy a video you love" data-video-library="">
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
        </section>

      {playing ? (
        <LibraryPlayer
          item={playing}
          onClose={() => setPlaying(null)}
          onCopy={() => { const link = playing.url; setPlaying(null); setReel({ link, files: selection.files }); }}
        />
      ) : null}
      {reel ? <ReelDialog initialBrief={selection.brief} initial={reel.files} initialLink={reel.link} onClose={() => setReel(null)} /> : null}
    </div>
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
