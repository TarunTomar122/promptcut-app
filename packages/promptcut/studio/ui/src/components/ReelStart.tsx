/**
 * "Make it like a reel you love": the home page's second start. A card under New video opens a dialog where the person
 * drops their clips (videos and pictures), gives the reel to copy (a link, or a video file) and, if they like, a brief
 * (words, or a .pptx/.pdf/.txt/.md file) and a length. On "Make my reel" a project is made, everything brought in (the
 * clips into assets/, the reel into assets/inspiration/, the brief file into assets/brief/), Auto Cut's reel route
 * started (POST plugins/autocut/projects/:id/reel; it answers when the reel is made, so it is not waited for) and the
 * editor opened on the project with Modules showing, where the Auto edit panel follows the run by its request id.
 */
import * as React from 'react';
import { Clapperboard, FileText, Link2, Loader2, Paperclip, Plus, Upload, X } from 'lucide-react';
import { api, call } from '@/api';
import { studioHost } from '@/lib/host';
import { openProject } from '@/lib/navigate';
import { usePlugins } from '@/lib/plugins';
import { showModulesNext } from './library/LibraryDrawer';
import styles from './ReelStart.module.css';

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
type Clip = { key: string; file: File; kind: 'video' | 'picture'; url: string; seconds: number | null };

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

/** The home page's card for a reel made like another; it opens the dialog (a drop on it opens it with those clips). */
export function ReelStart() {
  const on = usePlugins().some((p) => p.on && p.id === PLUGIN);
  const [open, setOpen] = React.useState(false);
  const [dropped, setDropped] = React.useState<File[]>([]);
  const [over, setOver] = React.useState(false);
  if (!on) return null;
  return (
    <>
      <button
        type="button" className={styles.card} data-reel-start="" data-over={over || undefined}
        onClick={() => { setDropped([]); setOpen(true); }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
        onDrop={(e) => { e.preventDefault(); setOver(false); setDropped([...e.dataTransfer.files]); setOpen(true); }}
      >
        {/* a reel you love, then yours cut the same way: two phones, the same beats */}
        <span className={styles.cardArt} aria-hidden>
          <span className={styles.phone}><i style={{ height: '22%' }} /><i style={{ height: '12%' }} /><i style={{ height: '30%' }} /><i style={{ height: '18%' }} /></span>
          <span className={styles.arrow} />
          <span className={`${styles.phone} ${styles.phoneYours}`}><i style={{ height: '22%' }} /><i style={{ height: '12%' }} /><i style={{ height: '30%' }} /><i style={{ height: '18%' }} /></span>
        </span>
        <span className={styles.cardBody}>
          <span className={styles.cardKicker}>New reel</span>
          <strong className={styles.cardTitle}>Make it like a reel you love</strong>
          <span className={styles.cardNote}>Drop your clips and a reel to copy the style of — we cut yours to match.</span>
        </span>
        <span className={styles.cardGo}><Plus size={14} aria-hidden /> Make a reel</span>
      </button>
      {open ? <ReelDialog initial={dropped} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ReelDialog({ initial, onClose }: { initial: File[]; onClose: () => void }) {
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
  const [link, setLink] = React.useState('');
  const [linkTouched, setLinkTouched] = React.useState(false);
  const [refFile, setRefFile] = React.useState<{ file: File; seconds: number | null } | null>(null);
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
    const fit = files.filter((f) => f.size > 0 && (isVideo(f) || isPicture(f)));
    setSkipped(files.length - fit.length);
    if (!fit.length) return;
    setError(null);
    setClips((now) => {
      const known = new Set(now.map((c) => `${c.file.name}:${c.file.size}:${c.file.lastModified}`));
      const fresh = fit.filter((f) => !known.has(`${f.name}:${f.size}:${f.lastModified}`)).map((file): Clip => {
        const url = URL.createObjectURL(file);
        urls.current.add(url);
        return { key: `c${(keyed.current += 1)}`, file, kind: isVideo(file) ? 'video' : 'picture', url, seconds: null };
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
    void lengthOf(url).then((n) => { URL.revokeObjectURL(url); setRefFile((now) => (now?.file === file ? { file, seconds: n } : now)); });
  };
  const pickBrief = (file: File | undefined) => {
    if (!file) return;
    if (!BRIEF.test(file.name)) { setError('A brief file can be a .pptx, .pdf, .txt or .md.'); return; }
    setError(null);
    setBriefFile(file);
  };

  const videos = clips.filter((c) => c.kind === 'video');
  const pictures = clips.length - videos.length;
  const reading = videos.some((c) => c.seconds === null);
  const total = videos.reduce((sum, c) => sum + Math.max(0, c.seconds ?? 0), 0);
  const counted = [videos.length ? plural(videos.length, 'video') : '', pictures ? plural(pictures, 'picture') : ''].filter(Boolean).join(' · ');
  const reference = linkOf(link);
  const linkBad = Boolean(link.trim()) && !reference;
  const ready = clips.length > 0 && (Boolean(refFile) || Boolean(reference));
  const need = !clips.length ? 'Add your clips to start' : !refFile && !reference ? 'Add the reel to copy' : null;

  async function make() {
    if (lock.current || !ready) return;
    lock.current = true;
    setError(null);
    let made: string | null = null;
    try {
      setBusy('Making the project…');
      const day = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      const platform = platformOf(reference);
      const project = await api.newProject(`${platform ? `${platform} reel` : 'Reel'} · ${day}`);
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
      setBusy('Starting your reel…');
      const requestId = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `reel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
      const body = { requestId, reference: ref!, ...(brief.trim() ? { brief: brief.trim() } : {}), ...(briefPath ? { briefFile: briefPath } : {}), ...(length ? { length } : {}) };
      try { localStorage.setItem(reelRequestKey(project.id), JSON.stringify(body)); } catch { /* the panel just can't offer to start it again */ }
      /* the route answers when the reel is made: not waited for, but a refusal that comes at once is said here */
      const run = call(`plugins/${PLUGIN}/${base}/reel`, { method: 'POST', json: body });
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
            <span role="status">{clips.length ? `${counted}${videos.length ? ` · ${reading ? 'reading…' : `${mmss(total)} in all`}` : ''}` : 'Videos and pictures'}</span>
          </div>
          {clips.length ? <>
            <ul className={styles.tiles} aria-label="Your clips">
              {tiles.map((c) => (
                <li key={c.key} className={styles.tile} title={c.file.name}>
                  {c.kind === 'video'
                    ? <video src={`${c.url}#t=0.5`} preload="metadata" muted playsInline aria-hidden />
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
              <span>Videos and pictures, as many as you like</span>
              <button type="button" className={styles.secondary} onClick={() => clipInput.current?.click()}>Choose clips</button>
            </div>
          )}
          {skipped ? <p className={styles.skipNote}>{plural(skipped, 'file')} skipped: only videos and pictures go in.</p> : null}
          <input ref={clipInput} type="file" accept="video/*,image/*" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; addClips(f); }} />
        </aside>

        <section className={styles.main}>
          <button type="button" className={styles.close} onClick={onClose} disabled={Boolean(busy)} aria-label="Close"><X size={16} /></button>
          <div className={styles.body}>
            <span className={styles.kicker}>New reel</span>
            <h1 id={titleId} ref={heading} tabIndex={-1} className={styles.title}>Make it like a reel you love</h1>
            <p className={styles.lede}>Drop your clips and a reel to copy the style of — we cut yours to match.</p>

            <div className={styles.field}>
              <label className={styles.label} htmlFor={`${titleId}-link`}>Inspiration reel</label>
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
                {linkTouched && linkBad ? 'That doesn’t look like a link. Copy it from the app’s Share button.' : 'The reel whose pace, cuts and text you want.'}
              </span>
              <input ref={refInput} type="file" accept="video/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; pickRef(f); }} />
            </div>

            <div className={styles.field}>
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
            </div>
          </div>
          <footer className={styles.actions}>
            <span className={error ? styles.footError : styles.footNote} role={error ? 'alert' : 'status'}>
              {error ?? (busy ? <><Loader2 size={14} className={styles.spin} aria-hidden />{busy}</> : need ?? 'Your reel opens in the editor while it’s made.')}
            </span>
            <button type="button" className={styles.secondary} onClick={onClose} disabled={Boolean(busy)}>Cancel</button>
            <button type="button" className={styles.primary} onClick={() => void make()} disabled={!ready || Boolean(busy) || linkBad} data-make-reel="">Make my reel</button>
          </footer>
        </section>
      </div>
    </dialog>
  );
}
