import React from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, ArrowUp, AudioLines, Bot, Check, Clapperboard, Download, Mic, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import { call } from '@/api';
import { useHostAgents } from '@/lib/host-agents';
import type { HostFfmpegStatus, StudioHost } from '@/lib/host';
import { sizeText } from '@/lib/local-models';
import { askHome } from '@/lib/home-requests';
import { ProviderMark } from '../settings/ProviderMark';
import mark from '../promptcut-mark.png';
import { Scene, type Phase } from './scene';
import { TAKE_SECONDS, fmt } from './take';
import s from './Onboarding.module.css';
import take from './assets/sample-take.mp4';
import poster from './assets/take-poster.jpg';
import sky from './assets/sky.jpg';
import beaverWave from './assets/beaver-wave.webp';
import beaverChew from './assets/beaver-chew.webp';
import beaverCheer from './assets/beaver-cheer.webp';
import beaverHeadphones from './assets/beaver-headphones.webp';
import beaverPeek from './assets/beaver-peek.webp';
import footage1 from './assets/footage-1.jpg';
import lookGolden from './assets/look-golden-room.jpg';
import lookNatural from './assets/look-clean-natural.jpg';
import lookBright from './assets/look-bright-airy.jpg';
import lookChrome from './assets/look-classic-chrome.jpg';
import lookTeal from './assets/look-teal-orange.jpg';
import lookMoody from './assets/look-moody-night.jpg';

type Onboarding = NonNullable<StudioHost['onboarding']>;
type Download = { name: string; bytes: number; ready: boolean; received?: number; installed?: boolean; error?: string; missingTool?: boolean };
const STEPS = ['Set up', 'First cut', 'Chat', 'Look', 'Start'] as const;
/** Sound on or off, for every clip the first run plays. */
const Muted = React.createContext(false);
const MUTE_KEY = 'promptcut.tour.muted';

/**
 * The first run, shown on the home page until it is finished or skipped: set up (the downloads, by a click, and the AI),
 * then the sample take cut in front of the person, an edit by chat, the looks, and their own first video. The downloads
 * stay in a bar at the foot while the rest plays.
 */
export function Onboarding({ host, resume, onAgents, onClose }: {
  host: Onboarding; resume: boolean; onAgents: () => void; onClose: () => void;
}) {
  const [step, setStep] = React.useState(0);
  const [cutDone, setCutDone] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  /* the sound choice sticks: turned off once, it stays off next time */
  const [muted, setMutedState] = React.useState(() => { try { return localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; } });
  const setMuted = (m: boolean) => { setMutedState(m); try { localStorage.setItem(MUTE_KEY, m ? '1' : '0'); } catch { /* private mode */ } };
  const dialog = React.useRef<HTMLDialogElement>(null);
  const heading = React.useRef<HTMLHeadingElement>(null);
  const titleId = React.useId();
  const setup = useSetup(host);
  const waves = React.useMemo(waveforms, []);
  void resume;

  React.useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  React.useLayoutEffect(() => heading.current?.focus(), [step]);

  async function finish(then?: () => void) {
    setSaving(true);
    setFailed(false);
    try { await host.finish(); onClose(); then?.(); } catch { setFailed(true); setSaving(false); }
  }
  const go = (n: number) => setStep(Math.max(0, Math.min(STEPS.length - 1, n)));
  const next = step === STEPS.length - 1 ? () => void finish() : () => go(step + 1);
  const label = step === 0 ? 'Show me a cut' : step === STEPS.length - 1 ? (saving ? 'Saving…' : 'Done') : 'Next';
  const title = (text: string) => <h1 id={titleId} ref={heading} tabIndex={-1} className={s.title}>{text}</h1>;

  return (
    <dialog ref={dialog} className={s.dialog} aria-labelledby={titleId} style={waves as React.CSSProperties}
      onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}
      onKeyDown={(event) => {
        if ((event.target as HTMLElement).closest('input')) return;
        if (event.key === 'ArrowRight' && step < STEPS.length - 1) go(step + 1);
        if (event.key === 'ArrowLeft') go(step - 1);
      }}>
      <Muted.Provider value={muted}>
      <div className={s.app}>
        <header className={s.top}>
          <span className={s.brand}><img src={mark} alt="" />Promptcut</span>
          <nav className={s.prog} aria-label="Steps">
            {STEPS.map((name, i) => (
              <button key={name} type="button" onClick={() => go(i)} aria-current={i === step ? 'step' : undefined} data-state={i < step ? 'done' : undefined}><i />{name}</button>
            ))}
          </nav>
          <span className={s.skip}>
            <button type="button" className={s.sound} onClick={() => setMuted(!muted)} aria-pressed={!muted} aria-label={muted ? 'Turn sound on' : 'Turn sound off'} title={muted ? 'Sound off' : 'Sound on'}>{muted ? <VolumeX size={16} /> : <Volume2 size={16} />}</button>
            {step < STEPS.length - 1 ? <button type="button" onClick={() => void finish()} disabled={saving}>Skip the tour</button> : null}
          </span>
        </header>

        {step === 0 && (
          <section className={s.step} key="1">
            <div className={s.copy}>
              <div className={s.kick}>Welcome</div>
              {title('Drop a take. Get a first cut.')}
              <p className={s.lede}>Start the downloads, then watch a sample get cut while they finish.</p>
              <div className={s.card}><SetupRows setup={setup} onAgents={onAgents} /></div>
            </div>
            <div className={s.stage}><Hero /></div>
          </section>
        )}
        {step === 1 && <StepCut title={title} done={cutDone} onDone={() => setCutDone(true)} />}
        {step === 2 && <StepChat title={title} agent={setup.agentName} />}
        {step === 3 && <StepLook title={title} />}
        {step === 4 && <StepStart title={title} setup={setup} failed={failed} finish={finish} />}

        <footer className={s.tray}>
          <div className={s.trayItems}>{step > 0 ? <SetupRows setup={setup} onAgents={onAgents} tray /> : null}</div>
          <div className={s.nav}>
            {step > 0 ? <button type="button" className={s.btn} onClick={() => go(step - 1)} disabled={saving}>Back</button> : null}
            <button type="button" className={`${s.btn} ${s.pri}`} onClick={next} disabled={saving}>{label}</button>
          </div>
        </footer>
      </div>
      </Muted.Provider>
    </dialog>
  );
}

/* ---------------- setup: the speech model, the AI, the voice model, FFmpeg ---------------- */

function useDownload(route: 'speech-setup' | 'voice-setup') {
  const [state, setState] = React.useState<Download | null>(null);
  const [problem, setProblem] = React.useState(false);
  const read = React.useCallback(async (method: 'GET' | 'POST' = 'GET') => {
    try { setState(await call<Download>(route, { method, cache: 'no-store' })); setProblem(false); } catch { setProblem(true); }
  }, [route]);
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

type Setup = ReturnType<typeof useSetup>;
function useSetup(host: Onboarding) {
  const speech = useDownload('speech-setup');
  const voice = useDownload('voice-setup');
  const [ffmpeg, setFfmpeg] = React.useState<HostFfmpegStatus>(null);
  React.useEffect(() => host.onFfmpeg(setFfmpeg), [host]);
  const agents = useHostAgents();
  const ready = agents?.filter((a) => (a.id === 'claude' || a.id === 'codex') && a.status === 'ready' && a.account && !a.problem && !a.connectionIssue) ?? [];
  const checking = !agents || agents.some((a) => (a.id === 'claude' || a.id === 'codex') && a.status === 'checking');
  return { speech, voice, ffmpeg, retryFfmpeg: () => void host.retryFfmpeg(), agents: ready, checking, agentName: ready[0]?.name ?? null };
}

function SetupRows({ setup, onAgents, tray = false }: { setup: Setup; onAgents: () => void; tray?: boolean }) {
  const { speech, voice, ffmpeg, agents, checking } = setup;
  const ffmpegProgress = typeof ffmpeg === 'object' && ffmpeg?.state === 'downloading' ? ffmpeg.progress : null;
  return (
    <>
      <DownloadRow icon={<Mic size={16} />} name="Speech model" dl={speech} idle={tray ? 'Hears your words' : 'Hears your words, on this Mac'} />
      <div className={s.row}>
        <span className={s.ic}><Bot size={16} /></span>
        <div><b>AI editor</b><small role="status">{agents.length ? agents.map((a) => a.name).join(' + ') : checking ? 'Looking for Claude or Codex…' : 'Your own Claude or Codex'}</small></div>
        {agents.length ? <Ready /> : checking ? null : (
          <button type="button" className={s.btn} onClick={onAgents}><span className={s.marks}><ProviderMark id="claude" size={14} /><ProviderMark id="openai" size={14} /></span>Sign in</button>
        )}
      </div>
      <DownloadRow icon={<AudioLines size={16} />} name="Voice-over" dl={voice} idle="Optional · reads a script aloud" />
      {ffmpeg !== null && ffmpeg !== true ? (
        <div className={s.row}>
          <span className={s.ic}><Clapperboard size={16} /></span>
          <div><b>FFmpeg</b><small role="status">{ffmpegProgress !== null ? `Downloading · ${Math.round(ffmpegProgress * 100)}%` : ffmpeg === false ? 'Needed to edit video' : 'Download failed'}</small></div>
          {ffmpegProgress === null ? <button type="button" className={s.btn} onClick={setup.retryFfmpeg}><Download size={14} />{ffmpeg === false ? 'Download' : 'Retry'}</button> : null}
          {ffmpegProgress !== null ? <div className={s.bar}><i style={{ width: `${ffmpegProgress * 100}%` }} /></div> : null}
        </div>
      ) : null}
    </>
  );
}

function DownloadRow({ icon, name, dl, idle }: { icon: React.ReactNode; name: string; dl: ReturnType<typeof useDownload>; idle: string }) {
  const { state, problem, downloading } = dl;
  const sub = problem ? 'Couldn’t check' : !state ? 'Checking…' : state.missingTool ? 'Needs whisper-cpp (brew install whisper-cpp)'
    : state.error ? 'Download failed' : downloading ? `${sizeText(state.received ?? 0)} of ${sizeText(state.bytes)}`
      : state.ready ? 'On this Mac' : `${sizeText(state.bytes)} · ${idle}`;
  return (
    <div className={s.row}>
      <span className={s.ic}>{icon}</span>
      <div><b>{name}</b><small role="status">{sub}</small></div>
      {state?.ready ? <Ready /> : problem || state?.missingTool ? <button type="button" className={s.btn} onClick={dl.retry}>Retry</button>
        : state && !downloading ? <button type="button" className={s.btn} onClick={dl.start}><Download size={14} />{state.installed ? 'Turn on' : state.error ? 'Retry' : 'Download'}</button> : null}
      {downloading && state ? <div className={s.bar}><i style={{ width: `${((state.received ?? 0) / Math.max(1, state.bytes)) * 100}%` }} /></div> : null}
    </div>
  );
}

function Ready() {
  return <span className={s.ready} role="img" aria-label="Ready"><Check size={14} strokeWidth={2.6} aria-hidden />Ready</span>;
}

/* ---------------- 1: the take shrinking into a cut ---------------- */

const HERO_STRIP: [boolean, number][] = [[false, 14], [true, 34], [false, 10], [true, 42], [false, 22], [true, 48], [false, 36], [true, 40], [false, 14], [true, 56], [false, 25], [true, 36], [false, 50], [true, 28], [false, 34], [true, 40]];
function Hero() {
  const muted = React.useContext(Muted);
  const video = React.useRef<HTMLVideoElement>(null);
  React.useEffect(() => { if (video.current) video.current.muted = muted; }, [muted]);
  return (
    <div className={s.sky} style={{ backgroundImage: `url(${sky})` }}>
      <div className={s.heroCard}>
        <div className={s.heroShot}>
          <video ref={video} src={take} poster={poster} autoPlay loop playsInline />
          <div className={s.heroTag}><span>Raw take</span><span>First cut</span></div>
          <div className={s.heroCap}>the long pauses that I take <em>in between</em></div>
        </div>
        <div className={s.heroTl}>
          <div className={s.heroStrip}>
            {HERO_STRIP.map(([keep, w], i) => <i key={i} data-cut={keep ? undefined : ''} style={{ width: w * 1.4, ['--w' as string]: `${w * 1.4}px`, backgroundImage: `url(${poster})` }} />)}
          </div>
          <div className={`${s.heroDur} ${s.mono}`}><span>0:25</span><span>0:21</span></div>
        </div>
      </div>
      <img className={s.heroBeaver} src={beaverWave} alt="" />
      <div className={s.heroNote}>Hi! I cut the ums and pauses out of your videos.</div>
    </div>
  );
}

/* ---------------- the editor's skeleton (Scene drives it; never re-rendered) ---------------- */

const EditorFrame = React.memo(function EditorFrame({ side, frame }: { side: React.ReactNode; frame: React.Ref<HTMLDivElement> }) {
  return (
    <div className={s.ed} ref={frame}>
      <div className={s.edTop}>
        <div className={s.mon} data-x="monitor">
          <video data-x="video" src={take} poster={poster} playsInline preload="auto" />
          <img data-x="overlay" alt="" />
          <div className={s.titleCard} data-x="card" />
          <div className={s.cap} data-x="caption" />
        </div>
        <div className={s.side}>{side}</div>
      </div>
      <div className={s.bar2}>
        <span className={s.status} data-x="status" data-state="idle"><i /><b>Empty project</b></span>
        <span className={s.found} data-x="found" />
        <span className={`${s.dur} ${s.mono}`} data-x="dur">{fmt(TAKE_SECONDS)}</span>
      </div>
      <div className={s.tl}>
        <div className={s.tr} data-t="captions" style={{ ['--h' as string]: '20px' }}><label>Captions</label><div className={s.lane}><div className={`${s.fit} ${s.capBlocks}`} data-fit="" /></div></div>
        <div className={s.tr} data-t="broll" style={{ ['--h' as string]: '40px' }}><label>B-roll</label><div className={s.lane} data-x="brollLane" /></div>
        <div className={s.tr} data-t="video" style={{ ['--h' as string]: '52px' }}><label>Video</label><div className={s.lane} data-x="videoLane"><div className={s.clip} data-x="clip" /><div className={s.scan} data-x="scan" /></div></div>
        <div className={s.tr} data-t="voice" style={{ ['--h' as string]: '30px' }}><label>Voice</label><div className={s.lane}><div className={`${s.fit} ${s.voice}`} data-fit="" data-x="voiceWave" /></div></div>
        <div className={s.tr} data-t="music" style={{ ['--h' as string]: '24px' }}><label>Music</label><div className={s.lane}><div className={`${s.fit} ${s.music}`} data-fit="" /></div></div>
        <div className={s.playhead} data-x="playhead" />
        <div className={s.hit} data-x="hit">
          <div className={s.selbox} data-x="selbox"><span className={s.mono} /></div>
          <div className={s.ghost} data-x="ghost">
            <i /><span className={s.ghostLabel}>Drag across a moment</span>
            <svg width="18" height="20" viewBox="0 0 18 20" aria-hidden><path d="M2 1l13 9-6 1.2L6.2 17z" fill="#fff" stroke="#0d1116" strokeWidth="1.4" strokeLinejoin="round" /></svg>
          </div>
        </div>
      </div>
    </div>
  );
}, () => true);

function useScene() {
  const frame = React.useRef<HTMLDivElement>(null);
  const [scene, setScene] = React.useState<Scene | null>(null);
  const muted = React.useContext(Muted);
  React.useEffect(() => { scene?.setMuted(muted); }, [scene, muted]);
  React.useEffect(() => {
    const made = new Scene(frame.current!, s as Record<string, string>, poster);
    setScene(made);
    return () => made.dispose();
  }, []);
  return { frame, scene };
}

const CheckDot = () => <span className={s.dot}><Check size={11} strokeWidth={3} aria-hidden /></span>;

/* ---------------- 2: drop the take, watch it cut ---------------- */

const CHECKS: [Phase, string, string][] = [
  ['cuts', 'Cuts', 'ums, pauses, retakes'], ['voice', 'Voice', 'room noise out'], ['look', 'Look', 'colour graded'],
  ['captions', 'Captions', 'timed to each word'], ['music', 'Music', 'ducked under you'],
];
function StepCut({ title, done, onDone }: { title: (t: string) => React.ReactNode; done: boolean; onDone: () => void }) {
  const { frame, scene } = useScene();
  const transcript = React.useRef<HTMLDivElement>(null);
  const [phase, setPhase] = React.useState<'drop' | 'cutting' | 'done'>(done ? 'done' : 'drop');
  const [ticks, setTicks] = React.useState<Partial<Record<Phase, 'work' | 'ok'>>>(done ? Object.fromEntries(CHECKS.map(([p]) => [p, 'ok'])) : {});
  const side = React.useMemo(() => (
    <><div className={s.sideHead}>Transcript</div><div className={s.tx} ref={transcript} /></>
  ), []);

  const run = React.useCallback(async () => {
    if (!scene) return;
    setPhase('cutting');
    setTicks({});
    if (await scene.cut((p, state) => setTicks((now) => ({ ...now, [p]: state })), transcript.current!)) { setPhase('done'); onDone(); }
  }, [scene, onDone]);
  React.useEffect(() => { if (done && scene) void run(); }, [scene]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className={s.step} key="2">
      <div className={s.copy}>
        <div className={s.kick}>The first cut</div>
        {title(phase === 'drop' ? 'Drop the sample in.' : phase === 'cutting' ? 'Watch it cut.' : 'That’s a first cut.')}
        <p className={s.lede}>{phase === 'drop' ? 'Drag this clip onto the editor, or click it.'
          : phase === 'cutting' ? 'Nothing to do here. This happens to every video you drop.'
            : `${fmt(TAKE_SECONDS)} is now ${fmt(scene?.total() ?? TAKE_SECONDS)}. All of it ran on this Mac.`}</p>
        {phase === 'drop' ? <Take onDrop={() => void run()} target={frame} /> : (
          <ul className={s.checks}>
            {CHECKS.map(([p, name, note]) => <li key={p} data-state={ticks[p]}><CheckDot /><span><b>{name}</b><small>{note}</small></span></li>)}
          </ul>
        )}
        {phase === 'done' ? <button type="button" className={s.replay} style={{ alignSelf: 'flex-start', marginTop: 8 }} onClick={() => void run()}><RotateCcw size={13} aria-hidden />Replay</button> : null}
        {phase !== 'drop' ? <img className={s.mascot} src={phase === 'done' ? beaverCheer : beaverChew} alt="" /> : null}
      </div>
      <div className={s.stage}>
        <EditorFrame side={side} frame={frame} />
        {phase === 'drop' ? (
          <div className={s.dz} data-x="dropzone" onClick={() => void run()} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') void run(); }}>
            <div className={s.dzIn}><div className={s.dzArrow}><Download size={18} /></div><b>Drop the sample here</b>Then watch.</div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** The sample clip on a card, to drag onto the editor (or click). */
function Take({ onDrop, target }: { onDrop: () => void; target: React.RefObject<HTMLDivElement | null> }) {
  const card = React.useRef<HTMLDivElement>(null);
  const drag = React.useRef<{ x: number; y: number; dx: number; dy: number } | null>(null);
  const over = (e: React.PointerEvent) => {
    const r = target.current?.getBoundingClientRect();
    return !!r && e.clientX > r.left && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom;
  };
  const zone = () => target.current?.parentElement?.querySelector<HTMLElement>('[data-x="dropzone"]');
  return (
    <div className={s.takeBox}>
      <div ref={card} className={s.take} role="button" tabIndex={0} aria-label="The sample clip: drop it on the editor"
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onDrop(); }}
        onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, dx: 0, dy: 0 }; e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.dataset.drag = ''; }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          d.dx = e.clientX - d.x; d.dy = e.clientY - d.y;
          e.currentTarget.style.transform = `translate(${d.dx}px, ${d.dy}px) rotate(3deg) scale(1.04)`;
          const z = zone();
          if (z) { if (over(e)) z.dataset.hot = ''; else delete z.dataset.hot; }
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          delete e.currentTarget.dataset.drag;
          if (!d) return;
          if (Math.hypot(d.dx, d.dy) < 6 || over(e)) onDrop();
          else e.currentTarget.style.transform = '';
        }}>
        <img src={poster} alt="" draggable={false} />
        <span><b>sample-take.mp4</b><i className={s.mono} style={{ fontStyle: 'normal' }}>{fmt(TAKE_SECONDS)}</i></span>
      </div>
      <div className={s.takeHint}>
        <svg width="46" height="22" viewBox="0 0 46 22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M2 16c10-12 24-13 40-6" /><path d="M35 4l8 6-9 4" /></svg>
        over there
      </div>
    </div>
  );
}

/* ---------------- 3: edit by chat ---------------- */

type Note = { id: 'card' | 'broll' | 'cut'; text: string };
const NOTES: Note[] = [
  { id: 'card', text: 'Add a title card here' },
  { id: 'broll', text: 'Put B-roll over this part' },
  { id: 'cut', text: 'Cut the last sentence' },
];
type Line = { text: string; ok?: boolean; last?: boolean };

function StepChat({ title, agent }: { title: (t: string) => React.ReactNode; agent: string | null }) {
  const { frame, scene } = useScene();
  const [dragged, setDragged] = React.useState(false);
  const [sent, setSent] = React.useState(false);
  const [range, setRange] = React.useState<{ a: number; b: number } | null>(null);
  const [used, setUsed] = React.useState<Note['id'][]>([]);
  const [busy, setBusy] = React.useState(false);
  const [mine, setMine] = React.useState<{ text: string; range: { a: number; b: number } | null } | null>(null);
  const [lines, setLines] = React.useState<Line[]>([]);
  const [draft, setDraft] = React.useState('');
  const name = agent ?? 'Claude';

  React.useEffect(() => {
    if (!scene) return;
    scene.finished();
    scene.selectable((r) => { setRange({ ...r }); setDragged(true); });
  }, [scene]);

  async function send(note: Note, text = note.text) {
    if (!scene || busy) return;
    setBusy(true);
    setUsed((now) => [...now, note.id]);
    let r = scene.selection();
    if (note.id !== 'cut' && !r) { scene.select(4.5, 8.5); r = scene.selection(); }
    setMine({ text, range: note.id === 'cut' ? null : r });
    setLines([]);
    const say = async (line: string, ms: number) => {
      setLines((now) => [...now.map((l) => ({ ...l, ok: true })), { text: line }]);
      await new Promise((done) => { window.setTimeout(done, ms); });
    };
    await say('Reading the transcript', 800);
    if (note.id === 'card') {
      await say('Writing the card', 700);
      scene.place(r!, { card: 'Editing is repetitive' });
      await say('Placed it on the B-roll track', 600);
    } else if (note.id === 'broll') {
      await say('Finding a clip that fits', 800);
      scene.place(r!, { image: footage1 });
      await say('Placed it on the B-roll track', 600);
    } else {
      await say('Found it: “I also prefer to flip…”', 600);
      const { before, after } = await scene.cutLast();
      await say(`Cut it. ${fmt(before)} is now ${fmt(after)}.`, 400);
    }
    setLines((now) => [...now.map((l) => ({ ...l, ok: true })), { text: 'Done. Have a look.', ok: true, last: true }]);
    scene.clearSelection();
    setRange(null);
    setSent(true);
    setBusy(false);
  }

  const side = (
    <>
      <div className={s.sideHead}>Chat<span className={s.aiName}><ProviderMark id={name.toLowerCase().includes('codex') ? 'openai' : 'claude'} size={13} />{name}</span></div>
      <div className={s.msgs}>
        {mine ? <div className={s.me}>{mine.range ? <span className={`${s.chip} ${s.mono}`}>{fmt(mine.range.a)} to {fmt(mine.range.b)}</span> : null}{mine.text}</div> : null}
        {lines.length ? (
          <div className={s.ai}>
            {lines.map((l, i) => <div key={i} className={s.aiLine} data-ok={l.ok ? '' : undefined} data-last={l.last ? '' : undefined}><i />{l.text}</div>)}
          </div>
        ) : null}
      </div>
      <div className={s.sugs}>
        {NOTES.map((n) => <button key={n.id} type="button" disabled={busy || used.includes(n.id)} onClick={() => void send(n)}>{used.includes(n.id) ? <Check size={13} /> : <ArrowRight size={13} />}{n.text}</button>)}
      </div>
      <form className={s.composer} onSubmit={(e) => {
        e.preventDefault();
        const text = draft.trim();
        const note = NOTES.find((n) => !used.includes(n.id));
        if (!text || !note) return;
        setDraft('');
        void send(note, text);
      }}>
        {range ? <span className={`${s.chip} ${s.mono}`}>{fmt(range.a)} to {fmt(range.b)}</span> : null}
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Say what to change" aria-label="Say what to change" />
        <button type="submit" className={s.send} aria-label="Send"><ArrowUp size={14} /></button>
      </form>
    </>
  );

  return (
    <section className={s.step} key="3">
      <div className={s.copy}>
        <div className={s.kick}>Editing</div>
        {title('Now say what to change.')}
        <p className={s.lede}>The chat runs on your own Claude or Codex. Try it on the sample.</p>
        <ul className={s.checks}>
          <li data-state={dragged ? 'ok' : 'work'}><CheckDot /><span><b>Drag across the timeline</b></span></li>
          <li data-state={sent ? 'ok' : dragged ? 'work' : undefined}><CheckDot /><span><b>Send a note</b></span></li>
        </ul>
        <img className={s.mascot} src={beaverHeadphones} alt="" />
      </div>
      <div className={s.stage}><ChatFrame frame={frame} side={side} /></div>
    </section>
  );
}

/* the chat side changes, the editor must not: the side is portalled into a frame rendered once */
function ChatFrame({ frame, side }: { frame: React.Ref<HTMLDivElement>; side: React.ReactNode }) {
  const [slot, setSlot] = React.useState<HTMLElement | null>(null);
  const holder = React.useMemo(() => <div ref={(el) => setSlot(el)} style={{ display: 'contents' }} />, []);
  return <><EditorFrame side={holder} frame={frame} />{slot ? createPortal(side, slot) : null}</>;
}

/* ---------------- 4: looks and captions ---------------- */

const LOOKS: [string, string][] = [
  [lookNatural, 'Clean natural'], [lookGolden, 'Golden room'], [lookBright, 'Bright airy'],
  [lookChrome, 'Classic chrome'], [lookTeal, 'Teal orange'], [lookMoody, 'Moody night'],
];
const CAPTION_STYLES = [['quiet', 'Quiet'], ['bold', 'Bold'], ['boxed', 'Boxed']] as const;
const LOOK_LINE = 'the long pauses that I take in between'.split(' ');

function StepLook({ title }: { title: (t: string) => React.ReactNode }) {
  const [look, setLook] = React.useState(0);
  const [under, setUnder] = React.useState(0);
  const [picked, setPicked] = React.useState(false);
  const [style, setStyle] = React.useState<(typeof CAPTION_STYLES)[number][0]>('quiet');
  const [word, setWord] = React.useState(0);
  React.useEffect(() => {
    if (picked) return undefined;
    const timer = window.setInterval(() => setLook((now) => { setUnder(now); return (now + 1) % LOOKS.length; }), 1900);
    return () => window.clearInterval(timer);
  }, [picked]);
  React.useEffect(() => {
    const timer = window.setInterval(() => setWord((n) => (n + 1) % (LOOK_LINE.length + 4)), 260);
    return () => window.clearInterval(timer);
  }, []);
  const now = Math.min(word, LOOK_LINE.length - 1);
  return (
    <section className={s.step} key="4">
      <div className={s.copy}>
        <div className={s.kick}>Your style</div>
        {title('Every video gets a look.')}
        <p className={s.lede}>These are the colour looks and caption styles, on the sample. Change them on any video in Modules.</p>
        <div className={s.capStyles}><span>Captions</span>
          {CAPTION_STYLES.map(([id, name]) => <button key={id} type="button" aria-pressed={style === id} onClick={() => setStyle(id)}>{name}</button>)}
        </div>
        <img className={s.mascot} src={beaverWave} alt="" />
      </div>
      <div className={s.stage}>
        <div className={s.lookWrap}>
          <div className={s.lookMon}>
            <img src={LOOKS[under]![0]} alt="" />
            <img key={look} src={LOOKS[look]![0]} alt="" data-wipe="" />
            <div className={s.lookName}>{LOOKS[look]![1]}</div>
            <div className={s.lcap} data-s={style}>
              <span>{LOOK_LINE.map((w, i) => <React.Fragment key={i}><span className={`${i <= word ? s.said : ''} ${i === now ? s.now : ''}`}>{w}</span>{' '}</React.Fragment>)}</span>
            </div>
          </div>
          <div className={s.looks}>
            {LOOKS.map(([src, name], i) => (
              <button key={name} type="button" aria-pressed={i === look} onClick={() => { setPicked(true); setUnder(look); setLook(i); }}><img src={src} alt="" />{name}</button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------------- 5: their own video ---------------- */

const VIDEO = /\.(mp4|mov|m4v|mkv|webm|avi|mts|m2ts|hevc|3gp)$/i;
function StepStart({ title, setup, failed, finish }: {
  title: (t: string) => React.ReactNode; setup: Setup; failed: boolean; finish: (then?: () => void) => Promise<void>;
}) {
  const picker = React.useRef<HTMLInputElement>(null);
  const [hot, setHot] = React.useState(false);
  const [link, setLink] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const hand = (files: File[]) => {
    const videos = files.filter((f) => (f.type.startsWith('video/') || VIDEO.test(f.name)) && f.size > 0);
    if (!videos.length) { setError('Drop a video file.'); return; }
    void finish(() => askHome({ kind: 'files', files: videos }));
  };
  const sp = setup.speech.state;
  const note = sp?.ready ? (setup.agents.length ? null : <><b>Speech model is ready.</b> Sign in to Claude or Codex below to edit by chat.</>)
    : setup.speech.downloading && sp ? <><b>Speech model: {Math.round(((sp.received ?? 0) / Math.max(1, sp.bytes)) * 100)}%.</b> You can drop a video now. The cut starts when the download ends.</>
      : <><b>One thing left.</b> The speech model isn’t downloaded yet. Start it in the bar below.</>;
  return (
    <section className={s.step} key="5">
      <div className={s.copy}>
        <div className={s.kick}>Start</div>
        {title('Your turn.')}
        <p className={s.lede}>Drop a video of yours. Or cut the full sample first.</p>
        {note ? <div className={s.note}>{note}</div> : null}
        {error || failed ? <p className={s.error} role="alert">{failed ? 'Couldn’t save setup. Try again.' : error}</p> : null}
      </div>
      <div className={s.stage}>
        <div className={s.fin}>
          <div className={s.drop} style={{ backgroundImage: `url(${sky})` }} data-hot={hot ? '' : undefined}
            onClick={() => picker.current?.click()}
            onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setHot(true); } }}
            onDragLeave={() => setHot(false)}
            onDrop={(e) => { e.preventDefault(); setHot(false); hand([...e.dataTransfer.files]); }}>
            <div className={s.dropText}>
              <b>Drop your first video</b>
              <span>MP4 or MOV. It never leaves this Mac.</span>
              <button type="button" onClick={(e) => { e.stopPropagation(); picker.current?.click(); }}>Choose a file</button>
            </div>
            <img className={s.dropBeaver} src={beaverPeek} alt="" />
            <input ref={picker} type="file" accept="video/*" multiple hidden onChange={(e) => hand([...(e.target.files ?? [])])} />
          </div>
          <div className={s.alts}>
            <div className={s.alt}>
              <div className={s.thumb}><img src={poster} alt="" /><i className={s.mono}>2:38</i></div>
              <div><h3>Cut the full sample</h3><p>The whole 2:38 take, ums and all. It downloads, then gets cut.</p>
                <button type="button" className={s.btn} onClick={() => void finish(() => askHome({ kind: 'sample' }))}><Play size={13} />Cut the sample</button></div>
            </div>
            <div className={`${s.alt} ${s.altLike}`}>
              <div><h3>Make it like that</h3><p>Paste a reel or YouTube link. Your video gets its pacing and caption style.</p>
                <form className={s.linkRow} onSubmit={(e) => { e.preventDefault(); const l = link.trim(); if (l) void finish(() => askHome({ kind: 'link', link: l })); }}>
                  <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" aria-label="Link to a reel or YouTube video" />
                  <button type="submit" className={s.btn} disabled={!link.trim()}>Copy its style</button>
                </form></div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------------- waveforms for the voice and music tracks ---------------- */

function waveforms() {
  const wave = (seed: number, amp: number, floor: number, color: string) => {
    const c = document.createElement('canvas');
    c.width = 600; c.height = 40;
    const x = c.getContext('2d');
    if (!x) return 'none';
    x.fillStyle = color;
    let r = seed;
    const rnd = () => (r = (r * 9301 + 49297) % 233280) / 233280;
    for (let i = 0; i < 200; i++) {
      const env = Math.max(0, Math.sin(i / 7 + seed) + 0.4) * Math.max(0.2, Math.sin(i / 2.3) * 0.5 + 0.6);
      const h = Math.max(1.5, (floor + env * amp * rnd()) * 34);
      x.fillRect(i * 3, 20 - h / 2, 2, h);
    }
    return `url(${c.toDataURL()})`;
  };
  return {
    '--wave-noisy': wave(3, 0.55, 0.42, 'rgba(190,240,215,.55)'),
    '--wave-clean': wave(3, 0.95, 0.02, 'rgba(190,240,215,.9)'),
    '--wave-music': wave(11, 0.5, 0.1, 'rgba(200,205,255,.5)'),
  };
}
