/** Import the reference, footage and optional brief into a new project, then open its editing chat. */
import * as React from 'react';
import { Clapperboard, FileText, Link2, Loader2, Music2, Paperclip, Upload, X } from 'lucide-react';
import { api, call } from '@/api';
import { isLocalHost } from '../../../../src/local-host.mjs';
import { studioHost } from '@/lib/host';
import { openProject } from '@/lib/navigate';
import { usePlugins } from '@/lib/plugins';
import { handOffEdit, styleRequest, type EditRequest } from '@/lib/edit-request';
import styles from './ReelStart.module.css';
import drop from './LaunchStart.module.css';
import { pictureOfTwo } from './DropStart';
import start from './DropStart.module.css';

const PLUGIN = 'autocut';
const VIDEO = /\.(mp4|mov|m4v|mkv|webm|avi|mts|m2ts|hevc|3gp)$/i;
const PICTURE = /\.(jpe?g|png|webp|heic|heif|gif|tiff?|bmp|avif)$/i;
const BRIEF = /\.(pptx|pdf|txt|md)$/i;
const LENGTHS = [0, 15, 30, 45, 60] as const;
export function UnconfirmedStart({ request, titleId, onClose }: { request: EditRequest; titleId: string; onClose: () => void }) {
  const button = React.useRef<HTMLButtonElement>(null);
  React.useLayoutEffect(() => button.current?.focus(), []);
  return (
    <div className={styles.recovery}>
      <h1 id={titleId}>Your footage is saved</h1>
      <p role="alert">We couldn’t confirm that chat opened. Check the project first. If the request is missing, paste it into chat.</p>
      <textarea className={styles.textarea} aria-label="Your edit request" readOnly rows={6} value={request.message} onFocus={e => e.target.select()} />
      <footer className={styles.actions}>
        <button type="button" className={styles.secondary} onClick={onClose}>Close</button>
        <button ref={button} type="button" className={styles.primary} onClick={() => { openProject(request.projectId); onClose(); }}>Open project</button>
      </footer>
    </div>
  );
}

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
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password && !isLocalHost(url.hostname) ? url.href : null;
  } catch { return null; }
}
function platformOf(link: string | null): string | null {
  if (!link) return null;
  const host = new URL(link).hostname.replace(/^www\./, '');
  if (/(^|\.)instagram\.com$/.test(host)) return 'Instagram';
  if (/(^|\.)tiktok\.com$/.test(host)) return 'TikTok';
  if (/(^|\.)(youtube\.com|youtu\.be)$/.test(host)) return 'YouTube';
  if (/(^|\.)(pinterest\.[a-z.]+|pin\.it)$/.test(host)) return 'Pinterest';
  return null;
}
/** A video's length, read from its file (null: not readable here). */
export async function lengthOf(url: string): Promise<number | null> {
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
    const landed = (answer.landed ?? []).filter((path): path is string => typeof path === 'string' && Boolean(path));
    if (landed.length !== files.length) throw new Error('Some files could not be imported. Check the selected files and try again.');
    return landed;
  }
  const landed: string[] = [];
  for (const [i, file] of files.entries()) {
    onFile?.(file, i);
    // eslint-disable-next-line no-await-in-loop
    const answer = await call<{ path?: string; unreadable?: string }>(`${base}/files?path=${encodeURIComponent(`${into}/${file.name}`)}`, { method: 'PUT', body: file });
    if (answer.unreadable && isVideo(file)) throw new Error(`${file.name} is not a video Promptcut can read.`);
    if (!answer.path) throw new Error(`${file.name} could not be imported.`);
    landed.push(answer.path);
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
  const [over, setOver] = React.useState(false);
  const [art] = React.useState(pictureOfTwo);
  if (!on) return null;
  /* a template card like the others: its picture, its name; the link and the clips are asked for in its dialog */
  return (
    <>
      <button
        type="button" className={start.template} data-template="like-that" data-reel-start="" data-over={over || undefined}
        onClick={() => { setDropped([]); setOpen(true); }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
        onDrop={(e) => { e.preventDefault(); setOver(false); setDropped([...e.dataTransfer.files]); setOpen(true); }}
      >
        <span className={start.templateArt} aria-hidden>
          <img src={`/api/plugins/${PLUGIN}/templates/start-like-${art}.jpg`} alt="" draggable={false} />
          <span className={start.templateUse}>Choose a reference</span>
          <span className={start.templateText}>
            <span className={start.templateName}>Copy video style</span>
            <span className={start.templateAbout}>Copy a reel or YouTube video you love</span>
          </span>
        </span>
      </button>
      {open ? <ReelDialog initial={dropped} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

export function ReelDialog({ initial, initialLink = '', initialBrief = '', onClose }: { initial: File[]; initialLink?: string; initialBrief?: string; onClose: () => void }) {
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
  const [refFile, setRefFile] = React.useState<{ file: File; url: string; seconds: number | null; wide?: boolean; shape?: string } | null>(null);
  const [refOver, setRefOver] = React.useState(false);
  const [soundtrack, setSoundtrack] = React.useState<'match' | 'original' | 'none'>('match');
  const [edit, setEdit] = React.useState<'auto' | 'voice' | 'music'>('auto');
  const [brief, setBrief] = React.useState(() => (initialLink ? initialBrief.replace(initialLink, '') : initialBrief).trim());
  const checking = React.useRef<AbortController | null>(null);
  const [briefFile, setBriefFile] = React.useState<File | null>(null);
  const [length, setLength] = React.useState<number>(0);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = React.useState<EditRequest | null>(null);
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
    if (!isVideo(file) || file.size === 0) { setError('Choose a video file for the reference.'); return; }
    setError(null);
    setRefFile({ file, url: URL.createObjectURL(file), seconds: null });
    setLink('');
  };
  // Use the thumbnail's decoder for duration and routing too. A late event
  // from the previous file must never change the active reference.
  const refUrl = refFile?.url;
  const readReference = (url: string, video?: HTMLVideoElement) => {
    const { videoWidth: w = 0, videoHeight: h = 0, duration = 0 } = video ?? {};
    const seconds = Number.isFinite(duration) && duration > 0 ? duration : null;
    const shape = !w || !h ? undefined : w === h ? 'Square' : w > h ? 'Landscape' : 'Portrait';
    setRefFile((current) => current?.url === url && (current.wide === undefined || (!current.shape && shape))
      ? { ...current, wide: w > h, seconds, shape } : current);
  };
  React.useEffect(() => {
    if (!refUrl) return;
    const timer = setTimeout(() => readReference(refUrl), 8000);
    return () => { clearTimeout(timer); URL.revokeObjectURL(refUrl); };
  }, [refUrl]);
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
  const musicOnly = edit === 'music';
  const editHelp = musicOnly ? 'Mute the sound in your clips and choose a soundtrack.'
    : edit === 'voice' ? 'Keep your voice clear and build the edit around it.'
    : 'Your agent listens to your clips and chooses what fits.';
  const linkBad = Boolean(link.trim()) && (!reference || reference.length > 8192);
  const checkingRef = refFile && refFile.wide === undefined;
  const need = !studioHost?.conversations?.startEdit ? 'Open Promptcut desktop to edit with your agent.'
    : !refFile && !reference ? 'Choose a reference video' : !videos.length && !pictures ? 'Add a video or photo to edit' : null;
  const ready = !need && !linkBad;

  async function make() {
    if (lock.current || !ready) return;
    lock.current = true;
    setError(null);
    let made: string | null = null;
    try {
      setBusy('Making the project…');
      const day = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      const platform = platformOf(reference);
      const project = await api.newProject(`${platform ? `${platform} edit` : 'Video edit'} · ${day}`);
      made = project.id;
      const base = `projects/${encodeURIComponent(project.id)}`;
      const verify = async (value: string) => {
        const controller = new AbortController();
        checking.current = controller;
        setBusy(reference ? 'Reading the reference link…' : 'Checking your reference video…');
        try {
          return await call<{ local: string }>('plugins/autocut/' + base + '/check-reference', {
            method: 'POST', json: { reference: value }, signal: controller.signal,
          });
        } catch (e) {
          if (controller.signal.aborted) throw new Error('Stopped checking. Your clips and brief are still here.');
          throw new Error((e instanceof Error ? e.message : 'Couldn’t read the reference.') + ' Try another link or choose a video file.');
        } finally { checking.current = null; }
      };
      const checked = reference ? await verify(reference) : null;
      setBusy(clips.length > 1 ? `Bringing in ${clips.length} clips…` : 'Bringing in your clip…');
      const landed = await bringIn(base, clips.map((c) => c.file), 'assets', (file, i) => setBusy(`Bringing in ${file.name} (${i + 1}/${clips.length})…`));
      if (!landed.length) throw new Error('Your clips could not be brought in.');
      let ref = reference;
      if (!ref && refFile) {
        setBusy('Importing the reference…');
        ref = (await bringIn(base, [refFile.file], 'assets/inspiration'))[0] ?? null;
        if (!ref) throw new Error('Couldn’t import the reference. Try another video file.');
        await verify(ref);
      }
      let briefPath: string | undefined;
      if (briefFile) {
        setBusy('Bringing in your brief…');
        briefPath = (await bringIn(base, [briefFile], 'assets/brief'))[0];
        if (!briefPath) throw new Error('Your brief file could not be brought in.');
      }
      setBusy('Opening editing chat…');
      const request = { projectId: project.id, firstSource: landed[0], message: styleRequest({
        reference: ref!, localReference: checked?.local, clips: landed, edit, soundtrack, brief, briefPath, length,
      }) };
      made = null;
      if (!await handOffEdit(studioHost?.conversations?.startEdit, request)) { setUnconfirmed(request); return; }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      if (made) await api.deleteProject(made).catch(() => {});
    } finally {
      setBusy(null);
      lock.current = false;
    }
  }

  const [allClips, setAllClips] = React.useState(false);
  const tiles = allClips ? clips : clips.slice(0, clips.length > 12 ? 11 : 12);
  const more = clips.length - tiles.length;
  const [moreOpen, setMoreOpen] = React.useState(Boolean(brief));
  const briefBox = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (moreOpen) briefBox.current?.scrollIntoView({ block: 'nearest' });
  }, [moreOpen]);
  const platform = platformOf(reference);
  return (
    <dialog
      ref={dialog} className={`${styles.dialog} ${drop.dialog}`} aria-labelledby={titleId} data-reel-dialog=""
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); } }}
    >
      {unconfirmed ? <UnconfirmedStart request={unconfirmed} titleId={titleId} onClose={onClose} /> : (
      <div
        className={`${drop.wrap} ${styles.copyFlow}`} data-brief={moreOpen || undefined} data-over={zoneOver || undefined}
        onDragOver={(e) => { if (!busy && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setZoneOver(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setZoneOver(false); }}
        onDrop={(e) => { e.preventDefault(); setZoneOver(false); if (!busy) addClips([...e.dataTransfer.files]); }}
      >
        <button type="button" className={styles.close} onClick={onClose} disabled={Boolean(busy)} aria-label="Close"><X size={16} /></button>
        <div className={drop.head}>
          <h1 id={titleId} ref={heading} tabIndex={-1} className={drop.title}>Copy a video’s style</h1>
          <p className={drop.sub}>Your agent studies the reference and edits your clips on the timeline.</p>
        </div>

        <div className={drop.refRow}>
          <label className={styles.referenceTitle} htmlFor={refFile ? undefined : `${titleId}-link`}>Reference video</label>
          {refFile ? (
            <div className={styles.referenceFile} data-reference-file-preview="">
              <div className={styles.referenceThumb}>
                <Clapperboard size={16} aria-hidden />
                <video key={refFile.url} src={`${refFile.url}#t=0.1`} muted playsInline preload="auto" aria-hidden
                  onLoadedMetadata={(e) => readReference(refFile.url, e.currentTarget)}
                  onError={() => readReference(refFile.url)} />
              </div>
              <div className={styles.referenceInfo}>
                <span className={styles.chipName} title={refFile.file.name}>{refFile.file.name}</span>
                <span className={styles.chipMeta}>{checkingRef ? 'Checking video…'
                  : [refFile.shape, refFile.seconds && mmss(refFile.seconds)].filter(Boolean).join(' · ') || 'Video details unavailable'}</span>
              </div>
              <button type="button" className={styles.changeReference} aria-label="Change reference video"
                disabled={Boolean(busy)} onClick={() => refInput.current?.click()}>Change</button>
              <button type="button" className={styles.removeReference} aria-label="Remove reference video" disabled={Boolean(busy)}
                onClick={() => { setRefFile(null); setError(null); }}><X size={14} /></button>
            </div>
          ) : (
            <div
              className={`${styles.linkRow} ${drop.refLink}`} data-over={refOver || undefined}
              onDragOver={(e) => { if (!busy && e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.stopPropagation(); setRefOver(true); } }}
              onDragLeave={() => setRefOver(false)}
              onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setRefOver(false); if (!busy) pickRef(e.dataTransfer.files[0]); }}
            >
              <span className={styles.input} data-bad={linkTouched && linkBad ? '' : undefined}>
                <Link2 size={15} aria-hidden />
                <input
                  id={`${titleId}-link`} type="url" inputMode="url" spellCheck={false} autoComplete="off" disabled={Boolean(busy)}
                  placeholder="Paste an Instagram, TikTok, YouTube or Pinterest link" value={link}
                  aria-invalid={linkTouched && linkBad} aria-describedby={linkTouched && linkBad ? `${titleId}-error` : undefined} aria-label="The reel or video to copy"
                  onChange={(e) => { setLink(e.target.value); setError(null); }}
                  onBlur={() => setLinkTouched(true)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setLinkTouched(true); void make(); } }}
                />
                {platform ? <span className={drop.found}>{platform}</span> : null}
              </span>
              <span className={styles.or}>or</span>
              <button type="button" className={styles.secondary} disabled={Boolean(busy)} onClick={() => refInput.current?.click()}>Choose video</button>
            </div>
          )}
          {linkTouched && linkBad ? <span id={`${titleId}-error`} role="alert" className={styles.fieldError}>Paste a public video link or choose a video file.</span> : null}
          <input ref={refInput} type="file" accept="video/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; pickRef(f); }} />
        </div>

        {clips.length ? (
          <div className={drop.clipBoard}>
            <div className={drop.clipHead}>
              <b>Your clips</b>
              <span role="status">{counted}{videos.length > 1 ? ` · ${reading ? 'reading…' : `${mmss(total)} total`}` : ''}</span>
              <button type="button" className={drop.link} disabled={Boolean(busy)} onClick={() => clipInput.current?.click()}>Add more</button>
              <button type="button" className={drop.link} disabled={Boolean(busy)} onClick={clearClips}>Clear</button>
            </div>
            <ul className={drop.clipGrid} aria-label="Your clips">
              {tiles.map((c) => (
                <li key={c.key} className={styles.tile} data-single={(clips.length === 1 && c.kind !== 'sound') || undefined} title={c.file.name}>
                  {c.kind === 'video'
                    ? <><span className={styles.tilePlaceholder} aria-hidden><Clapperboard size={18} /></span>
                      <video src={`${c.url}#t=0.1`} preload={clips.length === 1 ? 'auto' : 'metadata'} muted playsInline aria-hidden /></>
                    : c.kind === 'sound' ? <span className={styles.tileSound} aria-hidden><Music2 size={18} /><small>{c.file.name}</small></span>
                    : <img src={c.url} alt="" draggable={false} />}
                  {clips.length === 1 && c.kind !== 'sound' ? <span className={styles.singleName}>{c.file.name}</span> : null}
                  {c.kind === 'video' && c.seconds !== null && c.seconds > 0 ? <span className={styles.tileTime}>{mmss(c.seconds)}</span> : null}
                  <button type="button" className={styles.tileOff} aria-label={`Remove ${c.file.name}`} disabled={Boolean(busy)} onClick={() => removeClip(c.key)}><X size={12} strokeWidth={2.4} /></button>
                </li>
              ))}
              {more > 0 ? <li className={`${styles.tile} ${styles.tileMore}`}><button type="button" className={drop.moreClips} onClick={() => setAllClips(true)} aria-label={`Show all ${clips.length} clips`}>+{more}</button></li> : null}
            </ul>
          </div>
        ) : (
          <button type="button" className={drop.canvasEmpty} disabled={Boolean(busy)} onClick={() => clipInput.current?.click()}>
            <span className={drop.emptyIcon} aria-hidden><Upload size={20} /></span>
            <strong>Drop your footage here</strong>
            <span>One clip is enough. You can also add photos and music.</span>
            <span className={styles.secondary}>Choose clips</span>
          </button>
        )}
        {skipped ? <p className={drop.skip}>{plural(skipped, 'file')} skipped: only videos, pictures and sounds go in.</p> : null}
        <input ref={clipInput} type="file" accept="video/*,image/*,audio/*" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; addClips(f); }} />

        <div className={styles.editChoice}>
          <fieldset disabled={Boolean(busy)} aria-describedby={`${titleId}-mode`}>
            <legend>Audio</legend>
            {([['auto', 'Auto'], ['voice', 'Keep my voice'], ['music', 'Music reel']] as const).map(([value, label]) => (
              <label key={value}>
                <input type="radio" name={`${titleId}-edit`} value={value} checked={edit === value}
                  onChange={() => { setEdit(value); setError(null); }} />
                <span>{label}</span>
              </label>
            ))}
          </fieldset>
          <p id={`${titleId}-mode`} role="status">{editHelp}</p>
          {musicOnly && <label className={styles.soundtrack}>Soundtrack
            <select value={soundtrack} disabled={Boolean(busy)} onChange={(e) => setSoundtrack(e.target.value as typeof soundtrack)}>
              <option value="match">Match from library</option>
              <option value="none">No music</option>
              <option value="original">Use reference audio</option>
            </select>
          </label>}
        </div>
        <div className={drop.moreBox}>
          <button type="button" className={drop.moreToggle} aria-expanded={moreOpen} onClick={() => setMoreOpen((v) => !v)}>
            <span>{moreOpen ? '−' : '+'}</span> Brief and length <em>{brief.trim() || briefFile || length ? 'added' : 'optional'}</em>
          </button>
          {moreOpen ? (
            <div ref={briefBox} className={drop.moreBody}>
              <textarea
                className={styles.textarea} rows={2} maxLength={20000} disabled={Boolean(busy)} value={brief} onChange={(e) => setBrief(e.target.value)}
                placeholder="What should feel the same? What would you change?" aria-label="Brief"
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
                  <span>Target length</span>
                  <select value={length} disabled={Boolean(busy)} onChange={(e) => setLength(Number(e.target.value))}>
                    {LENGTHS.map((n) => <option key={n} value={n}>{n ? `${n} s` : 'Auto'}</option>)}
                  </select>
                </label>
              </div>
              <input ref={briefInput} type="file" accept=".pptx,.pdf,.txt,.md" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; pickBrief(f); }} />
            </div>
          ) : null}
        </div>

        <footer className={`${styles.actions} ${drop.actions}`}>
          <span className={error ? styles.footError : styles.footNote} role={error ? 'alert' : 'status'}>
            {error ?? (busy ? <><Loader2 size={14} className={styles.spin} aria-hidden />{busy}</> : need ?? 'Follow the edit in chat.')}
          </span>
          <button type="button" className={styles.secondary} onClick={() => checking.current ? checking.current.abort() : onClose()} disabled={Boolean(busy) && !checking.current}>{checking.current ? 'Stop' : 'Cancel'}</button>
          <button type="button" className={styles.primary} onClick={() => void make()} disabled={!ready || Boolean(busy) || linkBad} data-make-reel="">Copy style</button>
        </footer>
      </div>
      )}
    </dialog>
  );
}
