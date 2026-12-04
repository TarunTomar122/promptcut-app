/**
 * "Make it like that": the home page's second start. A card beside New video opens a dialog where the person
 * drops their clips (videos and pictures), gives the reel to copy (a link, or a video file) and, if they like, a brief
 * (words, or a .pptx/.pdf/.txt/.md file) and a length. On "Make my reel" a project is made, everything brought in (the
 * clips into assets/, the reel into assets/inspiration/, the brief file into assets/brief/), Auto Cut's reel route
 * started (POST plugins/autocut/projects/:id/reel; it answers when the reel is made, so it is not waited for) and the
 * editor opened on the project with Modules showing, where the Auto edit panel follows the run by its request id.
 */
import * as React from 'react';
import { ArrowRight, Clapperboard, FileText, Instagram, Link2, Loader2, Music2, Paperclip, Plus, Upload, X, Youtube } from 'lucide-react';
import { api, call } from '@/api';
import { studioHost } from '@/lib/host';
import { openProject } from '@/lib/navigate';
import { usePlugins } from '@/lib/plugins';
import { showModulesNext } from './library/LibraryDrawer';
import styles from './ReelStart.module.css';
import start from './DropStart.module.css';

const PLUGIN = 'autocut';
const VIDEO = /\.(mp4|mov|m4v|mkv|webm|avi|mts|m2ts|hevc|3gp)$/i;
const PICTURE = /\.(jpe?g|png|webp|heic|heif|gif|tiff?|bmp|avif)$/i;
const BRIEF = /\.(pptx|pdf|txt|md)$/i;
const LENGTHS = [0, 15, 30, 45, 60] as const;
/* how many clips are drawn as pictures (what the pane holds without scrolling): the rest are counted */
const SHOWN = 19;
/* a refusal the reel route gives at once (a bad link, a missing route) is said here, in the dialog; a run that gets
   going is followed in the editor */
export const QUICK_ANSWER_MS = 1500;
/** The request the reel was started with, kept per project so the Auto edit panel can start it again after a failure. */
export const reelRequestKey = (projectId: string) => `promptcut.reel.${projectId}`;

export const isVideo = (f: File) => f.type.startsWith('video/') || VIDEO.test(f.name);
export const isPicture = (f: File) => f.type.startsWith('image/') || PICTURE.test(f.name);
const AUDIO = /\.(mp3|m4a|wav|aac|aiff?|flac|ogg|opus)$/i;
const isAudio = (f: File) => f.type.startsWith('audio/') || AUDIO.test(f.name);
type Clip = { key: string; file: File; kind: 'video' | 'picture' | 'sound'; url: string; seconds: number | null };

export const mmss = (s: number) => { const t = Math.round(s); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** A link as typed, made whole (`instagram.com/reel/…` gets its https://), or null when it is not an http(s) link. */
function linkOf(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  const whole = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(t) ? `https://${t}` : t;
  try {
    const url = new URL(whole);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.includes('.') ? url.href : null;
  } catch { return null; }
}
function platformOf(link: string | null): string | null {
  if (!link) return null;
  const host = new URL(link).hostname.replace(/^www\./, '');
  if (/(^|\.)instagram\.com$/.test(host)) return 'Instagram';
  if (/(^|\.)tiktok\.com$/.test(host)) return 'TikTok';
  if (/(^|\.)(youtube\.com|youtu\.be)$/.test(host)) return 'YouTube';
  return null;
}
/** A video's length, read from its file (null: not readable here). */
export function lengthOf(url: string): Promise<number | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    let settled = false;
    const done = (n: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      resolve(n);
    };
    const timer = setTimeout(() => done(null), 8000);
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => done(Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null);
    video.onerror = () => done(null);
    video.src = url;
  });
}

/** Files of this computer brought into the project's `into` folder: their project paths, in order. */
export async function bringIn(base: string, files: File[], into: string, onFile?: (file: File, i: number) => void): Promise<string[]> {
  /* in the app the files' places are known: copied (or cloned) on this computer, not sent through the page */
  const paths = files.map((f) => studioHost?.folders?.pathOf(f) ?? '');
  if (paths.every(Boolean)) {
    const answer = await call<{ landed?: unknown[] }>(`${base}/files/bring`, { method: 'POST', json: { paths, into, mode: 'auto' } });
    return (answer.landed ?? []).map(String);
  }
  const landed: string[] = [];
  for (const [i, file] of files.entries()) {
    onFile?.(file, i);
    // eslint-disable-next-line no-await-in-loop
    const answer = await call<{ path?: string; unreadable?: string }>(`${base}/files?path=${encodeURIComponent(`${into}/${file.name}`)}`, { method: 'PUT', body: file });
    if (answer.unreadable && isVideo(file)) throw new Error(`${file.name} is not a video Promptcut can read.`);
    if (answer.path) landed.push(answer.path);
  }
  return landed;
}

/**
 * The home page's "Make it like that": a reel (Instagram, TikTok) or a video (YouTube) the person loves, and their clips
 * cut the same way. A link pasted on the card, or clips dropped on it, opens the dialog with them.
 */
export function ReelStart() {
  const on = usePlugins().some((p) => p.on && p.id === PLUGIN);
  const [open, setOpen] = React.useState(false);
  const [dropped, setDropped] = React.useState<File[]>([]);
  const [pasted, setPasted] = React.useState('');
  const [over, setOver] = React.useState(false);
  if (!on) return null;
  const go = () => { setDropped([]); setOpen(true); };
  return (
    <>
      <div
        className={start.startCard} role="group" aria-label="Make it like that" data-reel-start="" data-over={over || undefined}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
        onDrop={(e) => { e.preventDefault(); setOver(false); setDropped([...e.dataTransfer.files]); setOpen(true); }}
      >
        <img className={start.startPhoto} src={`/api/plugins/${PLUGIN}/templates/home-make-like.jpg`} alt="" draggable={false} />
        <span className={`${start.floats} ${start.floatsLeft}`} aria-hidden>
          <span className={start.float}><Instagram size={13} /> Reels</span>
          <span className={start.float}><Youtube size={13} /> YouTube videos</span>
        </span>
        <span className={start.startBody}>
          <span className={start.startKicker}>Make it like that</span>
          <strong className={start.startTitle}>Copy the style of one you love</strong>
          <span className={start.startNote}>Paste a reel or a YouTube video and add your clips. Yours is cut the same way: its pace, music, captions and look.</span>
          <form className={styles.cardLink} onSubmit={(e) => { e.preventDefault(); go(); }}>
            <Link2 size={15} aria-hidden />
            <input
              type="url" inputMode="url" spellCheck={false} autoComplete="off" aria-label="Link to the reel or video"
              placeholder="Paste an Instagram, TikTok or YouTube link" value={pasted} onChange={(e) => setPasted(e.target.value)}
            />
            <button type="submit" className={start.startPrimary}>{pasted.trim() ? <>Next <ArrowRight size={15} aria-hidden /></> : 'Start'}</button>
          </form>
        </span>
      </div>
      {open ? <ReelDialog initial={dropped} initialLink={pasted} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ReelDialog({ initial, initialLink = '', onClose }: { initial: File[]; initialLink?: string; onClose: () => void }) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const heading = React.useRef<HTMLHeadingElement>(null);
  const titleId = React.useId();
  const clipInput = React.useRef<HTMLInputElement>(null);
  const refInput = React.useRef<HTMLInputElement>(null);
  const briefInput = React.useRef<HTMLInputElement>(null);
  const keyed = React.useRef(0);

  const [clips, setClips] = React.useState<Clip[]>([]);
  const [skipped, setSkipped] = React.useState(0);
  const [zoneOver, setZoneOver] = React.useState(false);
  const [link, setLink] = React.useState(initialLink);
  const [linkTouched, setLinkTouched] = React.useState(false);
  const [refFile, setRefFile] = React.useState<{ file: File; seconds: number | null; wide?: boolean } | null>(null);
  const [refOver, setRefOver] = React.useState(false);
  const [brief, setBrief] = React.useState('');
  const [briefFile, setBriefFile] = React.useState<File | null>(null);
  const [length, setLength] = React.useState<number>(0);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const lock = React.useRef(false);

  React.useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    heading.current?.focus();
    return () => element.close();
  }, []);

  /* the object URLs the tiles show, let go with the dialog */
  const urls = React.useRef(new Set<string>());
  React.useEffect(() => () => { for (const url of urls.current) URL.revokeObjectURL(url); }, []);

  const addClips = React.useCallback((files: File[]) => {
    const fit = files.filter((f) => f.size > 0 && (isVideo(f) || isPicture(f) || isAudio(f)));
    setSkipped(files.length - fit.length);
    if (!fit.length) return;
    setError(null);
    setClips((now) => {
      const known = new Set(now.map((c) => `${c.file.name}:${c.file.size}:${c.file.lastModified}`));
      const fresh = fit.filter((f) => !known.has(`${f.name}:${f.size}:${f.lastModified}`)).map((file): Clip => {
        const url = URL.createObjectURL(file);
        urls.current.add(url);
        return { key: `c${(keyed.current += 1)}`, file, kind: isVideo(file) ? 'video' : isAudio(file) ? 'sound' : 'picture', url, seconds: null };
      });
      return [...now, ...fresh];
    });
  }, []);
  React.useEffect(() => { if (initial.length) addClips(initial); }, [initial, addClips]);

  const removeClip = (key: string) => setClips((now) => {
    const gone = now.find((c) => c.key === key);
    if (gone) { URL.revokeObjectURL(gone.url); urls.current.delete(gone.url); }
    return now.filter((c) => c.key !== key);
  });
  const clearClips = () => { for (const c of clips) { URL.revokeObjectURL(c.url); urls.current.delete(c.url); } setClips([]); setSkipped(0); };

  /* each video's length, read one at a time, for the total */
  const unread = clips.find((c) => c.kind === 'video' && c.seconds === null);
  React.useEffect(() => {
    if (!unread) return undefined;
    let live = true;
    void lengthOf(unread.url).then((n) => {
      if (live) setClips((now) => now.map((c) => (c.key === unread.key ? { ...c, seconds: n ?? -1 } : c)));
    });
    return () => { live = false; };
  }, [unread]);

  const pickRef = (file: File | undefined) => {
    if (!file) return;
    if (!isVideo(file) || file.size === 0) { setError('The inspiration reel has to be a video.'); return; }
    setError(null);
    setRefFile({ file, seconds: null });
    setLink('');
    const url = URL.createObjectURL(file);
    void lengthOf(url).then((n) => { setRefFile((now) => (now?.file === file ? { ...now, seconds: n } : now)); });
    /* a wide video is made like a YouTube video, a tall one like a reel */
    const probe = document.createElement('video');
    probe.preload = 'metadata'; probe.muted = true;
    probe.onloadedmetadata = () => { const wide = probe.videoWidth > probe.videoHeight; URL.revokeObjectURL(url); setRefFile((now) => (now?.file === file ? { ...now, wide } : now)); };
    probe.onerror = () => URL.revokeObjectURL(url);
    probe.src = url;
  };
  const pickBrief = (file: File | undefined) => {
    if (!file) return;
    if (!BRIEF.test(file.name)) { setError('A brief file can be a .pptx, .pdf, .txt or .md.'); return; }
    setError(null);
    setBriefFile(file);
  };

  const videos = clips.filter((c) => c.kind === 'video');
  const sounds = clips.filter((c) => c.kind === 'sound').length;
  const pictures = clips.length - videos.length - sounds;
  const reading = videos.some((c) => c.seconds === null);
  const total = videos.reduce((sum, c) => sum + Math.max(0, c.seconds ?? 0), 0);
  const counted = [videos.length ? plural(videos.length, 'video') : '', pictures ? plural(pictures, 'picture') : '', sounds ? plural(sounds, 'sound') : ''].filter(Boolean).join(' · ');
  const reference = linkOf(link);
  /* a YouTube video (or a wide file) is made like a video: the talk cut, B-roll and music placed; else like a reel */
  const youtube = platformOf(reference) === 'YouTube' && !/\/shorts\//.test(reference ?? '');
  const mode: 'reel' | 'video' | null = refFile ? (refFile.wide ? 'video' : 'reel') : reference ? (youtube ? 'video' : 'reel') : null;
  const isVideoMode = mode === 'video';
  const linkBad = Boolean(link.trim()) && !reference;
  const ready = clips.length > 0 && (Boolean(refFile) || Boolean(reference));
  const need = !clips.length ? 'Add your clips to start' : !refFile && !reference ? 'Add the reel or video to copy' : null;

  async function make() {
    if (lock.current || !ready) return;
    lock.current = true;
    setError(null);
    let made: string | null = null;
    try {
      setBusy('Making the project…');
      const day = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      const platform = platformOf(reference);
      const project = await api.newProject(`${isVideoMode ? 'Video like' : platform ? `${platform} reel` : 'Reel'} · ${day}`);
      made = project.id;
      const base = `projects/${encodeURIComponent(project.id)}`;
      setBusy(clips.length > 1 ? `Bringing in ${clips.length} clips…` : 'Bringing in your clip…');
      const landed = await bringIn(base, clips.map((c) => c.file), 'assets', (file, i) => setBusy(`Bringing in ${file.name} (${i + 1}/${clips.length})…`));
      if (!landed.length) throw new Error('Your clips could not be brought in.');
      let ref = reference;
      if (!ref && refFile) {
        setBusy('Bringing in the reel…');
        ref = (await bringIn(base, [refFile.file], 'assets/inspiration'))[0] ?? null;
        if (!ref) throw new Error('The inspiration reel could not be brought in.');
      }
      let briefPath: string | undefined;
      if (briefFile) {
        setBusy('Bringing in your brief…');
        briefPath = (await bringIn(base, [briefFile], 'assets/brief'))[0];
        if (!briefPath) throw new Error('Your brief file could not be brought in.');
      }
      setBusy(isVideoMode ? 'Starting your video…' : 'Starting your reel…');
      const requestId = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `reel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
      const body = isVideoMode ? { requestId, reference: ref! }
        : { requestId, reference: ref!, ...(brief.trim() ? { brief: brief.trim() } : {}), ...(briefPath ? { briefFile: briefPath } : {}), ...(length ? { length } : {}) };
      if (!isVideoMode) try { localStorage.setItem(reelRequestKey(project.id), JSON.stringify(body)); } catch { /* the panel just can't offer to start it again */ }
      /* the route answers when it's made: not waited for, but a refusal that comes at once is said here */
      const run = call(`plugins/${PLUGIN}/${base}/${isVideoMode ? 'like-video' : 'reel'}`, { method: 'POST', json: body });
      const early = await Promise.race([
        run.then(() => null, (e: unknown) => (e instanceof Error ? e : new Error(String(e)))),
        new Promise<null>((resolve) => { setTimeout(() => resolve(null), QUICK_ANSWER_MS); }),
      ]);
      if (early) throw early;
      run.catch(() => { /* the Auto edit panel says how it ended */ });
      made = null;
      showModulesNext();
      openProject(project.id);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      /* a project left without its reel is taken away again; everything picked stays here to try again */
      if (made) {
        try { localStorage.removeItem(reelRequestKey(made)); } catch { /* nothing kept */ }
        await api.deleteProject(made).catch(() => {});
      }
    } finally {
      setBusy(null);
      lock.current = false;
    }
  }

  const tiles = clips.slice(0, clips.length > SHOWN + 1 ? SHOWN : SHOWN + 1);
  const more = clips.length - tiles.length;
  return (
    <dialog
      ref={dialog} data-theme="dark" className={styles.dialog} aria-labelledby={titleId} data-reel-dialog=""
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); } }}
    >
      <div className={styles.frame}>
        {/* the clips: the pane at the left, the whole of it takes a drop */}
        <aside
          className={styles.clips} data-over={zoneOver || undefined}
          onDragOver={(e) => { if (!busy && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setZoneOver(true); } }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setZoneOver(false); }}
          onDrop={(e) => { e.preventDefault(); setZoneOver(false); if (!busy) addClips([...e.dataTransfer.files]); }}
        >
          <div className={styles.clipsHead}>
            <strong>Your clips</strong>
            <span role="status">{clips.length ? `${counted}${videos.length ? ` · ${reading ? 'reading…' : `${mmss(total)} in all`}` : ''}` : isVideoMode ? 'Your talk, B-roll and music' : 'Videos and pictures'}</span>
          </div>
          {clips.length ? <>
            <ul className={styles.tiles} aria-label="Your clips">
              {tiles.map((c) => (
                <li key={c.key} className={styles.tile} title={c.file.name}>
                  {c.kind === 'video'
                    ? <video src={`${c.url}#t=0.5`} preload="metadata" muted playsInline aria-hidden />
                    : c.kind === 'sound' ? <span className={styles.tileSound} aria-hidden><Music2 size={18} /><small>{c.file.name}</small></span>
                    : <img src={c.url} alt="" draggable={false} />}
                  {c.kind === 'video' && c.seconds !== null && c.seconds > 0 ? <span className={styles.tileTime}>{mmss(c.seconds)}</span> : null}
                  <button type="button" className={styles.tileOff} aria-label={`Remove ${c.file.name}`} disabled={Boolean(busy)} onClick={() => removeClip(c.key)}><X size={12} strokeWidth={2.4} /></button>
                </li>
              ))}
              {more > 0 ? <li className={`${styles.tile} ${styles.tileMore}`}>+{more}</li> : null}
            </ul>
            <div className={styles.clipsFoot}>
              <button type="button" className={styles.quiet} disabled={Boolean(busy)} onClick={() => clipInput.current?.click()}><Plus size={14} aria-hidden /> Add more</button>
              <button type="button" className={styles.quiet} disabled={Boolean(busy)} onClick={clearClips}>Clear</button>
            </div>
          </> : (
            <div className={styles.zone}>
              <span className={styles.zoneIcon} aria-hidden><Upload size={18} /></span>
              <strong>Drop all your clips here</strong>
              <span>{isVideoMode ? 'Your talking-head take, B-roll and music: we sort them' : 'Videos and pictures, as many as you like'}</span>
              <button type="button" className={styles.secondary} onClick={() => clipInput.current?.click()}>Choose clips</button>
            </div>
          )}
          {skipped ? <p className={styles.skipNote}>{plural(skipped, 'file')} skipped: only videos and pictures go in.</p> : null}
          <input ref={clipInput} type="file" accept="video/*,image/*,audio/*" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; addClips(f); }} />
        </aside>

        <section className={styles.main}>
          <button type="button" className={styles.close} onClick={onClose} disabled={Boolean(busy)} aria-label="Close"><X size={16} /></button>
          <div className={styles.body}>
            <span className={styles.kicker}>{mode === 'video' ? 'New video' : mode === 'reel' ? 'New reel' : 'Make it like that'}</span>
            <h1 id={titleId} ref={heading} tabIndex={-1} className={styles.title}>{mode === 'video' ? 'Make it like this video' : mode === 'reel' ? 'Make it like this reel' : 'Copy the style of one you love'}</h1>
            <p className={styles.lede}>{mode === 'video'
              ? 'We find your talk, B-roll and music among your clips, then cut it at this video’s pace with its captions, zooms, look and music.'
              : mode === 'reel' ? 'We cut your clips on this reel’s beats, in the order of your day, with its title, labels and look.'
              : 'Paste a reel or a YouTube video and add your clips: yours is cut the same way.'}</p>

            <div className={styles.field}>
              <label className={styles.label} htmlFor={`${titleId}-link`}>{mode === 'video' ? 'The video to copy' : mode === 'reel' ? 'The reel to copy' : 'The reel or video to copy'}</label>
              {refFile ? (
                <div className={styles.chip}>
                  <Clapperboard size={15} aria-hidden />
                  <span className={styles.chipName}>{refFile.file.name}</span>
                  {refFile.seconds ? <span className={styles.chipMeta}>{mmss(refFile.seconds)}</span> : null}
                  <button type="button" aria-label="Remove the reel" disabled={Boolean(busy)} onClick={() => setRefFile(null)}><X size={13} /></button>
                </div>
              ) : (
                <div
                  className={styles.linkRow} data-over={refOver || undefined}
                  onDragOver={(e) => { if (!busy && e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); setRefOver(true); } }}
                  onDragLeave={() => setRefOver(false)}
                  onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setRefOver(false); if (!busy) pickRef(e.dataTransfer.files[0]); }}
                >
                  <span className={styles.input} data-bad={linkTouched && linkBad ? '' : undefined}>
                    <Link2 size={15} aria-hidden />
                    <input
                      id={`${titleId}-link`} type="url" inputMode="url" spellCheck={false} autoComplete="off" disabled={Boolean(busy)}
                      placeholder="Paste an Instagram, TikTok or YouTube link" value={link}
                      aria-invalid={linkTouched && linkBad} aria-describedby={`${titleId}-link-note`}
                      onChange={(e) => { setLink(e.target.value); setError(null); }}
                      onBlur={() => setLinkTouched(true)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setLinkTouched(true); void make(); } }}
                    />
                  </span>
                  <span className={styles.or}>or</span>
                  <button type="button" className={styles.secondary} disabled={Boolean(busy)} onClick={() => refInput.current?.click()}>Choose a file</button>
                </div>
              )}
              <span id={`${titleId}-link-note`} className={linkTouched && linkBad ? styles.fieldError : styles.fieldNote}>
                {linkTouched && linkBad ? 'That doesn’t look like a link. Copy it from the app’s Share button.' : (mode === 'video' ? 'A YouTube video whose pace, captions and look you want.' : 'A reel (Instagram, TikTok) or a YouTube video.')}
              </span>
              <input ref={refInput} type="file" accept="video/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; pickRef(f); }} />
            </div>

            {isVideoMode ? null : <div className={styles.field}>
              <label className={styles.label} htmlFor={`${titleId}-brief`}>Brief <em>optional</em></label>
              <textarea
                id={`${titleId}-brief`} className={styles.textarea} rows={3} disabled={Boolean(busy)} value={brief} onChange={(e) => setBrief(e.target.value)}
                placeholder="What’s it about, who’s it for, what to say or show…"
              />
              <div className={styles.briefRow}>
                {briefFile ? (
                  <div className={styles.chip}>
                    <FileText size={15} aria-hidden />
                    <span className={styles.chipName}>{briefFile.name}</span>
                    <button type="button" aria-label="Remove the brief file" disabled={Boolean(busy)} onClick={() => setBriefFile(null)}><X size={13} /></button>
                  </div>
                ) : (
                  <button type="button" className={styles.quiet} disabled={Boolean(busy)} onClick={() => briefInput.current?.click()}><Paperclip size={14} aria-hidden /> Add a brief file</button>
                )}
                <label className={styles.length}>
                  <span>Length</span>
                  <select value={length} disabled={Boolean(busy)} onChange={(e) => setLength(Number(e.target.value))}>
                    {LENGTHS.map((n) => <option key={n} value={n}>{n ? `${n} s` : 'Auto'}</option>)}
                  </select>
                </label>
              </div>
              <input ref={briefInput} type="file" accept=".pptx,.pdf,.txt,.md" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; pickBrief(f); }} />
            </div>}
          </div>
          <footer className={styles.actions}>
            <span className={error ? styles.footError : styles.footNote} role={error ? 'alert' : 'status'}>
              {error ?? (busy ? <><Loader2 size={14} className={styles.spin} aria-hidden />{busy}</> : need ?? `Your ${isVideoMode ? 'video' : 'reel'} opens in the editor while it’s made.`)}
            </span>
            <button type="button" className={styles.secondary} onClick={onClose} disabled={Boolean(busy)}>Cancel</button>
            <button type="button" className={styles.primary} onClick={() => void make()} disabled={!ready || Boolean(busy) || linkBad} data-make-reel="">{isVideoMode ? 'Make my video' : 'Make my reel'}</button>
          </footer>
        </section>
      </div>
    </dialog>
  );
}
