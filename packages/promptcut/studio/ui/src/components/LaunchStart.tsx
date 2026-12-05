/**
 * The Launch film template: a card in the home page's Templates row that opens a dialog where the person gives the video
 * of them talking about their product (needed), screen recordings of the product, its name and a logo (each if they
 * like). On "Make my launch film" a project is made, everything brought in (the talk into assets/, the recordings into
 * assets/screens/, the logo into assets/brand/), Auto Cut's launch route started (POST plugins/autocut/projects/:id/launch;
 * it answers when the film is made, so it is not waited for) and the editor opened on the project with Modules showing,
 * where the Auto edit panel follows the run by its request id. The dialog is ReelStart's, its chrome shared.
 */
import * as React from 'react';
import { Image as ImageIcon, Loader2, Plus, Upload, X } from 'lucide-react';
import { api, call } from '@/api';
import { openProject } from '@/lib/navigate';
import { usePlugins } from '@/lib/plugins';
import { showModulesNext } from './library/LibraryDrawer';
import { bringIn, isPicture, isVideo, lengthOf, mmss, QUICK_ANSWER_MS } from './ReelStart';
import cards from './DropStart.module.css';
import reel from './ReelStart.module.css';
import styles from './LaunchStart.module.css';
import { pictureOfTwo } from './DropStart';

const PLUGIN = 'autocut';
/* what the launch route takes (server.mjs LAUNCH_INPUT) */
const MOST_RECORDINGS = 20;
const NAME_LENGTH = 80;
/** The request the launch film was started with, kept per project so the Auto edit panel can start it again after a failure. */
export const launchRequestKey = (projectId: string) => `promptcut.launch.${projectId}`;

type Picked = { key: string; file: File; url: string; seconds: number | null };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const fileKey = (f: File) => `${f.name}:${f.size}:${f.lastModified}`;

/** The Templates row's card for a launch film; it opens the dialog (videos dropped on it open it with them). */
export function LaunchStart() {
  const on = usePlugins().some((p) => p.on && p.id === PLUGIN);
  const [open, setOpen] = React.useState(false);
  const [dropped, setDropped] = React.useState<File[]>([]);
  const [over, setOver] = React.useState(false);
  const [art] = React.useState(pictureOfTwo);
  if (!on) return null;
  return (
    <>
      <button
        type="button" className={cards.template} data-template="launch-film" data-launch-start="" data-over={over || undefined}
        onClick={() => { setDropped([]); setOpen(true); }}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
        onDrop={(e) => { e.preventDefault(); setOver(false); setDropped([...e.dataTransfer.files]); setOpen(true); }}
      >
        <span className={cards.templateArt} aria-hidden>
          <img src={`/api/plugins/${PLUGIN}/templates/launch-poster-${art}.jpg`} alt="" draggable={false} />
          <span className={cards.templateUse}>Use template</span>
          <span className={cards.templateText}>
            <span className={cards.templateName}>Launch film</span>
            <span className={cards.templateAbout}>Archive film · your screens · your product</span>
          </span>
        </span>
      </button>
      {open ? <LaunchDialog initial={dropped} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

export function LaunchDialog({ initial, onClose }: { initial: File[]; onClose: () => void }) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const heading = React.useRef<HTMLHeadingElement>(null);
  const titleId = React.useId();
  const talkInput = React.useRef<HTMLInputElement>(null);
  const screenInput = React.useRef<HTMLInputElement>(null);
  const logoInput = React.useRef<HTMLInputElement>(null);
  const keyed = React.useRef(0);

  const [talk, setTalk] = React.useState<Picked | null>(null);
  const [talkOver, setTalkOver] = React.useState(false);
  const [screens, setScreens] = React.useState<Picked[]>([]);
  const [screensOver, setScreensOver] = React.useState(false);
  const [name, setName] = React.useState('');
  const [logo, setLogo] = React.useState<Picked | null>(null);
  const [logoOver, setLogoOver] = React.useState(false);
  const [note, setNote] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const lock = React.useRef(false);

  React.useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    heading.current?.focus();
    return () => element.close();
  }, []);

  /* the object URLs the previews show, let go with the dialog */
  const urls = React.useRef(new Set<string>());
  React.useEffect(() => () => { for (const url of urls.current) URL.revokeObjectURL(url); }, []);
  const picked = React.useCallback((file: File): Picked => {
    const url = URL.createObjectURL(file);
    urls.current.add(url);
    return { key: `f${(keyed.current += 1)}`, file, url, seconds: null };
  }, []);
  const letGo = (p: Picked | null) => { if (p) { URL.revokeObjectURL(p.url); urls.current.delete(p.url); } };

  const addScreens = React.useCallback((files: File[]) => {
    setScreens((now) => {
      const known = new Set(now.map((s) => fileKey(s.file)));
      const fresh = files.filter((f) => !known.has(fileKey(f)));
      const room = Math.max(0, MOST_RECORDINGS - now.length);
      if (fresh.length > room) setNote(`Up to ${MOST_RECORDINGS} screen recordings: ${plural(fresh.length - room, 'video')} left out.`);
      return [...now, ...fresh.slice(0, room).map(picked)];
    });
  }, [picked]);

  /* files dropped anywhere at the start (the card, the talk's pane): the first video is the talk, the other videos the
     screen recordings, a picture the logo */
  const sortIn = React.useCallback((files: File[], hasTalk: boolean) => {
    const videos = files.filter((f) => f.size > 0 && isVideo(f));
    const pictures = files.filter((f) => f.size > 0 && !isVideo(f) && isPicture(f));
    const skipped = files.length - videos.length - pictures.length;
    setError(null);
    setNote(skipped ? `${plural(skipped, 'file')} skipped: only videos and pictures go in.` : null);
    const rest = hasTalk ? videos : videos.slice(1);
    if (!hasTalk && videos[0]) setTalk(picked(videos[0]));
    if (rest.length) addScreens(rest);
    if (pictures[0]) setLogo((now) => { letGo(now); return picked(pictures[0]!); });
  }, [addScreens, picked]);
  React.useEffect(() => { if (initial.length) sortIn(initial, false); }, [initial, sortIn]);

  const pickTalk = (file: File | undefined) => {
    if (!file) return;
    if (!isVideo(file) || file.size === 0) { setError('Your talk has to be a video.'); return; }
    setError(null);
    setTalk((now) => { letGo(now); return picked(file); });
  };
  const pickLogo = (file: File | undefined) => {
    if (!file) return;
    if (!isPicture(file) || isVideo(file) || file.size === 0) { setError('The logo has to be a picture (a PNG, JPEG or similar).'); return; }
    setError(null);
    setLogo((now) => { letGo(now); return picked(file); });
  };
  const removeScreen = (key: string) => setScreens((now) => {
    letGo(now.find((s) => s.key === key) ?? null);
    return now.filter((s) => s.key !== key);
  });

  /* each video's length, read one at a time */
  const unread = [talk, ...screens].find((p) => p && p.seconds === null) ?? null;
  React.useEffect(() => {
    if (!unread) return undefined;
    let live = true;
    void lengthOf(unread.url).then((n) => {
      if (!live) return;
      const seconds = n ?? -1;
      setTalk((now) => (now?.key === unread.key ? { ...now, seconds } : now));
      setScreens((now) => now.map((s) => (s.key === unread.key ? { ...s, seconds } : s)));
    });
    return () => { live = false; };
  }, [unread]);

  const product = name.trim().slice(0, NAME_LENGTH);
  const ready = Boolean(talk);

  async function make() {
    if (lock.current || !talk) return;
    lock.current = true;
    setError(null);
    let made: string | null = null;
    try {
      setBusy('Making the project…');
      const day = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      const project = await api.newProject(`${product ? `${product} launch film` : 'Launch film'} · ${day}`);
      made = project.id;
      const base = `projects/${encodeURIComponent(project.id)}`;
      setBusy('Bringing in your talk…');
      const source = (await bringIn(base, [talk.file], 'assets'))[0];
      if (!source) throw new Error('Your talk could not be brought in.');
      let recordings: string[] = [];
      if (screens.length) {
        setBusy(screens.length > 1 ? `Bringing in ${screens.length} screen recordings…` : 'Bringing in your screen recording…');
        recordings = await bringIn(base, screens.map((s) => s.file), 'assets/screens',
          (file, i) => setBusy(`Bringing in ${file.name} (${i + 1}/${screens.length})…`));
        if (!recordings.length) throw new Error('Your screen recordings could not be brought in.');
      }
      let logoPath: string | undefined;
      if (logo) {
        setBusy('Bringing in your logo…');
        logoPath = (await bringIn(base, [logo.file], 'assets/brand'))[0];
        if (!logoPath) throw new Error('Your logo could not be brought in.');
      }
      setBusy('Starting your launch film…');
      const requestId = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `launch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
      const body = { requestId, source, ...(recordings.length ? { screenRecordings: recordings } : {}), ...(product ? { name: product } : {}), ...(logoPath ? { logo: logoPath } : {}) };
      try { localStorage.setItem(launchRequestKey(project.id), JSON.stringify(body)); } catch { /* the panel just can't offer to start it again */ }
      /* the route answers when the film is made: not waited for, but a refusal that comes at once is said here */
      const run = call(`plugins/${PLUGIN}/${base}/launch`, { method: 'POST', json: body });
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
      /* a project left without its film is taken away again; everything picked stays here to try again */
      if (made) {
        try { localStorage.removeItem(launchRequestKey(made)); } catch { /* nothing kept */ }
        await api.deleteProject(made).catch(() => {});
      }
    } finally {
      setBusy(null);
      lock.current = false;
    }
  }

  const filesOf = (e: React.DragEvent) => [...e.dataTransfer.files];
  const canDrop = (e: React.DragEvent) => !busy && e.dataTransfer.types.includes('Files');
  return (
    <dialog
      ref={dialog} className={reel.dialog} aria-labelledby={titleId} data-launch-dialog=""
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); } }}
    >
      <div className={reel.frame}>
        {/* the talk: the pane at the left, the whole of it takes a drop */}
        <aside
          className={reel.clips} data-over={talkOver || undefined} aria-label="Your talk"
          onDragOver={(e) => { if (canDrop(e)) { e.preventDefault(); setTalkOver(true); } }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setTalkOver(false); }}
          onDrop={(e) => {
            e.preventDefault(); setTalkOver(false);
            if (busy) return;
            const files = filesOf(e);
            /* one video: the talk (replacing it); more: sorted in as at the start */
            if (files.filter(isVideo).length === 1 && files.length === 1) pickTalk(files[0]);
            else sortIn(files, Boolean(talk));
          }}
        >
          <div className={reel.clipsHead}>
            <strong>Your talk</strong>
            <span role="status" className={styles.talkName} title={talk?.file.name}>{talk ? talk.file.name : 'One video of you talking'}</span>
          </div>
          {talk ? <>
            <div className={styles.talk} title={talk.file.name}>
              <video src={`${talk.url}#t=1`} preload="metadata" muted playsInline aria-hidden />
              {talk.seconds !== null && talk.seconds > 0 ? <span className={reel.tileTime}>{mmss(talk.seconds)}</span> : null}
            </div>
            <div className={reel.clipsFoot}>
              <button type="button" className={reel.quiet} disabled={Boolean(busy)} onClick={() => talkInput.current?.click()}>Replace</button>
              <button type="button" className={reel.quiet} disabled={Boolean(busy)} onClick={() => setTalk((now) => { letGo(now); return null; })}>Remove</button>
            </div>
            <p className={styles.paneNote}>Your voice runs through the whole film, cleaned up. Your face comes back on the key lines.</p>
          </> : (
            <div className={reel.zone}>
              <span className={reel.zoneIcon} aria-hidden><Upload size={18} /></span>
              <strong>Drop the video of you talking</strong>
              <span>About your product, straight to camera</span>
              <button type="button" className={reel.secondary} disabled={Boolean(busy)} onClick={() => talkInput.current?.click()}>Choose video</button>
            </div>
          )}
          <input ref={talkInput} type="file" accept="video/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; pickTalk(f); }} />
        </aside>

        <section className={reel.main}>
          <button type="button" className={reel.close} onClick={onClose} disabled={Boolean(busy)} aria-label="Close"><X size={16} /></button>
          <div className={reel.body}>
            <span className={reel.kicker}>Template</span>
            <h1 id={titleId} ref={heading} tabIndex={-1} className={reel.title}>Make a launch film</h1>
            <p className={`${reel.lede} ${styles.lede}`}>
              Old public-domain film from the Internet Archive, cut to what you say. Your screen recordings where you talk
              about the product, your face on the key lines, and it ends on your product’s name. Takes a few minutes.
            </p>

            <div className={reel.field}>
              <span className={reel.label} id={`${titleId}-screens`}>Screen recordings of your product <em>optional</em></span>
              <div
                className={styles.screens} data-over={screensOver || undefined} data-empty={screens.length ? undefined : ''}
                role="group" aria-labelledby={`${titleId}-screens`} aria-describedby={`${titleId}-screens-note`}
                onDragOver={(e) => { if (canDrop(e)) { e.preventDefault(); e.stopPropagation(); setScreensOver(true); } }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setScreensOver(false); }}
                onDrop={(e) => {
                  e.preventDefault(); e.stopPropagation(); setScreensOver(false);
                  if (busy) return;
                  const files = filesOf(e), videos = files.filter((f) => f.size > 0 && isVideo(f));
                  setNote(files.length > videos.length ? `${plural(files.length - videos.length, 'file')} skipped: screen recordings are videos.` : null);
                  addScreens(videos);
                }}
              >
                {screens.length ? <>
                  <ul className={styles.shots} aria-label="Screen recordings">
                    {screens.map((s) => (
                      <li key={s.key} className={styles.shot} title={s.file.name}>
                        <video src={`${s.url}#t=0.5`} preload="metadata" muted playsInline aria-hidden />
                        {s.seconds !== null && s.seconds > 0 ? <span className={reel.tileTime}>{mmss(s.seconds)}</span> : null}
                        <button type="button" className={reel.tileOff} aria-label={`Remove ${s.file.name}`} disabled={Boolean(busy)} onClick={() => removeScreen(s.key)}><X size={12} strokeWidth={2.4} /></button>
                      </li>
                    ))}
                  </ul>
                  {screens.length < MOST_RECORDINGS ? (
                    <button type="button" className={styles.addShot} disabled={Boolean(busy)} onClick={() => screenInput.current?.click()} aria-label="Add screen recordings"><Plus size={16} aria-hidden /></button>
                  ) : null}
                </> : <>
                  <span className={styles.screensHint}>Drop screen recordings here</span>
                  <button type="button" className={reel.secondary} disabled={Boolean(busy)} onClick={() => screenInput.current?.click()}>Choose videos</button>
                </>}
              </div>
              <span id={`${titleId}-screens-note`} className={reel.fieldNote}>
                {screens.length ? `${plural(screens.length, 'recording')} · shown where you talk about the product.` : 'Shown where you talk about the product. Without them, archive film fills those lines.'}
              </span>
              <input ref={screenInput} type="file" accept="video/*" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; addScreens(f.filter((x) => x.size > 0 && isVideo(x))); }} />
            </div>

            <div className={styles.pair}>
              <div className={reel.field}>
                <label className={reel.label} htmlFor={`${titleId}-name`}>Product name <em>optional</em></label>
                <span className={reel.input}>
                  <input
                    id={`${titleId}-name`} type="text" spellCheck={false} autoComplete="off" maxLength={NAME_LENGTH} disabled={Boolean(busy)}
                    placeholder="e.g. Trace" value={name} aria-describedby={`${titleId}-name-note`}
                    onChange={(e) => { setName(e.target.value); setError(null); }}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void make(); } }}
                  />
                </span>
                <span id={`${titleId}-name-note`} className={reel.fieldNote}>The film ends on it. Left empty, it’s taken from what you say.</span>
              </div>

              <div className={reel.field}>
                <span className={reel.label} id={`${titleId}-logo`}>Logo <em>optional</em></span>
                <div
                  className={styles.logoRow} data-over={logoOver || undefined} role="group" aria-labelledby={`${titleId}-logo`} aria-describedby={`${titleId}-logo-note`}
                  onDragOver={(e) => { if (canDrop(e)) { e.preventDefault(); e.stopPropagation(); setLogoOver(true); } }}
                  onDragLeave={() => setLogoOver(false)}
                  onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setLogoOver(false); if (!busy) pickLogo(e.dataTransfer.files[0]); }}
                >
                  {logo ? (
                    <div className={`${reel.chip} ${styles.logoChip}`}>
                      <img src={logo.url} alt="" className={styles.logoThumb} draggable={false} />
                      <span className={reel.chipName}>{logo.file.name}</span>
                      <button type="button" aria-label="Remove the logo" disabled={Boolean(busy)} onClick={() => setLogo((now) => { letGo(now); return null; })}><X size={13} /></button>
                    </div>
                  ) : (
                    <button type="button" className={`${reel.secondary} ${styles.logoPick}`} disabled={Boolean(busy)} onClick={() => logoInput.current?.click()}>
                      <ImageIcon size={14} aria-hidden /> Choose a picture
                    </button>
                  )}
                </div>
                <span id={`${titleId}-logo-note`} className={reel.fieldNote}>Shown with the name at the end.</span>
                <input ref={logoInput} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; pickLogo(f); }} />
              </div>
            </div>
          </div>
          <footer className={reel.actions}>
            <span className={error ? reel.footError : reel.footNote} role={error ? 'alert' : 'status'}>
              {error ?? (busy ? <><Loader2 size={14} className={reel.spin} aria-hidden />{busy}</> : !ready ? 'Add the video of you talking to start' : note ?? 'It opens in the editor while it’s made.')}
            </span>
            <button type="button" className={reel.secondary} onClick={onClose} disabled={Boolean(busy)}>Cancel</button>
            <button type="button" className={`${reel.primary} ${styles.go}`} onClick={() => void make()} disabled={!ready || Boolean(busy)} data-make-launch="">Make my launch film</button>
          </footer>
        </section>
      </div>
    </dialog>
  );
}
