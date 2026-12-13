import * as React from 'react';
import { appHost, type MediaSources, type ProjectFile } from 'promptcut/studio';
import { useVideoPlayback } from 'promptcut/studio/react';
import { Bell, BellRing, Film } from 'lucide-react';
import styles from './CopyFootage.module.css';

/** Preview imports without inserting, moving the film playhead or starting audio.
 * Unmounting the project or completing the first edit retires this player. */
export function CopyFootage({ projectId, files, sources }: {
  projectId: string; files: readonly ProjectFile[];
  sources: MediaSources;
}) {
  const [choice, choose] = React.useState((): string => {
    try {
      const hint = JSON.parse(localStorage.getItem('promptcut.firstImport') || 'null');
      if (hint?.project === projectId && typeof hint.path === 'string' && Date.now() - hint.at < 600000) return hint.path;
    } catch { /* Show the first available import instead. */ }
    return '';
  });
  const file = files.find(f => f.path === choice) ?? files[0]!;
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
