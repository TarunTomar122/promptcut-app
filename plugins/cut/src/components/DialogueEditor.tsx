import React from 'react';
import { ArrowDown, ArrowUp, FileText, Loader2, Pause, Play, Scissors, Search, X } from 'lucide-react';
import { tighten } from '../lib/tighten';
import { matches, passage, wordIndex, type Dialogue, type Passage } from '../lib/dialogue-cut';
import { readLines, type SpeechProgress } from '../lib/read-lines';
import { VoiceReview, type Adjust } from './VoiceReview';
import styles from './DialogueEditor.module.css';

type Props = {
  projectId: string;
  rev: string | null;
  totalMs: number;
  nowMs: number;
  playing: boolean;
  busy: boolean;
  close: () => void;
  stop: () => void;
  seek: (ms: number) => void;
  listen: (p: Passage, skip: boolean) => void;
  ask?: (p: Passage) => void;
  listenAll: (ranges: Passage[]) => void;
  cutaways: (ranges: Passage[]) => { id: string; name: string; tail: number }[];
  adjust: Adjust;
  remove: (p: Passage[], rev: string, drop: string[]) => Promise<void>;
  risk: (p: Passage) => string | null;
};
const clock = (ms: number) => Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0') + '.' + Math.floor(ms / 100) % 10;
const label = (s: number) => s >= 60 ? clock(s * 1000) : Math.max(.1, s).toFixed(1) + 's';
const filename = (s: string) => s.split('/').pop();
const page = 60;

/** The words live on the film clock. No clip is changed until the person commits the selected range. */
export function DialogueEditor({ projectId, rev, totalMs, nowMs, playing, busy, close, stop, seek, listen, listenAll, cutaways, ask, adjust, remove, risk }: Props) {
  const modal = React.useRef<HTMLDialogElement>(null);
  const list = React.useRef<HTMLDivElement>(null);
  const abort = React.useRef<AbortController | null>(null);
  const saving = React.useRef(false);
  const [voices, balance] = React.useState(false);
  const [data, show] = React.useState<Dialogue | null>(null);
  const [reading, progress] = React.useState<SpeechProgress | null>(null);
  const [error, report] = React.useState('');
  const [working, work] = React.useState(false);
  const [query, search] = React.useState('');
  const [match, pick] = React.useState(0);
  const [selection, select] = React.useState<[number, number] | null>(null);
  const [from, setFrom] = React.useState(0);
  const [review, confirm] = React.useState(false);
  const [drop, exclude] = React.useState<string[]>([]);
  const [mode, view] = React.useState<'words'|'agent'|'pace'>('words');
  const proposals = mode !== 'words', pacing = mode === 'pace';
  const [pace,setPace] = React.useState<'natural'|'tight'>('natural');
  const [fillers,setFillers] = React.useState(false);
  const [savedPauses, savePauses] = React.useState<Set<string>>(new Set());
  const [kept, keep] = React.useState<Set<number>>(new Set());
  const [jump, go] = React.useState<number | null>(null);
  const dragging = React.useRef<number | null>(null);
  const { rows, words } = React.useMemo(() => wordIndex(data?.lines ?? []), [data]);
  const found = React.useMemo(() => matches(words, query), [words, query]);
  const selected = React.useMemo(() => selection && passage(words, selection[0], selection[1], totalMs), [words, selection, totalMs]);
  const stale = !!data && (!data.rev || data.rev !== rev);
  const lo = selection ? Math.min(...selection) : -1, hi = selection ? Math.max(...selection) : -1;
  const problem = selected ? risk(selected) : null;
  const unready = working || busy || stale;
  const leave = () => { if (!saving.current) { stop(); close(); } };
  React.useLayoutEffect(() => {
    const el = modal.current!;
    el.showModal();
    const release = () => { dragging.current = null; };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    return () => {
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      abort.current?.abort();
      el.close();
    };
  }, []);
  const read = async (measurePauses = false) => {
    if (abort.current || working) return;
    stop(); report(''); confirm(false); select(null); search(''); show(null);
    const controller = abort.current = new AbortController();
    progress({ file: '', message: '' });
    try {
      const result = await readLines<Dialogue>(projectId, { timeline: true, wordsOnly: !measurePauses }, controller.signal, progress);
      if (controller.signal.aborted) return;
      const row = result.lines.findIndex(l => l.end * 1000 >= nowMs);
      setFrom(Math.floor((row < 0 ? Math.max(0, result.lines.length - 1) : row) / page) * page);
      show(result);
      view(measurePauses ? 'pace' : result.suggestions?.length ? 'agent' : 'words');
      savePauses(new Set());
      keep(new Set());
      if (row >= 0) go(result.lines.slice(0, row).reduce((n, l) => n + l.words.length, 0));
    } catch (err) {
      if (!controller.signal.aborted) report(err instanceof Error ? err.message : 'Couldn’t read the timeline.');
    } finally {
      if (abort.current === controller) { abort.current = null; progress(null); }
    }
  };
  React.useLayoutEffect(() => {
    if (jump == null) return;
    list.current?.querySelector('[data-word="' + jump + '"]')?.scrollIntoView({ block: 'center' });
    go(null);
  }, [jump, from, data]);
  const choose = (a: number, b: number, scroll = false) => {
    if (working || stale || !words[a] || !words[b]) return;
    stop(); select([a, b]); report(''); confirm(false);
    seek(Math.round(words[b]!.word.start * 1000));
    if (scroll) {
      const row = rows.findIndex(r => a >= r.first && a <= r.last);
      setFrom(Math.max(0, row - 4)); go(a);
    }
  };
  const find = (hits: typeof found, index: number) => {
    const i = hits.length ? (index + hits.length) % hits.length : 0;
    pick(i);
    const result = hits[i];
    if (result) choose(result.first, result.last, true);
    else { select(null); confirm(false); }
  };
  const agent = React.useMemo(() => (data?.suggestions ?? []).map(row => ({
    ...row, range: passage(words, row.first, row.last, totalMs),
  })), [data, words, totalMs]);
  const local = React.useMemo(() => data && pacing ? tighten(data,totalMs,{pace,fillers}) : [], [data,pacing,totalMs,pace,fillers]);
  const suggestions = pacing ? local : agent;
  const pauseKey = (i:number) => local[i]!.kind + '-' + local[i]!.anchor;
  const ignored = (i:number) => pacing ? savedPauses.has(pauseKey(i)) : kept.has(i);
  const proposed = suggestions.map(({range}, i) => ({
    range, i, blocked: range ? risk(range) : 'These words can’t be located on the timeline.',
  }));
  const included = proposed.flatMap(({range, i, blocked}) => range && !blocked && !ignored(i) ? [range] : []);
  const seconds = included.reduce((sum, p) => sum + p.endMs - p.startMs, 0) / 1000;
  const affected = review ? cutaways(proposals ? included : selected ? [selected] : []) : [];
  const confirmCut = () => { stop(); exclude([]); confirm(true); };
  const extras = affected.map(c => <label className={styles.cutaway} key={c.id}>
    <input type="checkbox" disabled={working} checked={drop.includes(c.id)}
      onChange={e => exclude(e.target.checked ? [...drop,c.id] : drop.filter(id => id !== c.id))}/>
    <span>Remove the whole cutaway · {c.name}<small>Otherwise its last {label(c.tail / 1000)} will play over the next line.</small></span>
  </label>);
  const switchView = (next: typeof mode) => {
    if (next === 'pace' && data?.needsPauses) { void read(true); return; }
    stop(); report(''); confirm(false); view(next);
  };
  const tab = (next: typeof mode, name:string) => next === mode ? <strong>{name}</strong> :
    <button disabled={working} onClick={() => switchView(next)}>{name}</button>;
  const tabs = <div className={styles.modes}>
    {tab('words','Transcript')}
    {agent.length>0 && tab('agent','Suggested cuts · '+agent.length)}
    {tab('pace','Tighten')}
  </div>;
  const cut = async (ranges: Passage[]) => {
    if (!data || !ranges.length || saving.current || unready || ranges.some(p => risk(p))) return;
    stop(); saving.current = true; work(true);
    try { await remove(ranges, data.rev, drop); close(); }
    catch (e) { report(e instanceof Error ? e.message : 'Couldn’t save this cut. Check the timeline.'); confirm(false); }
    finally { saving.current = false; work(false); }
  };
  return <dialog ref={modal} role="dialog" aria-label="Edit transcript" data-dialogue-editor="" className={styles.panel}
    onCancel={e => { e.preventDefault(); if (review) confirm(false); else leave(); }}>
    <header><FileText size={17}/><h2>Transcript</h2>
      {data && !voices && !review && <button disabled={busy} onClick={() => { stop(); report(''); balance(true); }}>Balance voices</button>}
      {data && !voices && <small>{data.lines.length} lines</small>}
      <button disabled={working} onClick={leave} aria-label="Close transcript"><X size={17}/></button>
    </header>
    {error && <div role="alert" className={styles.alert}>{error}</div>}
    {voices ? <VoiceReview {...{ projectId, rev, busy, playing, nowMs, adjust, stop, listen, close }}
      lock={pending => { saving.current = pending; work(pending); }} back={() => balance(false)}/> :
      !data ? <div className={styles.start}>
      {reading ? <>
        <Loader2 className="motion-safe:animate-spin" size={22}/>
        <h3 role="status">Reading the timeline…</h3>
        <small>{filename(reading.file || '')} {reading.message}</small>
        <button onClick={() => abort.current?.abort()}>Stop</button>
      </> : <>
        <h3>Edit by selecting words</h3>
        <p>Find a line, shorten long pauses or review suggested cuts. Hear each change before you apply it.</p>
        <button className={styles.primary} onClick={() => void read()} disabled={busy}><FileText size={15}/>Read timeline</button>
        <small>Reuses saved word timings. Recordings without usable timings are transcribed on this device.</small>
        <h3>Even out the sound</h3>
        <p>Check the volume across recordings and choose which voices to adjust.</p>
        <button className={styles.primary} disabled={busy} onClick={() => { stop(); report(''); balance(true); }}>Balance voices</button>
      </>}
    </div> : stale && !working ? <div className={styles.start}>
      <h3>Your timeline changed</h3><p>Refresh the transcript to use the new timings.</p>
      <button className={styles.primary} disabled={busy} onClick={() => void read()}>Refresh transcript</button>
    </div> : proposals ? <>
      {tabs}
      {pacing && <div className={styles.pace}>
        <div>{(['natural','tight'] as const).map(v=><button key={v} disabled={working} aria-pressed={pace===v}
          onClick={()=>{switchView('pace');setPace(v);}}>{v==='natural'?'Natural':'Tight'}</button>)}</div>
        <label><input type="checkbox" disabled={working} checked={fillers} onChange={e=>{switchView('pace');setFillers(e.target.checked);}}/>Include isolated ums and uhs</label>
        <small>{pace==='natural'?'Shorten longer pauses and leave room to breathe.':'Include shorter pauses for a faster delivery.'} Only measured quiet between words in the same clip qualifies.</small>
      </div>}
      <div className={styles.list} data-suggestions="">
        {pacing && !suggestions.length
          ? <p role="status">No safe cuts found at this pace. Your edit is unchanged.</p>
          : <p>Uncheck anything you want to keep. Preview the joins before applying.</p>}
        {proposed.map(({range, i, blocked}) => {
          const checked = !blocked && !ignored(i);
          return <section key={i} className={styles.proposal}>
            <label>
              <input type="checkbox" disabled={working || !!blocked} checked={checked}
                onChange={() => {
                  stop(); confirm(false); report('');
                  if (pacing) {
                    const next = new Set(savedPauses);
                    if (checked) next.add(pauseKey(i)); else next.delete(pauseKey(i));
                    savePauses(next); return;
                  }
                  const next = new Set(kept);
                  if (checked) next.add(i); else next.delete(i);
                  keep(next);
                }}/>
              <span>{range && <small>{clock(range.startMs)} · {label((range.endMs - range.startMs) / 1000)}</small>}
                {pacing ? local[i]!.context : checked ? <del>{range?.text}</del> : range?.text}
              </span>
            </label>
            <p>{suggestions[i]!.reason}</p>
            {blocked && <p role="status">{blocked}</p>}
            {range && <div className={styles.actions}>
              <button disabled={working} onClick={() => playing ? stop() : listen(range, false)}>
                {playing ? <><Pause size={14}/>Pause</> : <><Play size={14}/>{pacing ? 'Hear original' : 'Hear line'}</>}
              </button>
              <button disabled={working || !!blocked} onClick={() => listen(range, true)}><Play size={14}/>Preview cut</button>
            </div>}
          </section>;
        })}
      </div>
      <footer>
        <div className={styles.summary}><strong>{included.length} of {suggestions.length} selected</strong>
          <small>{seconds > 0 ? label(seconds) + ' shorter' : 'No change'}</small>
        </div>
        {review && <><p>Remove the checked sections across all tracks? Unchecked lines stay in the edit. You can undo this in one step.</p>{extras}</>}
        {!review && included.length > 1 && <div className={styles.actions}>
          <button disabled={working} onClick={() => playing ? stop() : listenAll(included)}>
            {playing ? <><Pause size={14}/>Stop preview</> : <><Play size={14}/>Preview selected cuts</>}
          </button>
        </div>}
        <div className={styles.actions}>
          {review && <button onClick={() => confirm(false)} disabled={working}>Cancel</button>}
          <button className={review ? styles.danger : styles.primary} disabled={unready || !included.length}
            onClick={() => { if (review) void cut(included); else confirmCut(); }}>
            <Scissors size={14}/>{working ? 'Saving…' : review ? 'Apply selected cuts' : 'Cut selected sections'}
          </button>
        </div>
      </footer>
    </> : <>
      {tabs}
      <div className={styles.search}>
        <Search size={15}/>
        <input type="search" value={query} aria-label="Search the timeline" placeholder="Find words in this cut"
          onChange={e => { search(e.target.value); find(matches(words, e.target.value), 0); }}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); find(found, match + (e.shiftKey ? -1 : 1)); } }}/>
        {query && <small aria-live="polite">{found.length ? (match + 1) + '/' + found.length : 'No match'}</small>}
        {found.length > 1 && <>
          <button aria-label="Previous match" onClick={() => find(found, match - 1)}><ArrowUp size={14}/></button>
          <button aria-label="Next match" onClick={() => find(found, match + 1)}><ArrowDown size={14}/></button>
        </>}
      </div>
      <div ref={list} className={styles.list}>
        {data.outdatedSuggestions && <p role="status">Earlier cut suggestions were for a different edit. Ask for a new pass to review them here.</p>}
        {data.warnings.length > 0 && <details><summary>Recording notes · {data.warnings.length}</summary>
          {data.warnings.map((w,i) => <p key={i}>{w.file && filename(w.file) + ' · '}{w.message}</p>)}
        </details>}
        {!rows.length && <p>No speech found in the current cut. Check that the voice track is on and the recordings are available.</p>}
        {from > 0 && <button onClick={() => { setFrom(Math.max(0, from - page)); list.current?.scrollTo(0, 0); }}>Earlier lines</button>}
        {rows.slice(from, from + page).map(({ line, first, last }, i) =>
          <article key={line.id} data-line="" data-current={nowMs >= line.start * 1000 && nowMs < line.end * 1000 || undefined}>
            {(!i || rows[from + i - 1]?.line.file !== line.file) && <h3 title={line.file}>{filename(line.file)}</h3>}
            <div><button className={styles.at} title="Select this line" aria-label={'Select line at ' + clock(line.start * 1000)}
              onClick={e => choose(e.shiftKey && selection ? selection[0] : last, first)}>{clock(line.start * 1000)}</button>
            <p>{line.words.map((w, k) => {
              const n = first + k;
              return <React.Fragment key={w.id}>
                <button data-word={n} aria-pressed={n >= lo && n <= hi}
                  onPointerDown={e => {
                    if (e.button !== 0 || e.pointerType === 'touch') return;
                    const anchor = e.shiftKey && selection ? selection[0] : n;
                    dragging.current = anchor; choose(anchor, n);
                  }}
                  onPointerEnter={e => {
                    if (dragging.current != null && e.buttons === 1) {
                      select([dragging.current, n]); confirm(false);
                    }
                  }}
                  onClick={e => { if (e.detail === 0 || (e.nativeEvent as PointerEvent).pointerType === 'touch') choose(e.shiftKey && selection ? selection[0] : n, n); }}
                >{w.text}</button>{' '}
              </React.Fragment>;
            })}</p></div>
          </article>)}
        {from + page < rows.length && <button onClick={() => { setFrom(from + page); list.current?.scrollTo(0, 0); }}>Later lines</button>}
      </div>
      {selected ? <footer>
        <div className={styles.summary}><strong>{clock(selected.startMs)}–{clock(selected.endMs)}</strong>
          <small>{selected.count} {selected.count === 1 ? 'word' : 'words'} · {label((selected.endMs - selected.startMs) / 1000)}</small>
          <button aria-label="Clear selection" onClick={() => { stop(); select(null); confirm(false); }}><X size={14}/></button>
        </div>
        <p className={styles.quote}>{selected.text}</p>
        {problem && <p role="status">{problem}</p>}
        {review ? <>
          <p>Remove this time across all tracks? Later clips and captions will move earlier. You can undo this in one step.</p>{extras}
          <div className={styles.actions}>
            <button onClick={() => confirm(false)} disabled={working}>Cancel</button>
            <button className={styles.danger} disabled={unready || !!problem} onClick={() => void cut([selected])}>{working ? 'Saving…' : 'Remove and close gap'}</button>
          </div>
        </> : <>
          <div className={styles.actions}>
            <button onClick={() => playing ? stop() : listen(selected, false)} disabled={working}>
              {playing ? <><Pause size={14}/>Pause</> : <><Play size={14}/>Hear selection</>}
            </button>
            <button onClick={() => listen(selected, true)} disabled={working || (selected.startMs === 0 && selected.endMs >= totalMs)}>
              <Play size={14}/>Preview cut
            </button>
          </div>
          <div className={styles.actions}>
            {ask && <button onClick={() => { stop(); close(); ask(selected); }}>Add to chat</button>}
            <button className={styles.primary} disabled={unready || !!problem} onClick={confirmCut}><Scissors size={14}/>Cut selection</button>
          </div>
        </>}
      </footer> : <footer>Drag across words or click a time to select a line. Shift-click to extend.</footer>}
    </>}
  </dialog>;
}
