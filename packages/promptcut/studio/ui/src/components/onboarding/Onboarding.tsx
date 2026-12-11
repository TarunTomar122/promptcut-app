import React from 'react';
import { Bot, Check, Clapperboard, Download, Mic } from 'lucide-react';
import { call } from '@/api';
import { useHostAgents } from '@/lib/host-agents';
import type { HostFfmpegStatus, StudioHost } from '@/lib/host';
import { sizeText } from '@/lib/local-models';
import { ProviderMark } from '../settings/ProviderMark';
import mark from '../promptcut-mark.png';
import s from './Onboarding.module.css';

type Onboarding = NonNullable<StudioHost['onboarding']>;
type Download = { name: string; bytes: number; ready: boolean; received?: number; installed?: boolean; error?: string; missingTool?: boolean };

/**
 * The first run: the two things Promptcut needs before a first edit, the speech model (downloaded by a click, never in
 * the background) and the person's own Claude or Codex. Nothing else; the editor teaches the rest where it happens.
 */
export function Onboarding({ host, onAgents, onClose }: { host: Onboarding; resume?: boolean; onAgents: () => void; onClose: () => void }) {
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const dialog = React.useRef<HTMLDialogElement>(null);
  const titleId = React.useId();
  const speech = useDownload();
  const [ffmpeg, setFfmpeg] = React.useState<HostFfmpegStatus>(null);
  React.useEffect(() => host.onFfmpeg(setFfmpeg), [host]);
  const agents = useHostAgents();
  const signedIn = agents?.filter((a) => (a.id === 'claude' || a.id === 'codex') && a.status === 'ready' && a.account && !a.problem && !a.connectionIssue) ?? [];
  const checking = !agents || agents.some((a) => (a.id === 'claude' || a.id === 'codex') && a.status === 'checking');

  React.useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  async function finish() {
    setSaving(true);
    setFailed(false);
    try { await host.finish(); onClose(); } catch { setFailed(true); setSaving(false); }
  }

  const sp = speech.state;
  const both = Boolean(sp?.ready) && signedIn.length > 0;
  const going = speech.downloading;
  const label = saving ? 'Saving…' : both || going ? 'Start editing' : 'Skip for now';
  const ffmpegProgress = typeof ffmpeg === 'object' && ffmpeg?.state === 'downloading' ? ffmpeg.progress : null;

  return (
    <dialog ref={dialog} className={s.dialog} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!saving) void finish(); }}>
      <div className={s.card}>
        <img className={s.mark} src={mark} alt="" />
        <h1 id={titleId} className={s.title}>Two things first</h1>
        <p className={s.lede}>Each takes a click, once.</p>

        <ol className={s.rows}>
          <li className={s.row} data-ready={sp?.ready ? '' : undefined}>
            <span className={s.ic}>{sp?.ready ? <Check size={16} strokeWidth={2.6} /> : <Mic size={16} />}</span>
            <div className={s.text}>
              <b>Speech model</b>
              <small role="status">{speechLine(speech)}</small>
            </div>
            {sp?.ready ? <span className={s.ready}>Ready</span>
              : speech.problem || sp?.missingTool ? <button type="button" className={s.btn} onClick={speech.retry}>Retry</button>
                : sp && !going ? <button type="button" className={`${s.btn} ${s.pri}`} onClick={speech.start}><Download size={14} />{sp.installed ? 'Turn on' : sp.error ? 'Retry' : 'Download'}</button> : null}
            {going && sp ? <div className={s.bar}><i style={{ width: `${((sp.received ?? 0) / Math.max(1, sp.bytes)) * 100}%` }} /></div> : null}
          </li>
          <li className={s.row} data-ready={signedIn.length ? '' : undefined}>
            <span className={s.ic}>{signedIn.length ? <Check size={16} strokeWidth={2.6} /> : <Bot size={16} />}</span>
            <div className={s.text}>
              <b>Your AI</b>
              <small role="status">{signedIn.length ? `Signed in: ${signedIn.map((a) => a.name).join(' + ')}` : checking ? 'Looking for Claude or Codex…' : 'Claude or Codex. It makes your edits when you chat.'}</small>
            </div>
            {signedIn.length ? <span className={s.ready}>Ready</span> : checking ? null : (
              <button type="button" className={s.btn} onClick={onAgents}><span className={s.marks}><ProviderMark id="claude" size={14} /><ProviderMark id="openai" size={14} /></span>Sign in</button>
            )}
          </li>
          {ffmpeg !== null && ffmpeg !== true ? (
            <li className={s.row}>
              <span className={s.ic}><Clapperboard size={16} /></span>
              <div className={s.text}>
                <b>FFmpeg</b>
                <small role="status">{ffmpegProgress !== null ? `Downloading · ${Math.round(ffmpegProgress * 100)}%` : ffmpeg === false ? 'Needed to edit video' : 'Download failed'}</small>
              </div>
              {ffmpegProgress === null ? <button type="button" className={s.btn} onClick={() => void host.retryFfmpeg()}><Download size={14} />{ffmpeg === false ? 'Download' : 'Retry'}</button> : null}
              {ffmpegProgress !== null ? <div className={s.bar}><i style={{ width: `${ffmpegProgress * 100}%` }} /></div> : null}
            </li>
          ) : null}
        </ol>

        {failed ? <p className={s.error} role="alert">Couldn’t save that. Try again.</p> : null}
        <div className={s.foot}>
          <span className={s.note}>{going ? 'You can start now. A cut waits for the download.' : 'Both can be changed in Settings.'}</span>
          <button type="button" className={`${s.btn} ${both || going ? s.pri : ''} ${s.go}`} onClick={() => void finish()} disabled={saving}>{label}</button>
        </div>
      </div>
    </dialog>
  );
}

function speechLine({ state, problem, downloading }: ReturnType<typeof useDownload>) {
  if (problem) return 'Couldn’t check';
  if (!state) return 'Checking…';
  if (state.missingTool) return 'Needs whisper-cpp (brew install whisper-cpp)';
  if (state.error) return 'Download failed';
  if (downloading) return `${sizeText(state.received ?? 0)} of ${sizeText(state.bytes)}`;
  if (state.ready) return 'On this Mac';
  return `${sizeText(state.bytes)}. Hears your words, on this Mac.`;
}

function useDownload() {
  const [state, setState] = React.useState<Download | null>(null);
  const [problem, setProblem] = React.useState(false);
  const read = React.useCallback(async (method: 'GET' | 'POST' = 'GET') => {
    try { setState(await call<Download>('speech-setup', { method, cache: 'no-store' })); setProblem(false); } catch { setProblem(true); }
  }, []);
  const downloading = state?.received !== undefined;
  React.useEffect(() => {
    void read();
    const timer = downloading ? window.setInterval(() => void read(), 1000) : undefined;
    const focus = () => void read();
    window.addEventListener('focus', focus);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', focus); };
  }, [downloading, read]);
  return { state, problem, downloading, start: () => void read('POST'), retry: () => void read() };
}
