import React from 'react';
import { Check, Loader2, Play, Plus, RefreshCw, Search, Square, Wind, AudioLines } from 'lucide-react';
import { pluginApi } from '@/lib/plugin-api';
import { projectEvents } from '../../api';

type Sound = { id: string; name: string; transition: boolean; local: boolean };
type Cue = { id: string; title: string; at: number; locked: boolean };
type List = { items: Sound[]; placed: Cue[] };
function time(at: number) {
  const cs = Math.round(at * 100);
  return Math.floor(cs / 6000) + ':' + ((cs % 6000) / 100).toFixed(2).padStart(5, '0');
}
const groups = ['Transitions', 'Clicks & typing', 'Pops & alerts', 'Hits & textures', 'More sounds'];
function groupOf(s: Sound) {
  if (s.transition) return 0;
  if (/click|key|typ|shutter|switch|tap/i.test(s.name)) return 1;
  if (/ding|pop|bubble|message|plop|sparkle|success|alert|notif/i.test(s.name)) return 2;
  if (/impact|hit|knock|paper|thump|snap/i.test(s.name)) return 3;
  return 4;
}
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function SoundEffects({ project, ms, onPreview }: { project: string; ms: number; onPreview: () => void }) {
  const api = React.useMemo(() => pluginApi('autocut', { project }), [project]);
  const path = 'projects/' + encodeURIComponent(project) + '/sound-effects';
  const [list, setList] = React.useState<List>();
  const [query, setQuery] = React.useState('');
  const [peak, setPeak] = React.useState(-16);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [busy, setBusy] = React.useState('');
  const [playing, setPlaying] = React.useState('');
  const [loading, setLoading] = React.useState('');
  const [selection, setSelection] = React.useState<string | null>(null);
  const player = React.useRef<HTMLAudioElement | null>(null);
  const generation = React.useRef(0);
  const saving = React.useRef(false);
  const stop = React.useCallback(() => {
    const current = player.current;
    player.current = null;
    if (current) { current.pause(); current.removeAttribute('src'); current.load(); }
    setPlaying(''); setLoading('');
  }, []);
  const refresh = React.useCallback(async () => {
    const key = ++generation.current;
    try {
      const data = await api.get<List>(path);
      if (generation.current === key) setList(data);
    } catch (e) { if (generation.current === key) setError(message(e)); }
  }, [api, path]);
  React.useEffect(() => {
    void refresh();
    let timer: ReturnType<typeof setTimeout>;
    const off = projectEvents(project, event => {
      if (event.type !== 'files' && event.type !== 'followed') return;
      clearTimeout(timer); timer = setTimeout(() => void refresh(), 180);
    });
    return () => { clearTimeout(timer); off(); generation.current++; stop(); };
  }, [project, refresh, stop]);
  React.useEffect(() => {
    // Auditions are rendered at the maximum picker level, then attenuated locally.
    if (player.current) player.current.volume = 10 ** ((peak + 8) / 20);
  }, [peak]);
  const play = async (sound: Sound) => {
    stop();
    if (playing === sound.id || loading === sound.id) return;
    setError(''); setNotice(''); onPreview();
    const audio = new Audio('/api/plugins/autocut/' + path + '?preview=' + encodeURIComponent(sound.id));
    player.current = audio;
    audio.volume = 10 ** ((peak + 8) / 20);
    audio.onended = () => { if (player.current === audio) stop(); };
    setLoading(sound.id);
    try {
      await audio.play();
      if (player.current === audio) { setLoading(''); setPlaying(sound.id); }
    } catch {
      if (player.current === audio) { stop(); setError('Couldn’t play this sound. Try another.'); }
    }
  };
  const seconds = ms / 1000;
  const near = (list?.placed ?? []).filter(c => Math.abs(c.at - seconds) <= 0.65 && !c.locked)
    .sort((a, b) => Math.abs(a.at - seconds) - Math.abs(b.at - seconds));
  const target = near.find(c => c.id === selection) ?? (selection === '' ? undefined : near[0]);
  const at = target?.at ?? seconds;
  React.useEffect(() => {
    if (selection !== null && !near.some(c => c.id === selection) && !near.length) setSelection(null);
  }, [selection, near]);
  const apply = async (sound: Sound) => {
    if (saving.current) return;
    saving.current = true;
    stop(); setBusy(sound.id); setError(''); setNotice('');
    try {
      const result = await api.post<{ clips: { id: string }[] }>(path, { id: sound.id, peak, at, replace: target?.id });
      setSelection(result.clips[0]?.id ?? null);
      setNotice((target ? 'Replaced sound' : 'Added sound') + ' at ' + time(at));
      await refresh();
    } catch (e) { setError(message(e)); await refresh(); }
    finally { setBusy(''); saving.current = false; }
  };
  const items = list?.items.filter(x => (x.name + ' ' + x.id + (x.transition ? ' transition whoosh' : '')).toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  return <section data-sound-drawer="" className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto px-3 pt-3 text-[12px] text-[var(--text)] [&>*]:shrink-0">
    <div className="flex items-center justify-between gap-2"><h2 className="text-[14px] font-semibold">Sound effects</h2>
      <span className="tabular-nums text-[var(--text-muted)]">{time(at)}</span></div>
    {near.length ? <select aria-label="Sound to replace" className="w-full rounded-lg bg-[var(--bg-field)] p-2" value={target?.id ?? ''} onChange={e => setSelection(e.target.value)}>
      {near.map(c => <option key={c.id} value={c.id}>Replace {c.title} · {time(c.at)}</option>)}
      <option value="">Add at playhead</option>
    </select> : <p className="text-[var(--text-muted)]">Add at the playhead. Move over a sound to replace it.</p>}
    <label className="flex items-center gap-2 py-1">Volume
      <input type="range" min={-32} max={-8} step={1} value={peak} aria-label="Effect volume" aria-valuetext={peak + ' dBFS peak'}
        className="min-w-0 flex-1 accent-[var(--accent)]" onChange={e => setPeak(Number(e.target.value))} />
      <span className="tabular-nums">{peak} dB</span>
    </label>
    <label className="flex items-center gap-2 rounded-lg bg-[var(--bg-field)] px-2.5 py-2 text-[var(--text-muted)]">
      <Search size={14} /><input type="search" className="min-w-0 flex-1 bg-transparent outline-none" aria-label="Search sounds" placeholder="Search sounds" value={query} onChange={e => setQuery(e.target.value)} />
    </label>
    {error ? <div role="alert" className="text-[var(--err)]">{error} <button type="button" onClick={() => { setError(''); void refresh(); }}>Retry</button></div>
      : notice && <p role="status" className="flex items-center gap-1 text-[var(--accent)]"><Check size={13} />{notice}</p>}
    <div className="pb-3">
      {!list && !error ? <span role="status">Loading sounds…</span> : list && !items.length ? 'No matching sounds' : null}
      {groups.map((group, index) => {
        const rows = items.filter(s => groupOf(s) === index);
        return rows.length ? <React.Fragment key={group}>
          <h3 className="mb-1 mt-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">{group}</h3>
          {rows.map(s => {
            const active = playing === s.id || loading === s.id;
            const Icon = loading === s.id ? Loader2 : active ? Square : Play;
            const Add = busy === s.id ? Loader2 : target ? RefreshCw : Plus;
            const Mark = s.transition ? Wind : AudioLines;
            return <div key={s.id} className="flex items-center gap-1 rounded-lg py-1 hover:bg-[var(--bg-hover)]">
              <button type="button" aria-label={(active ? 'Stop ' : 'Preview ') + s.name} title={s.name}
                className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => void play(s)}>
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                  <Icon size={13} fill={loading === s.id ? 'none' : 'currentColor'} className={loading === s.id ? 'animate-spin' : ''} />
                </span>
                <span className="min-w-0"><span className="block truncate font-medium capitalize">{s.name}</span>
                  <span className="flex items-center gap-1 text-[11px] text-[var(--text-muted)]"><Mark size={11} />{s.local ? 'Your sounds' : s.id.startsWith('sfx/') ? 'Included' : 'Project'}</span>
                </span>
              </button>
              <button type="button" disabled={!!busy} onClick={() => void apply(s)} title={target ? 'Replace this sound' : 'Add at playhead'}
                aria-label={(target ? 'Replace with ' : 'Add ') + s.name} className="shrink-0 rounded-lg p-2 text-[var(--accent)] hover:bg-[var(--accent-soft)] disabled:opacity-50">
                <Add size={16} className={busy === s.id ? 'animate-spin' : ''} />
              </button>
            </div>;
          })}
        </React.Fragment> : null;
      })}
    </div>
  </section>;
}
