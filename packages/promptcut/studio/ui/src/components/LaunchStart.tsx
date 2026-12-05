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
/** A video's frame size and length, read from its file (zeros and null when it can't be read here). */
function shapeOf(file: File): Promise<{ w: number; h: number; seconds: number | null }> {
  /* a URL of its own for the probe, let go once read (the preview has its own) */
  const url = URL.createObjectURL(file);
  return new Promise<{ w: number; h: number; seconds: number | null }>((resolve) => {
    const v = document.createElement('video');
    const done = (r: { w: number; h: number; seconds: number | null }) => { v.removeAttribute('src'); v.load(); resolve(r); };
    const timer = setTimeout(() => done({ w: 0, h: 0, seconds: null }), 6000);
    v.preload = 'metadata'; v.muted = true;
    v.onloadedmetadata = () => { clearTimeout(timer); done({ w: v.videoWidth, h: v.videoHeight, seconds: Number.isFinite(v.duration) ? v.duration : null }); };
    v.onerror = () => { clearTimeout(timer); done({ w: 0, h: 0, seconds: null }); };
    v.src = url;
  }).finally(() => URL.revokeObjectURL(url));
}
const SCREEN_NAME = /screen ?(recording|record|capture|cast)|screencast|cleanshot|loom|\bkap\b|screenflow|\bobs\b|quicktime/i;
/** A screen recording: named as one, or the shape of a Mac's screen (16:10 and near it), not a camera's (16:9, 9:16, 4:3). */
export const looksLikeScreen = (name: string, w: number, h: number) => SCREEN_NAME.test(name.replace(/[_\-.]+/g, ' ')) || (w > h && h > 0 && w / h > 1.45 && w / h < 1.72);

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

  /* the talk and the screen recordings as one, so a sort, a swap or a move is one change of both; `sure`: the talk
     was the only fitting video (else it is a suggestion, said so) */
  type Board = { talk: Picked | null; screens: Picked[]; sure: boolean };
  const [board, setBoard] = React.useState<Board>({ talk: null, screens: [], sure: true });
  const { talk, screens } = board;
  const [name, setName] = React.useState('');
  const [logo, setLogo] = React.useState<Picked | null>(null);
  const [note, setNote] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(0);
  const [showAll, setShowAll] = React.useState(false);
  const lock = React.useRef(false);

  React.useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    heading.current?.focus();
    return () => element.close();
  }, []);

  /* the previews' object URLs: made when a file comes in, let go once nothing shows it any more (and with the dialog) */
  const urls = React.useRef(new Set<string>());
  const picked = React.useCallback((file: File, seconds: number | null = null): Picked => {
    const url = URL.createObjectURL(file);
    urls.current.add(url);
    return { key: `f${(keyed.current += 1)}`, file, url, seconds };
  }, []);
  React.useEffect(() => {
    const shown = new Set([talk?.url, logo?.url, ...screens.map((x) => x.url)].filter(Boolean));
    for (const url of [...urls.current]) if (!shown.has(url)) { URL.revokeObjectURL(url); urls.current.delete(url); }
  }, [talk, screens, logo, pending]);
  React.useEffect(() => () => { for (const url of urls.current) URL.revokeObjectURL(url); }, []);

  /* one of the screens is the talk after all (the talk, if any, joins the screens) */
  const makeTalk = (key: string) => setBoard((now) => {
    const chosen = now.screens.find((x) => x.key === key);
    if (!chosen) return now;
    return { talk: chosen, screens: [...now.screens.filter((x) => x.key !== key), ...(now.talk ? [now.talk] : [])], sure: true };
  });
  /* the talk is a screen recording: moved there, unless the screens are full */
  const talkIsScreen = () => {
    if (board.talk && board.screens.length >= MOST_RECORDINGS) { setNote(`The screens are full (${MOST_RECORDINGS}): remove one first.`); return; }
    setBoard((now) => (now.talk && now.screens.length < MOST_RECORDINGS ? { talk: null, screens: [...now.screens, now.talk], sure: true } : now));
  };

  /* files dropped or chosen, sorted in the order they came, each batch against the board as it is then: pictures are
     the logo; a video named as a screen recording or shaped like a Mac's screen is one; of the others, the longest
     readable one is the talk if there is none yet (a suggestion when there were several), the rest join the screens.
     Nothing twice, never more than MOST_RECORDINGS screens. */
  const queue = React.useRef<Promise<void>>(Promise.resolve());
  const sortIn = React.useCallback((files: File[], only?: 'screens') => {
    const videos = files.filter((f) => f.size > 0 && isVideo(f));
    const pictures = only ? [] : files.filter((f) => f.size > 0 && !isVideo(f) && isPicture(f));
    const skipped = files.length - videos.length - pictures.length;
    setError(null);
    setNote(skipped ? `${plural(skipped, 'file')} skipped: ${only ? 'screen recordings are videos' : 'only videos and pictures go in'}.` : null);
    if (pictures[0]) setLogo(picked(pictures[0]));
    if (!videos.length) return;
    setPending((n) => n + 1);
    queue.current = queue.current.then(async () => {
      const seen = await Promise.all(videos.map(async (file) => {
        const shape = await shapeOf(file);
        return { file, seconds: shape.seconds, screen: only === 'screens' || looksLikeScreen(file.name, shape.w, shape.h) };
      }));
      const made = seen.map((v) => ({ ...v, p: picked(v.file, v.seconds ?? -1) }));
      let left = 0, noTalk = false;
      setBoard((now) => {
        const known = new Set([now.talk, ...now.screens].filter(Boolean).map((x) => fileKey(x!.file)));
        const fresh = made.filter((v) => { const k = fileKey(v.file); if (known.has(k)) return false; known.add(k); return true; });
        const cams = fresh.filter((v) => !v.screen && v.seconds !== null).sort((a, b) => (b.seconds ?? 0) - (a.seconds ?? 0));
        const take = now.talk ? null : cams[0] ?? null;
        const room = Math.max(0, MOST_RECORDINGS - now.screens.length);
        const rest = fresh.filter((v) => v !== take).map((v) => v.p);
        left = Math.max(0, rest.length - room);
        noTalk = !now.talk && !take;
        return {
          talk: take ? take.p : now.talk,
          screens: [...now.screens, ...rest.slice(0, room)],
          sure: take ? fresh.filter((v) => !v.screen).length === 1 : now.sure,
        };
      });
      if (left) setNote(`Up to ${MOST_RECORDINGS} screen recordings: ${plural(left, 'video')} left out.`);
      else if (noTalk) setNote('No video of you talking found. Press “This is me” on the one where you talk, or add it.');
    }).finally(() => setPending((n) => n - 1));
  }, [picked]);
  React.useEffect(() => { if (initial.length) sortIn(initial); }, [initial, sortIn]);

  const pickTalk = (file: File | undefined) => {
    if (!file) return;
    if (!isVideo(file) || file.size === 0) { setError('Your talk has to be a video.'); return; }
    setError(null);
    const p = picked(file);
    setBoard((now) => ({ ...now, talk: p, sure: true }));
  };
  const addScreens = (files: File[]) => sortIn(files, 'screens');
  const pickLogo = (file: File | undefined) => {
    if (!file) return;
    if (!isPicture(file) || isVideo(file) || file.size === 0) { setError('The logo has to be a picture (a PNG, JPEG or similar).'); return; }
    setError(null);
    setLogo(picked(file));
  };
  const removeScreen = (key: string) => setBoard((now) => ({ ...now, screens: now.screens.filter((x) => x.key !== key) }));

  /* a video's length read late (picked by hand) */
  const unread = [talk, ...screens].find((p) => p && p.seconds === null) ?? null;
  React.useEffect(() => {
    if (!unread) return undefined;
    let live = true;
    void lengthOf(unread.url).then((n) => {
      if (!live) return;
      const seconds = n ?? -1;
      setBoard((now) => ({ ...now, talk: now.talk?.key === unread.key ? { ...now.talk, seconds } : now.talk, screens: now.screens.map((x) => (x.key === unread.key ? { ...x, seconds } : x)) }));
    });
    return () => { live = false; };
  }, [unread]);

  const product = name.trim().slice(0, NAME_LENGTH);
  const ready = Boolean(talk) && pending === 0;

  async function make() {
    if (lock.current || !talk || pending) return;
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

  const canDrop = (e: React.DragEvent) => !busy && e.dataTransfer.types.includes('Files');
  const [over, setOver] = React.useState(false);
  const allInput = React.useRef<HTMLInputElement>(null);
  const empty = !talk && !screens.length && !logo && !pending;
  return (
    <dialog
      ref={dialog} className={`${reel.dialog} ${styles.dialog}`} aria-labelledby={titleId} data-launch-dialog=""
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); } }}
    >
      <div
        className={styles.wrap} data-over={over || undefined}
        onDragOver={(e) => { if (canDrop(e)) { e.preventDefault(); setOver(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) sortIn([...e.dataTransfer.files]); }}
      >
        <button type="button" className={reel.close} onClick={onClose} disabled={Boolean(busy)} aria-label="Close"><X size={16} /></button>
        <div className={styles.head}>
          <h1 id={titleId} ref={heading} tabIndex={-1} className={styles.title}>Drop everything for your launch</h1>
          <p className={styles.sub}>Your talk, screen recordings, a logo. We’ll work out which is which.</p>
        </div>

        {empty ? (
          <button type="button" className={styles.canvasEmpty} disabled={Boolean(busy)} onClick={() => allInput.current?.click()}>
            <span className={styles.emptyIcon} aria-hidden><Upload size={20} /></span>
            <strong>Drop your files here</strong>
            <span>The video of you talking about your product is the one we need. Screen recordings and a logo are optional.</span>
            <span className={reel.secondary}>Choose files</span>
          </button>
        ) : (
          <div className={styles.canvas}>
            <div className={styles.slot} data-kind="talk">
              <b>You talking</b>
              {talk ? <>
                <div className={styles.thumb} title={talk.file.name}>
                  <video src={`${talk.url}#t=1`} preload="metadata" muted playsInline aria-hidden />
                </div>
                <span className={styles.fileName} title={talk.file.name}>{talk.file.name}</span>
                <span className={styles.slotFoot}>
                  <span className={styles.tag} data-guess={board.sure ? undefined : ''}>{board.sure ? 'found' : 'suggested'}{talk.seconds && talk.seconds > 0 ? ` · ${mmss(talk.seconds)}` : ''}</span>
                  <button type="button" className={styles.link} disabled={Boolean(busy)} onClick={talkIsScreen}>{board.sure ? 'Not me' : 'Change'}</button>
                </span>
              </> : (
                <button type="button" className={styles.slotEmpty} disabled={Boolean(busy)} onClick={() => talkInput.current?.click()}>
                  <Plus size={16} aria-hidden />Add the video of you talking
                </button>
              )}
            </div>

            <div className={styles.slot} data-kind="screens">
              <b>Your screens</b>
              {screens.length ? <>
                <ul className={styles.mini} aria-label="Screen recordings">
                  {(showAll || screens.length <= 4 ? screens : screens.slice(0, 3)).map((x) => (
                    <li key={x.key} title={x.file.name}>
                      <video src={`${x.url}#t=0.5`} preload="metadata" muted playsInline aria-hidden />
                      {(
                        <span className={styles.miniActs}>
                          <button type="button" disabled={Boolean(busy)} aria-label={`Use ${x.file.name} as the video of you talking`} onClick={() => makeTalk(x.key)}>This is me</button>
                          <button type="button" aria-label={`Remove ${x.file.name}`} disabled={Boolean(busy)} onClick={() => removeScreen(x.key)}><X size={11} strokeWidth={2.4} /></button>
                        </span>
                      )}
                    </li>
                  ))}
                  {!showAll && screens.length > 4 ? <li><button type="button" className={styles.more} onClick={() => setShowAll(true)} aria-label={`Show all ${screens.length} recordings`}>+{screens.length - 3}</button></li> : null}
                </ul>
                <span className={styles.slotFoot}>
                  <span className={styles.tag}>{plural(screens.length, 'recording')}</span>
                  {screens.length < MOST_RECORDINGS ? <button type="button" className={styles.link} disabled={Boolean(busy)} onClick={() => screenInput.current?.click()}>Add</button> : null}
                </span>
              </> : (
                <button type="button" className={styles.slotEmpty} disabled={Boolean(busy)} onClick={() => screenInput.current?.click()}>
                  <Plus size={16} aria-hidden />Screen recordings<em>optional</em>
                </button>
              )}
            </div>

            <div className={styles.slot} data-kind="logo">
              <b>Logo</b>
              {logo ? <>
                <div className={`${styles.thumb} ${styles.logoBox}`}><img src={logo.url} alt="" draggable={false} /></div>
                <span className={styles.slotFoot}>
                  <span className={styles.tag}>{logo.file.name.replace(/\.[^.]+$/, '').slice(0, 18)}</span>
                  <button type="button" className={styles.link} disabled={Boolean(busy)} onClick={() => setLogo(null)}>Remove</button>
                </span>
              </> : (
                <button type="button" className={styles.slotEmpty} disabled={Boolean(busy)} onClick={() => logoInput.current?.click()}>
                  <ImageIcon size={16} aria-hidden />Logo<em>optional</em>
                </button>
              )}
            </div>
          </div>
        )}

        <label className={styles.nameRow}>
          <span>Ends on</span>
          <input
            type="text" spellCheck={false} autoComplete="off" maxLength={NAME_LENGTH} disabled={Boolean(busy)}
            placeholder="your product’s name" value={name}
            onChange={(e) => { setName(e.target.value); setError(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void make(); } }}
          />
          <em>{product ? '' : 'or we take it from what you say'}</em>
        </label>

        <footer className={`${reel.actions} ${styles.actions}`}>
          <span className={error ? reel.footError : reel.footNote} role={error ? 'alert' : 'status'}>
            {error ?? (busy ? <><Loader2 size={14} className={reel.spin} aria-hidden />{busy}</> : pending ? <><Loader2 size={14} className={reel.spin} aria-hidden />Reading your files…</> : note ?? (!ready ? 'Add the video of you talking to start' : 'Takes a few minutes. It opens in the editor while it’s made.'))}
          </span>
          <button type="button" className={reel.secondary} onClick={onClose} disabled={Boolean(busy)}>Cancel</button>
          <button type="button" className={`${reel.primary} ${styles.go}`} onClick={() => void make()} disabled={!ready || Boolean(busy)} data-make-launch="">Make my launch film</button>
        </footer>

        <input ref={allInput} type="file" accept="video/*,image/*" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) sortIn(f); }} />
        <input ref={talkInput} type="file" accept="video/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; pickTalk(f); }} />
        <input ref={screenInput} type="file" accept="video/*" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; addScreens(f.filter((x) => x.size > 0 && isVideo(x))); }} />
        <input ref={logoInput} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; pickLogo(f); }} />
      </div>
    </dialog>
  );
}
