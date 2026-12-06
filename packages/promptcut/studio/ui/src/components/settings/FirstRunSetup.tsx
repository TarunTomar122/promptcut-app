import React from 'react';
import { AudioLines, Bot, Loader2, Check, Clapperboard, Copy, Link2, Music2, Film, FolderOpen, Laugh, Layers3, Mic, MousePointer2, Scissors, Sparkle, X } from 'lucide-react';
import { usePlugins } from '@/lib/plugins';
import { call } from '@/api';
import { useHostAgents } from '@/lib/host-agents';
import type { HostFfmpegStatus, StudioHost } from '@/lib/host';
import { sizeText } from '@/lib/local-models';
import styles from './FirstRunSetup.module.css';

type Speech = { missingTool: true } | { missingTool?: false; name: string; bytes: number; ready: boolean; received?: number; installed?: boolean; error?: string };
type SetupReadiness = 'waiting' | 'ready' | 'without-speech';
type Onboarding = NonNullable<StudioHost['onboarding']>;
const TIPS = [
  [FolderOpen, 'Start a video', 'Drop footage on the home page, pick a template, or paste a reel or YouTube video to make yours like it.'],
  [MousePointer2, 'Tell the chat what to change', 'Write all your notes in one message: drop a shot, use your new clips, flip your face. Drag across the timeline to ask about a moment.'],
  [Film, 'Add your B-roll', 'Put your own clips in Media and they’re placed where they fit. Yellow bands mark spots that still need visuals.'],
  [Layers3, 'Tune the edit', 'Modules on the left turn cuts, look, captions and sound on or off.'],
] as const;
const FEATURES = [
  [Scissors, 'Cuts', 'Ums, silences and retakes'],
  [AudioLines, 'Sound', 'Clean voice, music mixed'],
  [Sparkle, 'B-roll', 'Your clips placed, spots marked'],
  [Copy, 'Make it like that', 'A reel or YouTube video’s style'],
] as const;
const STEPS = [
  ['Welcome', 'What Promptcut does'],
  ['Set up', 'Speech model and chat'],
  ['The basics', 'Four things to know'],
] as const;

export function FirstRunSetup({ host, resume, onAgents, onClose }: {
  host: Onboarding; resume: boolean; onAgents: () => void; onClose: () => void;
}) {
  const [step, setStep] = React.useState(resume ? 1 : 0);
  const [saving, setSaving] = React.useState(false);
  const [saveFailed, setSaveFailed] = React.useState(false);
  const [readiness, setReadiness] = React.useState<SetupReadiness>('waiting');
  const dialog = React.useRef<HTMLDialogElement>(null);
  const heading = React.useRef<HTMLHeadingElement>(null);
  const titleId = React.useId();
  const starter = usePlugins().find((p) => p.on && p.footageStart);
  /* the welcome's picture: one of two, a different one now and then */
  const [art] = React.useState(() => 1 + Math.floor(Math.random() * 2));
  const poster = starter ? `/api/plugins/${encodeURIComponent(starter.id)}/templates/welcome-${art}.jpg` : null;

  React.useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  React.useLayoutEffect(() => heading.current?.focus(), [step]);

  async function finish() {
    setSaving(true);
    setSaveFailed(false);
    try { await host.finish(); onClose(); }
    catch { setSaveFailed(true); setSaving(false); }
  }

  const next = step === 0 ? () => setStep(1) : step === 1 ? () => setStep(2) : () => void finish();
  const continueLabel = readiness === 'without-speech' ? 'Continue without speech' : 'Continue';
  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}>
      <div className={styles.frame}>
        <aside className={styles.rail}>
          <span className={styles.brand}><span className={styles.logo} aria-hidden><Scissors size={14} strokeWidth={2.2} /></span>Promptcut</span>
          <ol className={styles.steps}>
            {STEPS.map(([name, note], i) => (
              <li key={name} data-state={i < step ? 'done' : i === step ? 'current' : 'next'} aria-current={i === step ? 'step' : undefined}>
                <span className={styles.stepMark}>{i < step ? <Check size={12} strokeWidth={3} aria-hidden /> : i + 1}</span>
                <span className={styles.stepText}><strong>{name}</strong><small>{note}</small></span>
              </li>
            ))}
          </ol>
          <p className={styles.railNote}>You can change all of this later in Settings.</p>
        </aside>
        <section className={styles.main}>
          <button type="button" className={styles.close} onClick={onClose} disabled={saving} aria-label="Close setup"><X size={16} /></button>
          <div className={styles.body}>
            {step === 0 && <>
              <div className={styles.hero} aria-hidden>{poster ? <img src={poster} alt="" draggable={false} /> : null}</div>
              <h1 id={titleId} ref={heading} tabIndex={-1} className={styles.title}>Edit talking-head videos, the fast way</h1>
              <p className={styles.lede}>Drop your raw footage, or copy the style of a reel or YouTube video you love. Promptcut cuts it, cleans the sound and places your B-roll. Then you edit by chatting.</p>
              <ul className={styles.features}>
                {FEATURES.map(([Icon, name, note]) => <li key={name}><Icon size={16} aria-hidden /><span><strong>{name}</strong><small>{note}</small></span></li>)}
              </ul>
            </>}
            {step === 1 && <>
              <h1 id={titleId} ref={heading} tabIndex={-1} className={styles.title}>Set up Promptcut</h1>
              <p className={styles.lede}>A few things it needs, downloaded once. Everything runs on this Mac.</p>
              <Requirements host={host} onAgents={onAgents} onReady={setReadiness} gifs={resume} />
            </>}
            {step === 2 && <>
              <h1 id={titleId} ref={heading} tabIndex={-1} className={styles.title}>The basics</h1>
              <p className={styles.lede}>Four things worth knowing before your first edit.</p>
              <ul className={styles.tips}>{TIPS.map(([Icon, name, text]) => (
                <li key={name}><span className={styles.tipIcon}><Icon size={16} aria-hidden /></span><strong>{name}</strong><small>{text}</small></li>
              ))}</ul>
              {saveFailed && <p className={styles.error} role="alert">Couldn’t save setup. Try again.</p>}
            </>}
          </div>
          <footer className={styles.actions}>
            <span className={styles.footNote}>{`Step ${step + 1} of ${STEPS.length}`}</span>
            {step > 0 ? <button className={styles.secondary} onClick={() => { setReadiness('waiting'); setStep(step - 1); }} disabled={saving}>Back</button> : null}
            <button className={styles.primary} onClick={next} disabled={saving || (step === 1 && readiness === 'waiting')}>
              {step === 0 ? 'Get started' : step === 1 ? continueLabel : saving ? 'Saving…' : 'Start editing'}
            </button>
          </footer>
        </section>
      </div>
    </dialog>
  );
}

function Requirements({ host, onAgents, onReady, gifs }: {
  host: Onboarding; onAgents: () => void; onReady: (readiness: SetupReadiness) => void;
  /** the optional GIF service: offered in Settings' setup, not on a first run */
  gifs: boolean;
}) {
  const agents = useHostAgents();
  const chat = agents?.filter((agent) => agent.id === 'claude' || agent.id === 'codex');
  const readyAgents = chat?.filter((agent) => agent.status === 'ready' && agent.account && !agent.problem && !agent.connectionIssue) ?? [];
  const checking = !chat || chat.some((agent) => agent.status === 'checking');
  const [speechStatus, setSpeech] = React.useState<Speech | null>(null);
  const missingTool = speechStatus?.missingTool === true;
  const speech = speechStatus?.missingTool ? null : speechStatus;
  const [problem, setProblem] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const request = React.useRef(0);
  const [ffmpeg, setFfmpeg] = React.useState<HostFfmpegStatus>(null);
  const [showFfmpeg, setShowFfmpeg] = React.useState(false);

  const readSpeech = React.useCallback(async (method: 'GET' | 'POST' = 'GET', signal?: AbortSignal) => {
    const revision = ++request.current;
    try {
      const next = await call<Speech>('speech-setup', { method, signal, cache: 'no-store' });
      if (revision === request.current && !signal?.aborted) { setSpeech(next); setProblem(false); }
    } catch {
      if (revision === request.current && !signal?.aborted) setProblem(true);
    }
  }, []);

  const downloading = speech?.received !== undefined;
  React.useEffect(() => {
    if (sending) return;
    const active = new AbortController();
    const refresh = () => void readSpeech('GET', active.signal);
    refresh();
    const timer = downloading ? window.setInterval(refresh, 1000) : undefined;
    window.addEventListener('focus', refresh);
    return () => { active.abort(); window.clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [downloading, sending, readSpeech]);

  React.useEffect(() => host.onFfmpeg((status) => {
    if (status !== null && status !== true) setShowFfmpeg(true);
    setFfmpeg(status);
  }), [host]);

  async function download() {
    setSending(true);
    await readSpeech('POST');
    setSending(false);
  }

  /* speech is optional to begin: whenever it isn't ready (no tool, no model yet, a download running or failed, offline),
     setup can go on without it, and transcription says so where it's needed */
  const readiness: SetupReadiness = ffmpeg !== true ? 'waiting' : speech?.ready ? 'ready' : 'without-speech';
  React.useEffect(() => onReady(readiness), [readiness, onReady]);
  const ffmpegProgress = typeof ffmpeg === 'object' && ffmpeg?.state === 'downloading' ? ffmpeg.progress : null;
  return (
    <>
      <div className={styles.rows}>
        <div className={styles.row}>
          <Mic size={18} aria-hidden />
          <div className={styles.detail}>
            <strong>{missingTool ? 'Speech tool missing' : 'Speech model'}</strong>
            <span role="status">
              {problem ? 'Couldn’t check the speech model.' : missingTool ? <>Run <code>brew install whisper-cpp</code> in Terminal to enable transcription.</>
                : speech?.error ? 'Download failed.' : !speech ? 'Checking…'
                : downloading ? `${speech.name} · ${speech.received === 0 ? '0 MB' : sizeText(speech.received!)} of ${sizeText(speech.bytes)}`
                  : speech.ready ? speech.name : `${speech.name} · ${speech.installed ? 'Off' : sizeText(speech.bytes)}`}
            </span>
            {downloading && <progress aria-label="Speech model download" value={speech.received} max={speech.bytes} />}
          </div>
          {problem || missingTool ? <button onClick={() => void readSpeech()}>Retry</button> : speech?.ready ? <Ready /> : speech && !downloading
            ? <button disabled={sending} onClick={() => void download()}>{sending ? 'Starting…' : speech.installed ? 'Turn on' : speech.error ? 'Retry' : 'Download'}</button> : null}
        </div>
        {showFfmpeg && <div className={styles.row}>
          <Clapperboard size={18} aria-hidden />
          <div className={styles.detail}>
            <strong>FFmpeg</strong>
            <span role="status">{ffmpeg === true ? 'Ready' : ffmpegProgress === null ? ffmpeg === false ? 'Required for video editing' : 'Download failed.' : `Downloading · ${Math.round(ffmpegProgress * 100)}%`}</span>
            {ffmpegProgress !== null && <progress aria-label="FFmpeg download" value={ffmpegProgress} max={1} />}
          </div>
          {ffmpeg === true ? <Ready /> : ffmpegProgress === null ? <button onClick={() => void host.retryFfmpeg()}>{ffmpeg === false ? 'Download' : 'Retry'}</button> : null}
        </div>}
        <div className={styles.row}>
          <Bot size={18} aria-hidden />
          <div className={styles.detail}>
            <strong>AI editor</strong>
            <span role="status">{readyAgents.length ? `Using ${readyAgents.map((agent) => agent.name).join(' and ')}`
              : checking ? 'Looking for Claude or Codex on this Mac…' : 'Sign in to Claude or Codex to edit by chatting'}</span>
          </div>
          {readyAgents.length ? <Ready /> : checking ? <Loader2 size={16} className={styles.spin} aria-label="Checking" /> : <button onClick={onAgents}>Connect</button>}
        </div>
        <LinkDownloader />
        <LibraryDownload />
        {gifs ? <ReactionGifs /> : null}
      </div>
    </>
  );
}

type LinkState = { ready: boolean; own?: boolean; received?: number; bytes?: number; error?: string };

/**
 * The link downloader (yt-dlp, src/yt-dlp.mjs), which fetches a reel or a video the person gives by its link: fetched
 * once here, or on its first use; it keeps itself up to date. Optional: a link works without setup too.
 */
function LinkDownloader() {
  const [state, setState] = React.useState<LinkState | null>(null);
  const [problem, setProblem] = React.useState(false);
  const read = React.useCallback(async (method: 'GET' | 'POST' = 'GET') => {
    try { setState(await call<LinkState>('ytdlp-setup', { method, cache: 'no-store' })); setProblem(false); } catch { setProblem(true); }
  }, []);
  const downloading = state?.received !== undefined;
  React.useEffect(() => {
    void read();
    if (!downloading) return undefined;
    const timer = window.setInterval(() => void read(), 800);
    return () => window.clearInterval(timer);
  }, [downloading, read]);
  return (
    <div className={styles.row}>
      <Link2 size={18} aria-hidden />
      <div className={styles.detail}>
        <strong>Link downloader</strong>
        <span role="status">
          {problem ? 'Couldn’t check the link downloader.' : !state ? 'Checking…' : downloading ? `Downloading${state.bytes ? ` · ${sizeText(state.received ?? 0)} of ${sizeText(state.bytes)}` : '…'}`
            : state.ready ? 'For reels and videos you give by their link' : state.error ?? 'For reels and videos you give by their link'}
        </span>
        {downloading && state?.bytes ? <progress aria-label="Link downloader download" value={state.received} max={state.bytes} /> : null}
      </div>
      {problem ? <button onClick={() => void read()}>Retry</button> : state?.ready ? <Ready /> : state && !downloading ? <button onClick={() => void read('POST')}>{state.error ? 'Retry' : 'Download'}</button> : null}
    </div>
  );
}

type LibraryState = { bytes: number; ready: boolean; received?: number; error?: string; packs: { name: string; kind: string; files: number; installed: boolean }[] };

/**
 * Promptcut's music and archive footage (server/library-setup.mjs): downloaded once into the person's Library, the
 * packs they have already left as they are. Optional: setup goes on without it.
 */
function LibraryDownload() {
  const [state, setState] = React.useState<LibraryState | null>(null);
  const [problem, setProblem] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const read = React.useCallback(async (method: 'GET' | 'POST' = 'GET') => {
    try { setState(await call<LibraryState>('library-setup', { method, cache: 'no-store' })); setProblem(false); } catch { setProblem(true); }
  }, []);
  const downloading = state?.received !== undefined;
  React.useEffect(() => {
    void read();
    if (!downloading) return undefined;
    const timer = window.setInterval(() => void read(), 1000);
    return () => window.clearInterval(timer);
  }, [downloading, read]);
  const tracks = state?.packs.filter((p) => p.kind === 'music').reduce((n, p) => n + p.files, 0) ?? 0;
  const shots = state?.packs.filter((p) => p.kind === 'footage').reduce((n, p) => n + p.files, 0) ?? 0;
  const what = `${tracks} tracks, ${shots} archive shots`;
  return (
    <div className={styles.row}>
      <Music2 size={18} aria-hidden />
      <div className={styles.detail}>
        <strong>Music & footage</strong>
        <span role="status">
          {problem ? 'Couldn’t reach Promptcut’s library.' : !state ? 'Checking…' : state.error && !downloading ? state.error
            : downloading ? `${sizeText(state.received ?? 0)} of ${sizeText(state.bytes)}`
              : state.ready ? `${what} in your Library` : `${what} · ${sizeText(state.bytes)} · optional`}
        </span>
        {downloading && state ? <progress aria-label="Music and footage download" value={state.received} max={state.bytes} /> : null}
      </div>
      {problem ? <button onClick={() => void read()}>Retry</button> : state?.ready ? <Ready /> : state && !downloading
        ? <button disabled={sending} onClick={() => { setSending(true); void read('POST').finally(() => setSending(false)); }}>{sending ? 'Starting…' : state.error ? 'Retry' : 'Download'}</button> : null}
    </div>
  );
}

function Ready() {
  return <span className={styles.ready} aria-label="Ready" role="img"><Check size={13} strokeWidth={2.6} aria-hidden />Ready</span>;
}

/**
 * Optional: a GIF service for B-roll reactions (memes). Without one, the B-roll kit shows a still instead. A free GIPHY
 * key, pasted here, is kept as Settings keeps any service's key (providers' `key`).
 */
function ReactionGifs() {
  const [state, setState] = React.useState<{ ready: boolean; keysUrl: string } | null>(null);
  const [key, setKey] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    let live = true;
    void call<{ providers?: { id: string; last4?: string | null; keysUrl?: string }[] }>('providers').then((got) => {
      const gifs = (got.providers ?? []).filter((p) => p.id === 'giphy' || p.id === 'klipy');
      const giphy = gifs.find((p) => p.id === 'giphy');
      if (live) setState({ ready: gifs.some((p) => p.last4), keysUrl: giphy?.keysUrl ?? 'https://developers.giphy.com/dashboard/' });
    }).catch(() => { if (live) setState(null); });
    return () => { live = false; };
  }, []);
  if (!state) return null;
  const save = async () => {
    setSaving(true); setFailed(false);
    try { await call('providers/giphy/key', { method: 'PUT', json: { key: key.trim() } }); setState({ ...state, ready: true }); }
    catch { setFailed(true); }
    setSaving(false);
  };
  return (
    <div className={styles.row}>
      <Laugh size={18} aria-hidden />
      <div className={styles.detail}>
        <strong>Reaction GIFs <em className={styles.optional}>optional</em></strong>
        {state.ready ? <span role="status">GIPHY</span> : (
          <span className={styles.keyLine}>
            <input aria-label="GIPHY key" placeholder="Paste a free GIPHY key" value={key} onChange={(e) => setKey(e.target.value)} spellCheck={false} />
            <a href={state.keysUrl} target="_blank" rel="noreferrer">Get one</a>
          </span>
        )}
        {failed ? <span role="alert">That key didn’t save.</span> : null}
      </div>
      {state.ready ? <Ready /> : <button disabled={!key.trim() || saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</button>}
    </div>
  );
}
