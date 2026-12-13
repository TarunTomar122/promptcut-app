import * as React from 'react';
import { appHost, type MediaSources, type ProjectFile } from 'promptcut/studio';
import { useVideoPlayback } from 'promptcut/studio/react';
import { AudioLines, Bell, BellRing, ChevronLeft, ChevronRight, Film, Image as Photo, Sparkles } from 'lucide-react';
import { stillHasSmallCopy, stillThumbUrl } from '../lib/still-thumbs';
import styles from './CopyFootage.module.css';

type Originals = {
  projectId: string;
  files: readonly ProjectFile[];
  sources: MediaSources;
  file: ProjectFile;
  choose: (path: string) => void;
};

export function useOriginalPreview(projectId: string, files: readonly ProjectFile[], sources: MediaSources): Originals | null {
  const initial = React.useMemo((): string => {
    try {
      const hint = JSON.parse(localStorage.getItem('promptcut.firstImport') || 'null');
      if (hint?.project === projectId && typeof hint.path === 'string' && Date.now() - hint.at < 600000) return hint.path;
    } catch { /* Show the first available import instead. */ }
    return '';
  }, [projectId]);
  const [picked, setPicked] = React.useState<{ project: string; path: string }>();
  const choice = picked?.project === projectId ? picked.path : initial;
  const file = files.find(f => f.path === choice) ?? files[0];
  return file ? { projectId, files, sources, file, choose: path => setPicked({ project: projectId, path }) } : null;
}

/** Preview imports without inserting, moving the film playhead or starting audio.
 * Unmounting the project or completing the first edit retires this player. */
export function CopyFootage({ projectId, files, sources, file, choose }: Originals) {
  // A film URL can start serving a proxy between range requests. Keep this
  // player on one file, including when the user seeks after a long pause.
  const playback = useVideoPlayback(file, sources);
  const name = file.path.split('/').pop();
  const media = React.useRef<HTMLMediaElement | null>(null);
  React.useEffect(() => {
    const video = media.current;
    if (!video) return;
    const pause = () => { if (document.hidden) video.pause(); };
    document.addEventListener('visibilitychange', pause);
    window.addEventListener('pagehide', pause);
    return () => {
      document.removeEventListener('visibilitychange', pause);
      window.removeEventListener('pagehide', pause);
      video.pause();
    };
  }, [file.path, playback.src, playback.failed]);
  const still = '/api/projects/' + encodeURIComponent(projectId) + '/media?what=frame&ms=500&w=720&path=' + encodeURIComponent(file.path) + '&v=' + file.mtimeMs;
  return <div className={styles.stage} data-copy-footage="" onPointerDown={e=>e.stopPropagation()} onClick={e=>e.stopPropagation()}>
    {file.kind === 'audio' ? <audio key={file.path} ref={el => { media.current = el; }} controls preload="metadata"
        aria-label={'Original · ' + name} src={playback.src} onError={playback.onError} />
      : file.kind === 'video' && playback.src && !playback.failed
      ? <video ref={el => { media.current = el; }} aria-label={'Original · ' + name} key={file.path} poster={still} src={playback.src}
          controls playsInline preload="auto" onError={playback.onError} />
      : <img alt={name} src={file.kind === 'video' ? still : sources.file(file)} />}
    <div className={styles.label}>
      <Film size={13}/>Original
      {files.length > 1 ? <select aria-label="Preview original footage" value={file.path} onChange={e=>choose(e.target.value)}>
        {files.map(f=><option key={f.path} value={f.path}>{f.path.split('/').pop()}</option>)}
      </select> : <span>{name}</span>}
    </div>
    {playback.preparing && <span className={styles.failed} role="status">Preparing preview…</span>}
    {playback.failed && <span className={styles.failed}>{file.kind === 'audio' ? 'Audio preview unavailable' : 'Still preview · This file can’t play here.'}</span>}
  </div>;
}


// Uses the same preference and notification service as Settings. Only a
// deliberate click can turn on desktop notifications for background edits.
export function FootageStatus() {
  const notices = appHost?.notifications;
  const [on, setOn] = React.useState<boolean | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    if (!notices) return;
    let read = true;
    const off = notices.onChange(next => { read = false; setOn(next); });
    void notices.get().then(next => { if (read) setOn(next); }).catch(() => {});
    return () => { read = false; off(); };
  }, [notices]);
  async function change() {
    if (!notices || saving) return;
    setSaving(true);
    try { await notices.set(!on); setOn(!on); setFailed(false); }
    catch { setFailed(true); }
    finally { setSaving(false); }
  }
  return <div className={styles.status}>
    <span>Preview original footage</span>
    {on !== null && <button type="button" disabled={saving} data-notify-edits="" aria-pressed={on}
      title="Desktop notifications for all background edits. Change anytime in Settings." onClick={change}>
      {on ? <BellRing size={14}/> : <Bell size={14}/>}
      {failed ? 'Retry notification setting' : on ? 'Edit alerts on' : 'Notify when ready'}
    </button>}
  </div>;
}

// A small window into the imports. Paging only changes the source viewer.
// Keep the animation independent of the playback clock and the job's progress.
const pageSize = 5;
export function OriginalStrip({ originals, working }: { originals: Originals; working: boolean }) {
  const { projectId, files, sources, file, choose } = originals;
  const first = Math.floor(files.indexOf(file) / pageSize) * pageSize;
  const shown = files.slice(first, first + pageSize);
  const pages = files.length > pageSize;
  return <div className={styles.wait} data-original-strip="" data-working={working}>
    <div className={styles.reel} role="group" aria-label="Preview originals" onPointerDown={e => e.stopPropagation()}>
      {pages && <button type="button" className={styles.arrow} aria-label="Previous originals" disabled={!first}
        onClick={() => choose(files[first - pageSize]!.path)}><ChevronLeft size={15}/></button>}
      <div className={styles.film}>
        <div className={styles.frames}>
          {shown.length < 3 && <span className={styles.wing} aria-hidden />}
          {shown.map(item => {
            const src = item.kind === 'video' ? sources.poster?.(item)
              : item.kind === 'image' && stillHasSmallCopy(item.path) ? stillThumbUrl(projectId, item.path, item.mtimeMs) : undefined;
            const Icon = item.kind === 'audio' ? AudioLines : item.kind === 'image' ? Photo : Film;
            return <button type="button" key={item.path} className={styles.frame} title={'Preview ' + item.name}
              aria-label={'Preview ' + item.name} aria-pressed={item === file} onClick={() => choose(item.path)}>
              <Icon size={18} aria-hidden />
              {src && <span key={src} className={styles.poster} aria-hidden style={{ backgroundImage: `url("${src}")` }}>
                <img alt="" src={src} draggable={false} decoding="async"
                  onLoad={e => { const img = e.currentTarget; img.classList.toggle(styles.portrait!, img.naturalHeight > img.naturalWidth); }}
                  onError={e => { e.currentTarget.hidden = true; }} />
              </span>}
            </button>;
          })}
          {shown.length < 3 && <span className={styles.wing} aria-hidden />}
        </div>
        <div className={styles.wave} aria-hidden />
        {working && <div className={styles.scan} aria-hidden />}
      </div>
      {pages && <button type="button" className={styles.arrow} aria-label="Next originals" disabled={first + pageSize >= files.length}
        onClick={() => choose(files[first + pageSize]!.path)}><ChevronRight size={15}/></button>}
    </div>
    <div className={styles.caption} role="status">
      {working && <Sparkles size={14} aria-hidden />}
      <strong>{working ? 'Creating your edit' : 'Your footage is ready'}</strong>
      <span>{files.length === 1 ? file.name : files.length + ' originals'}</span>
    </div>
  </div>;
}
