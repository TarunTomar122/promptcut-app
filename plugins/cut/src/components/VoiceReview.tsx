import React from 'react';
import { Loader2, Pause, Play } from 'lucide-react';
import type { Passage } from '../lib/dialogue-cut';
import { readLines } from '../lib/read-lines';
import styles from './DialogueEditor.module.css';

type Voice = {
  id: string; name: string; at: number; length: number; fixed: boolean; heard: boolean;
  before: number | null; change: { to: number; db: number; mixGain: string } | null;
};
export type Levels = { rev: string; identity: string; rows: Voice[] };
export type Adjust = (plan: Levels, ids: string[], signal: AbortSignal) => Promise<void>;
type Props = {
  projectId: string; rev: string | null; busy: boolean; playing: boolean; nowMs: number;
  adjust: Adjust; back: () => void; stop: () => void; listen: (p: Passage, skip: boolean) => void;
  close: () => void; lock: (pending: boolean) => void;
};

const clock = (s: number) => Math.floor(s / 60) + ':' + String(Math.floor(s) % 60).padStart(2, '0');
function spread(values: number[]) {
  return (Math.max(...values) - Math.min(...values)).toFixed(1);
}

export function VoiceReview({ projectId, rev, busy, playing, nowMs, adjust, back, stop, listen, lock, close }: Props) {
  const [plan, setPlan] = React.useState<Levels | null>(null);
  const [kept, keep] = React.useState(new Set<string>());
  const [progress, report] = React.useState('Measuring voices…');
  const [error, fail] = React.useState('');
  const [applying, apply] = React.useState(false);
  const controller = React.useRef<AbortController | null>(null);
  const measure = React.useCallback(() => {
    controller.current?.abort();
    const { signal } = controller.current = new AbortController();
    setPlan(null); keep(new Set()); fail(''); report('Measuring voices…');
    void readLines<Levels>(projectId, { levels: true }, signal, p => report(p.message))
      .then(result => { if (!signal.aborted) setPlan(result); })
      .catch(e => { if (!signal.aborted) fail(e.message); });
  }, [projectId]);
  React.useEffect(() => {
    measure();
    return () => controller.current?.abort();
  }, [measure]);

  const rows = plan?.rows ?? [];
  const selected = rows.filter(r => r.change && !kept.has(r.id));
  const before = rows.flatMap(r => r.before === null ? [] : [r.before]);
  const after = rows.flatMap(r => r.before === null ? [] : [r.before + (kept.has(r.id) ? 0 : r.change?.db ?? 0)]);
  const stale = plan && rev !== plan.rev;
  const commit = async () => {
    if (busy || applying || stale || !selected.length || !plan || !controller.current) return;
    stop(); lock(true); apply(true);
    try {
      await adjust(plan, selected.map(r => r.id), controller.current.signal);
      close();
    } catch (e) { fail(e instanceof Error ? e.message : 'Couldn’t set the levels. Try again.'); }
    finally { lock(false); apply(false); }
  };
  return <>
    <div className={styles.voiceIntro}>
      <button disabled={applying} onClick={() => { stop(); back(); }}>← Back to transcript</button>
      <h3>Balance voices</h3>
      {plan && before.length > 1 &&
        <p>Volume difference <strong>{spread(before)} → {spread(after)} LU</strong></p>}
      <small>Compare original clips and estimated loudness after adjustment. Music and sound effects stay as they are.</small>
    </div>
    {error || stale ? <div role="alert" className={styles.alert}>
      {error || 'The timeline changed. Measure again to update these levels.'}
      <button disabled={busy} onClick={measure}>Measure again</button>
    </div> : !plan ? <div className={styles.start}>
      <Loader2 className="motion-safe:animate-spin" size={22}/>
      <p role="status">{progress}</p><button onClick={back}>Stop</button>
    </div> : <>
      <div className={styles.list} data-voice-levels="">
        {!rows.length && <p>No audible voice clips found. Check the muted tracks and original files.</p>}
        {rows.map(({ id, at, length, name, before, change, fixed, heard }) => {
          const active = playing && at * 1000 <= nowMs && nowMs < (at + length) * 1000;
          const enabled = !!change && !kept.has(id);
          return <div key={id} className={styles.voice} data-current={active || undefined}>
            <button className={styles.at} disabled={applying} aria-label={(active ? 'Pause' : 'Hear original') + ' at ' + clock(at)}
              onClick={() => active ? stop() : listen({ startMs: Math.round(at * 1000), endMs: Math.round((at + length) * 1000),
                count: 0, text: '', overlap: false, partial: false }, false)}>
              {active ? <Pause size={13}/> : <Play size={13}/>}{clock(at)}
            </button>
            <label>
              <span><strong>{name}</strong>
                <small>{before === null ? 'Too short or quiet' : before.toFixed(1) + (enabled ? ' → ' + (before + change.db).toFixed(1) : '') + ' LUFS'}
                  {heard && ' · Detected voice'}</small>
              </span>
              {change ? <>
                <span>{change.db > 0 ? '+' : ''}{change.db.toFixed(1)} dB</span>
                <input type="checkbox" disabled={applying} checked={enabled} onChange={e => {
                  const next = new Set(kept);
                  if (e.target.checked) next.delete(id); else next.add(id);
                  keep(next);
                }}/>
              </> : <small>{fixed ? 'Locked or set by hand' : 'Unchanged'}</small>}
            </label>
          </div>;
        })}
      </div>
      <footer>
        <button className={styles.primary} disabled={applying || busy || !selected.length} onClick={() => void commit()}>
          {applying ? 'Checking clips…' : selected.length ? 'Adjust ' + selected.length + (selected.length === 1 ? ' clip' : ' clips') : 'No changes selected'}
        </button>
        {selected.length > 0 && <p>Only checked clips will change. Undo them together.</p>}
      </footer>
    </>}
  </>;
}
