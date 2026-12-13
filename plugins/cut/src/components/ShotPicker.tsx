import React from 'react';
import { ChevronLeft, Film, Loader2, Search } from 'lucide-react';
import type { ProjectFile } from 'promptcut/studio';
import { fitMoment, scanShots, type Moment, type Scan, type Shot, type Window } from '../lib/shot-selection';
import styles from './TakeFinder.module.css';

const time = (ms:number) => Math.floor(ms/60000) + ':' + ((ms%60000)/1000).toFixed(2).padStart(5,'0');
const name = (path:string) => path.split('/').at(-1);
type Props = {
  project:string; files:ProjectFile[]; window:Window; text:string;
  preview:(file:ProjectFile, shot:Shot)=>React.ReactNode;
  apply:(shot:Shot)=>void;
};

export function ShotPicker({project,files,window:room,text,preview,apply}:Props) {
  const [query, search] = React.useState('');
  const [scan, show] = React.useState<Scan>();
  const [busy, setBusy] = React.useState('');
  const [error, setError] = React.useState('');
  const [sample, choose] = React.useState<Moment>();
  const [shot, trim] = React.useState<Shot|null>(null);
  const active = React.useRef<AbortController|null>(null);
  const cancel = () => { active.current?.abort(); active.current = null; setBusy(''); };
  React.useEffect(() => () => active.current?.abort(), []);
  const read = async (file:string) => {
    if (active.current) return;
    const ctrl = active.current = new AbortController();
    setBusy(file); setError('');
    try {
      const data = await scanShots(project,file,ctrl.signal);
      if (ctrl.signal.aborted) return;
      if (data.still) {
        const photo = {at:0,start:0,end:room.length+room.lead,thumbnail:''};
        show(data); choose(photo); trim(fitMoment(data,photo,room,false));
      } else if (!data.samples.length) setError('No shots found. Choose another recording.');
      else show(data);
    } catch (e) {
      if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : 'Couldn’t find shots.');
    } finally {
      if (active.current === ctrl) { active.current=null; setBusy(''); }
    }
  };
  const candidates = files.filter(f=>f.path.toLowerCase().includes(query.trim().toLowerCase()));
  const file = files.find(f=>f.path===scan?.file);
  const length = shot ? shot.end-shot.start : 0;
  const cross = sample && shot && (shot.start < sample.start || shot.end > sample.end);
  return <div className={styles.review} data-shot-picker="">
    <div className={styles.browse}>
      {busy ? <div className={styles.loading}>
        <Loader2 className="motion-safe:animate-spin" size={24}/>
        <strong role="status">Finding shots on this device…</strong><span>{name(busy)}</span>
        <button onClick={cancel}>Stop</button>
      </div> : scan ? <>
        <button className={styles.shotBack} onClick={()=>{ show(undefined); choose(undefined); trim(null); }}>
          <ChevronLeft size={16}/>All footage<span>{name(scan.file)}</span>
        </button>
        {scan.still ? <small>Photo · {scan.w} × {scan.h}<br/>Choose how long it stays on screen.</small> : <>
        <small>{scan.samples.length} {scan.samples.length===1?'moment':'moments'} · {time(scan.duration)}{scan.cached?' · Already scanned':''}</small>
        {scan.note && <small>{scan.note}</small>}
        <div className={styles.tiles}>
          {scan.samples.map((m,i)=><button key={i} aria-pressed={m===sample} data-shot-at={m.at}
            onClick={()=>{ choose(m); trim(fitMoment(scan,m,room,false)); }}>
            <img alt="" src={m.thumbnail}/><span>{time(m.start)} – {time(m.end)}</span>
          </button>)}
        </div></>}
      </> : <>
        <strong>Choose a video or photo</strong>
        <small>Choose a video to see its shots, or a photo to show over the line.</small>
        <label className={styles.search}><Search size={16}/><input aria-label="Search footage" placeholder="Search videos and photos" value={query} onChange={e=>search(e.target.value)}/></label>
        {error && <small role="alert">{error}</small>}
        <div className={styles.list}>
          {candidates.length===0 && <p>No matching files</p>}
          {candidates.map(f=><button key={f.path} className={styles.shotFile} title={f.path}
            onClick={()=>void read(f.path)}><Film size={16}/><span>{name(f.path)}</span>{f.kind==='image' ? <small>Photo</small> : !!f.durationMs && <small>{time(f.durationMs)}</small>}</button>)}
        </div>
      </>}
    </div>
    <div className={styles.detail}>
      {shot && file && scan && sample ? <>
        {preview(file,shot)}
        <small>“{text}”</small>
        {!scan.still && <label className={styles.trim}>Source in
          <input type="range" step={1} min={0} max={scan.duration-length} value={shot.start} disabled={scan.duration===length}
            onChange={e=>{const start=e.target.valueAsNumber;trim({...shot,start,end:start+length});}}/>
          <output>{time(shot.start)}</output>
        </label>}
        {!room.voice && <>
          <label className={styles.trim}>Duration
            <input type="range" step={1} min={shot.offset<0 ? 100-shot.offset : 40} max={scan.still ? room.length-shot.offset : Math.min(scan.duration-shot.start,room.length-shot.offset)}
              value={length} onChange={e=>trim({...shot,end:shot.start+e.target.valueAsNumber})}/>
            <output>{(length/1000).toFixed(2)} s</output>
          </label>
          <label className={styles.trim}>On line
            <input type="range" step={1} min={-Math.min(room.lead,Math.max(0,length-100))} max={room.length-length}
              value={shot.offset} onChange={e=>trim({...shot,offset:e.target.valueAsNumber})}/>
            <output>{(shot.offset/1000).toFixed(2)} s</output>
          </label>
          {room.lead > 0 && <label className={styles.include}><input type="checkbox" checked={shot.offset<0}
            disabled={shot.offset>=0 && !fitMoment(scan,sample,room,true)}
            onChange={e=>trim(fitMoment(scan,sample,room,e.target.checked))}/>Cover the cut from the previous line</label>}
        </>}
        {cross && <small role="status">This range extends outside the detected shot.</small>}
        <button className={styles.primary} onClick={()=>apply(shot)}>Use this shot</button>
      </> : <div className={styles.shotPrompt}>
        <Film size={26}/><strong>{room.voice?'Picture for voiceover':'B-roll for this line'}</strong>
        <p>“{text}”</p>
        <small>{sample?'This shot is too short. Choose another moment.':room.voice?'Choose a photo or a video at least '+(room.length/1000).toFixed(2)+' s long to cover the voice.':'Choose a moment to preview it with your original sound.'}</small>
      </div>}
    </div>
  </div>;
}
