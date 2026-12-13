import React from 'react';
import { Bot, Check, Clapperboard, Download, Mic } from 'lucide-react';
import { call } from '@/api';
import { useHostAgents } from '@/lib/host-agents';
import type { HostFfmpegStatus, StudioHost } from '@/lib/host';
import { ProviderMark } from '../settings/ProviderMark';
import mark from '../promptcut-mark.png';
import s from './Onboarding.module.css';
import { speechDownload, speechLine, type SpeechState, type SpeechView } from './speech-download.ts';

type Onboarding = NonNullable<StudioHost['onboarding']>;

function useSetupDialog() {
  const dialog = React.useRef<HTMLDialogElement>(null);
  React.useLayoutEffect(() => {
    const element = dialog.current!;
    const trigger = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  return dialog;
}

/**
 * First run offers speech recognition and agent connections. Both can be
 * skipped. Only an explicit click starts a download.
 */
export function Onboarding({ host, onAgents, onClose }: { host: Onboarding; resume?: boolean; onAgents: () => void; onClose: () => void }) {
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const dialog = useSetupDialog();
  const titleId = React.useId();
  const speech = useDownload();
  const [ffmpeg, setFfmpeg] = React.useState<HostFfmpegStatus>(null);
  React.useEffect(() => host.onFfmpeg(setFfmpeg), [host]);
  const [retrying, setRetrying] = React.useState(false);
  const [retryFailed, setRetryFailed] = React.useState(false);
  async function retryVideo() {
    if (retrying) return;
    setRetrying(true);
    setRetryFailed(false);
    try { await host.retryFfmpeg(); } catch { setRetryFailed(true); }
    finally { setRetrying(false); }
  }
  const { agents, failed: agentsFailed } = useHostAgents();
  const signedIn = agentsFailed ? [] : agents?.filter((a) => (a.id === 'claude' || a.id === 'codex') && a.status === 'ready' && a.account && !a.problem && !a.connectionIssue) ?? [];
  const checking = !agents || agents.some((a) => (a.id === 'claude' || a.id === 'codex') && a.status === 'checking');

  const chatStatus = agentsFailed ? 'Couldn’t check connections. Open Agents to retry.'
    : signedIn.length ? 'Signed in to ' + signedIn.map((a) => a.name).join(' and ')
    : checking ? 'Looking for Claude or Codex…' : 'Connect Claude or Codex to edit by asking.';


  async function finish() {
    setSaving(true);
    setFailed(false);
    try { await host.finish(); onClose(); } catch { setFailed(true); setSaving(false); }
  }

  const sp = speech.state;
  const needsVideo = ffmpeg !== null && ffmpeg !== true;
  const readyToEdit = !needsVideo && Boolean(sp?.ready || signedIn.length || speech.downloading);
  const going = speech.downloading;
  const label = saving ? 'Saving…' : readyToEdit ? 'Start editing' : 'Skip for now';
  const ffmpegProgress = typeof ffmpeg === 'object' && ffmpeg?.state === 'downloading' ? ffmpeg.progress : null;

  const percent = ffmpegProgress === null ? null : Math.floor(ffmpegProgress * 100);
  const note = needsVideo ? 'Video editing needs FFmpeg. Return to Settings → Setup to finish.'
    : going ? 'You can start a manual edit while speech downloads.'
    : sp?.ready && !signedIn.length ? 'Automatic cuts are ready. Chat is optional.'
    : 'You can return to Settings → Setup at any time.';

  return (
    <dialog ref={dialog} className={s.dialog} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!saving) void finish(); }}>
      <div className={s.card}>
        <img className={s.mark} src={mark} alt="" />
        <h1 id={titleId} className={s.title}>Set up Promptcut</h1>
        <p className={s.lede}>Choose how you want to edit. You can finish setup later.</p>

        <ol className={s.rows}>
          <SpeechRow speech={speech} />
          <li className={s.row} data-ready={!agentsFailed && signedIn.length ? '' : undefined}>
            <span className={s.ic}>{signedIn.length ? <Check size={16} strokeWidth={2.6} /> : <Bot size={16} />}</span>
            <div className={s.text}>
              <b>Edit with chat</b>
              <small role="status">{chatStatus}</small>
            </div>
            {!agentsFailed && signedIn.length ? <span className={s.ready}>Ready</span>
              : checking || agentsFailed ? <button type="button" className={s.btn} onClick={onAgents}>Open Agents</button>
                : <button type="button" className={s.btn} onClick={onAgents}><span className={s.marks}><ProviderMark id="claude" size={14} /><ProviderMark id="openai" size={14} /></span>Sign in</button>}
          </li>
          {needsVideo ? (
            <li className={s.row}>
              <span className={s.ic}><Clapperboard size={16} /></span>
              <div className={s.text}>
                <b>Video tools · FFmpeg</b>
                <small role="status">{percent !== null ? (percent === 100 ? 'Finishing setup…' : 'Downloading · ' + percent + '%')
                  : retrying ? 'Starting the download…' : retryFailed ? 'Couldn’t start the download. Retry or restart Promptcut.'
                    : ffmpeg === false ? 'Needed to edit video on this Mac.' : 'Download failed. Check your connection and retry.'}</small>
              </div>
              {percent === null ? (
                <button type="button" className={s.btn} aria-disabled={retrying} aria-busy={retrying} onClick={() => void retryVideo()}>
                  {retrying ? <><span className={s.spin} aria-hidden />Starting…</> : <><Download size={14} />{ffmpeg === false && !retryFailed ? 'Download' : 'Retry'}</>}
                </button>
              ) : (
                <div className={s.bar} role="progressbar" aria-label="FFmpeg download" aria-valuenow={percent}>
                  <i style={{ width: percent + '%' }} />
                </div>
              )}
            </li>
          ) : null}
        </ol>

        {failed ? <p className={s.error} role="alert">Couldn’t save that. Try again.</p> : null}
        <div className={s.foot}>
          <span className={s.note}>{note}</span>
          <button type="button" className={`${s.btn} ${readyToEdit ? s.pri : ''} ${s.go}`} onClick={() => void finish()} disabled={saving}>{label}</button>
        </div>
      </div>
    </dialog>
  );
}

function SpeechRow({ speech }: { speech: ReturnType<typeof useDownload> }) {
  const sp = speech.state;
  const known = speech.downloading && sp?.bytes ? Math.min(1, (sp.received ?? 0) / sp.bytes) : null;
  return (
    <li className={s.row} data-ready={sp?.ready ? '' : undefined}>
      <span className={s.ic}>{sp?.ready ? <Check size={16} strokeWidth={2.6} /> : <Mic size={16} />}</span>
      <div className={s.text}>
        <b>Speech model</b>
        <small role="status">{speechLine(speech)}</small>
      </div>
      {sp?.ready ? <span className={s.ready}>Ready</span>
        : speech.pending ? <button type="button" className={`${s.btn} ${speech.pending === 'start' ? s.pri : ''}`} aria-disabled="true" aria-busy="true"><span className={s.spin} aria-hidden="true" />{speech.pending === 'start' ? 'Starting…' : 'Checking…'}</button>
          : speech.problem || sp?.missingTool ? <button type="button" className={s.btn} onClick={() => void speech.check()}>Retry</button>
            : sp && !speech.downloading ? <button type="button" className={`${s.btn} ${s.pri}`} onClick={() => void speech.start()}><Download size={14} />{sp.installed ? 'Turn on' : sp.error ? 'Retry' : 'Download'}</button> : null}
      {speech.downloading ? (
        <div className={s.bar} role="progressbar" aria-label="Speech model download" aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={known === null ? undefined : Math.floor(known * 100)} data-unknown={known === null ? '' : undefined}>
          <i style={known === null ? undefined : { width: `${known * 100}%` }} />
        </div>
      ) : null}
    </li>
  );
}

/** An edit that needs speech can be resumed without going through first-run
 * account settings or marking onboarding done. Also works in standalone Studio. */
function tellEditor(speech: SpeechView, returning: boolean) {
  const running = speech.downloading || speech.pending === 'start';
  window.dispatchEvent(new CustomEvent('promptcut:speech-setup', { detail: {
    ready: Boolean(speech.state?.ready), running, returning, message: speechLine(speech),
    failed: !running && Boolean(speech.problem || speech.state?.error || speech.state?.missingTool),
  } }));
}

// Settings stays mounted when closed. Finish following a download the user
// started here, even if they go back to the timeline before it is ready.
export function useSpeechSetup(open: boolean, onClose: () => void) {
  const [following, setFollowing] = React.useState(false);
  const speech = useDownload(open || following);
  React.useEffect(() => {
    if (open || !following) return;
    tellEditor(speech, false);
    if (!speech.downloading && speech.pending !== 'start') setFollowing(false);
  }, [following, open, speech.state, speech.downloading, speech.pending, speech.problem]);
  function back() {
    setFollowing(speech.downloading || speech.pending === 'start');
    onClose();
    tellEditor(speech, true);
  }
  return open ? <SpeechSetup speech={speech} back={back} /> : null;
}

function SpeechSetup({ speech, back }: { speech: ReturnType<typeof useDownload>; back: () => void }) {
  const dialog = useSetupDialog();
  const titleId = React.useId();
  const ready = Boolean(speech.state?.ready);
  return (
    <dialog ref={dialog} className={s.speechDialog} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); back(); }}>
      <h1 className={s.title} id={titleId}>{ready ? 'Speech recognition is ready' : 'Set up speech recognition'}</h1>
      <p className={s.lede}>{ready ? 'Return to the editor to retry your edit.' : 'Promptcut uses speech to time cuts and captions. Your files stay in this project.'}</p>
      <ul className={s.rows}><SpeechRow speech={speech} /></ul>
      <div className={s.foot}>
        <span className={s.note}>{speech.downloading ? 'The download will continue if you close this window.' : null}</span>
        <button type="button" className={ready ? [s.btn, s.pri, s.go].join(' ') : s.btn} onClick={back}>Back to editor</button>
      </div>
    </dialog>
  );
}

/* one download watcher a mount (made in the effect, so a StrictMode remount gets a live one, never a disposed one) */
const idle: SpeechView = { state: null, problem: null, pending: null, downloading: false };
function useDownload(enabled = true) {
  const [view, setView] = React.useState(idle);
  const download = React.useRef<ReturnType<typeof speechDownload> | null>(null);
  React.useEffect(() => {
    if (!enabled) { setView(idle); return; }
    const d = speechDownload(async (method) => {
      // Only the local acknowledgement is bounded. A start can succeed even if
      // its reply is lost, so Retry reads the state before offering Download.
      const signal = AbortSignal.timeout(15_000);
      const state = await call<SpeechState>('speech-setup', { method, cache: 'no-store', signal });
      signal.throwIfAborted();
      if (!state?.missingTool && typeof state?.ready !== 'boolean') throw new Error('Incomplete setup status');
      return state;
    }, setView);
    download.current = d;
    void d.read();
    const focus = () => void d.read();
    window.addEventListener('focus', focus);
    return () => { window.removeEventListener('focus', focus); d.dispose(); if (download.current === d) download.current = null; };
  }, [enabled]);
  return { ...view, start: () => download.current?.start(), check: () => download.current?.check() };
}
