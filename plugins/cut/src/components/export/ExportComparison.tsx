import * as React from 'react';
import { previewTimelineTime } from '../../lib/export-range';
import { Preview, exactRate, formatTimecode, filmSrcKind, type Film, type PreviewHandle, type ExportJob } from '@promptcut/film/page';

type Props = {
  changed: boolean; job: ExportJob; folder: string; film: Film; fps: number;
  mainTrack: number | null; url: (path: string) => string;
  close: () => void; openTimeline: (at: number) => void;
};

// Read the video clock when the person pauses or changes view. Keep the
// export mounted so returning to it doesn't lose their place.
export function ExportComparison({ changed, job, folder, film, fps, mainTrack, url, close, openTimeline }: Props) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const output = React.useRef<HTMLVideoElement>(null);
  const original = React.useRef<HTMLVideoElement>(null);
  const edit = React.useRef<PreviewHandle>(null);
  const [view, setView] = React.useState('Export');
  const [failure, setFailure] = React.useState('');
  const [a,b] = job.ask?.range ?? [0,5];
  const outputFps = job.ask?.kind === 'video' ? job.ask.fps : fps;
  const [elapsed, setElapsed] = React.useState(0);
  const at = previewTimelineTime(a, b, elapsed, outputFps);
  const track = mainTrack == null ? undefined : film.tracks[mainTrack];
  const active = track?.clips.filter(c => {
    const start = c.at ?? 0;
    return !c.disabled && !c.sound && !c.reverse && c.time?.length === 2 &&
      filmSrcKind(c.src) === 'video' && start <= at && at < start + (c.time[1]-c.time[0])/(c.speed ?? 1);
  });
  const source = active?.length === 1 ? active[0] : null;
  const local = source ? (source.time?.[0] ?? 0) + (at - (source.at ?? 0)) * (source.speed ?? 1) : 0;
  const sync = () => setElapsed(output.current?.currentTime ?? 0);
  React.useLayoutEffect(() => {
    const box = dialog.current!;
    box.showModal();
    return () => box.close();
  }, []);
  React.useEffect(() => {
    if (view === 'Timeline') {
      edit.current?.update(film);
      edit.current?.seek(at);
    }
    if (view === 'Original' && original.current) original.current.currentTime = local;
  }, [view, film, at, local]);
  function select(tab: string) {
    output.current?.pause();
    sync();
    setFailure('');
    setView(tab);
  }
  const endpoint = '/api/plugins/film/projects/' + encodeURIComponent(job.project) + '/exports/' + encodeURIComponent(job.id) + '/preview';
  return <dialog ref={dialog} aria-label="Check export" data-proof-modal="" onCancel={e=>{e.preventDefault();close();}}
    className="fixed inset-0 m-auto w-[min(95vw,1080px)] rounded-2xl border border-white/10 bg-[#111315] p-0 text-white shadow-2xl backdrop:bg-black/65">
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-[13px]">
      <div className="flex flex-1 flex-wrap items-baseline gap-x-3 pl-1">
        <strong className="whitespace-nowrap">Check export</strong>
        <span className="whitespace-nowrap tabular-nums text-white/65">Timeline time {formatTimecode(at * 1000, { fps, hours: b >= 3600 })}</span>
      </div>
      {['Original','Timeline','Export'].map(tab =>
        <button type="button" key={tab} onClick={()=>select(tab)} aria-pressed={tab===view}
          className="rounded-lg px-3 py-2 font-medium text-white/75 hover:bg-white/10 aria-pressed:bg-white aria-pressed:text-black">{tab}</button>)}
      <button type="button" onClick={close} className="ml-auto rounded-md px-3 py-2 hover:bg-white/10">Done</button>
    </header>
    <div className="relative h-[min(67vh,650px)] overflow-hidden bg-black">
      <video ref={output} controls preload="auto" playsInline aria-label="Exported preview" src={endpoint}
        hidden={view !== 'Export'} className="size-full object-contain" onPause={sync} onSeeked={sync} onTimeUpdate={sync}
        onError={()=>setFailure('Export unavailable here. Open the file from the export tray.')} />
      {view === 'Timeline' && <Preview ref={edit} folder={folder} stage={film.stage ?? { w:1920,h:1080 }}
        fps={exactRate(fps)} time={()=>at} onInfo={()=>{}} onError={e=>{if(e)setFailure('Timeline preview unavailable.')}} />}
      {view === 'Original' && (source ? <video ref={original} key={source.src} src={url(source.src)} muted playsInline
        aria-label="Original camera frame" className="size-full object-contain" onLoadedMetadata={e=>{e.currentTarget.currentTime=local;}}
        onError={()=>setFailure('Original unavailable. Check the file in Media.')} />
        : <p className="grid h-full place-items-center text-sm">No single camera clip at this point.</p>)}
      {failure && <p role="alert" className="absolute inset-0 grid place-items-center bg-black text-sm">{failure}</p>}
    </div>
    <footer className="flex items-center justify-between gap-4 p-4 text-[13px] text-white/65">
      <span>{changed ? <strong role="status" className="text-amber-200">Timeline changed since this preview. Compare with the current edit or make a new preview.</strong> : view === 'Export' ? 'Pause or scrub to compare this frame with the current edit.' :
        view === 'Timeline' ? 'Current timeline at this point' : 'Original footage on the main track'}</span>
      <button type="button" onClick={()=>openTimeline(at)} className="shrink-0 rounded-lg bg-white/10 px-3 py-2 text-white hover:bg-white/20">Go to timeline</button>
    </footer>
  </dialog>;
}
