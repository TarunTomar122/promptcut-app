/** Built-in and saved references. Only open the platform player on request. */
import * as React from 'react';
import { Link2, Loader2, Play, X } from 'lucide-react';
import { SHORT_STYLES, shortPoster, type ShortStyle } from '@/lib/short-styles';
import { call } from '@/api';
import { usePlugins } from '@/lib/plugins';
import { CreativeLaunchDialog } from './HorizonCard';
import css from './ShortStyles.module.css';

const stillOnly = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function StyleCard({ style, onOpen }: { style: ShortStyle; onOpen: () => void }) {
  const [cover, setCover] = React.useState(0);
  const missing = cover >= style.examples.length;
  return (
    <button
      type="button" className={css.card} data-short-style={style.id}
      aria-label={`${style.name} style`}
      onClick={onOpen}
      onFocus={(e) => {
        if (!e.currentTarget.matches(':focus-visible')) return;
        e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: stillOnly() ? 'auto' : 'smooth' });
      }}
    >
      <span className={css.cover} data-missing={missing || undefined}>
        {missing ? <span className={css.fallback} aria-hidden>{style.line}</span> :
          <img src={shortPoster(style.examples[cover])} alt="" loading="lazy" draggable={false}
            referrerPolicy="no-referrer" onError={() => setCover(i => i + 1)} />}
        <span className={css.play}><Play size={13} fill="currentColor" /></span>
      </span>
      <span className={css.name}>{style.name}</span>
      <span className={css.line}>{style.line}</span>
    </button>
  );
}

const endpoint = 'plugins/autocut/creator-styles';

function CreatorLink({ onSaved }: { onSaved: (style: ShortStyle) => void }) {
  const [link, setLink] = React.useState('');
  const [over, setOver] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const request = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => request.current?.abort(), []);
  const study = async () => {
    if (!link.trim() || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setBusy(true);
    try {
      const card = await call<ShortStyle>(endpoint, { method: 'POST', json: { link }, signal: controller.signal });
      setLink('');
      onSaved(card);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not study this link.');
    } finally {
      request.current = null;
      setBusy(false);
    }
  };
  return (
    <form className={css.add} data-creator-add="" data-over={over || undefined}
      onDragOver={e => { e.preventDefault(); e.stopPropagation(); if (!busy) setOver(true); }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
      onDrop={e => {
        e.preventDefault(); e.stopPropagation(); setOver(false);
        if (busy) return;
        const url = e.dataTransfer.getData('text/uri-list').split(/\r?\n/).find(s => s && !s.startsWith('#')) || e.dataTransfer.getData('text/plain');
        setError(url ? '' : 'Drop a link here.');
        if (url) setLink(url.trim());
      }}
      onSubmit={e => { e.preventDefault(); void study(); }}>
      <Link2 size={21} />
      <h3>Add a creator</h3>
      <p>Drop a YouTube channel to study two Shorts, or paste a video or Instagram Reel link.</p>
      <input aria-label="Creator or video link" inputMode="url" placeholder="Paste a link" value={link} disabled={busy}
        onChange={e => { setLink(e.target.value); setError(''); }} />
      {busy ? <>
        <span role="status"><Loader2 size={14} /> Studying video and sound…</span>
        <button type="button" onClick={() => request.current?.abort()}>Cancel</button>
      </> : <button type="submit" disabled={!link.trim()}>Study and save</button>}
      {error && <span role="alert">{error}</span>}
    </form>
  );
}

export function ShortStyles({ initial, initialBrief }: { initial: File[]; initialBrief: string }) {
  const enabled = usePlugins().some(p => p.id === 'autocut' && p.on);
  const [open, setOpen] = React.useState<ShortStyle | null>(null);
  const [saved, setSaved] = React.useState<ShortStyle[]>([]);
  const [remove, setRemove] = React.useState<string | null>(null);
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    call<ShortStyle[]>(endpoint, { signal: controller.signal }).then(list => {
      if (!controller.signal.aborted) setSaved(list);
    }).catch(() => { if (!controller.signal.aborted) setError('Could not load saved creators.'); });
    return () => controller.abort();
  }, [enabled]);
  const forget = async (id: string) => {
    try {
      await call(endpoint + '/' + encodeURIComponent(id), { method: 'DELETE' });
      setSaved(list => list.filter(s => s.id !== id));
      setRemove(null);
      setError('');
    } catch { setError('Could not remove this creator.'); }
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const cards = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-short-style]')];
    const at = cards.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const cols = getComputedStyle(e.currentTarget).gridTemplateColumns.split(' ').length;
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, ArrowUp: at - cols, ArrowDown: at + cols, Home: 0, End: cards.length - 1 }[e.key];
    if (to == null || !cards[to]) return;
    e.preventDefault();
    cards[to].focus();
  };
  return (
    <section className={css.shorts} aria-label="Creator styles" data-short-styles="">
      <div className={css.head}><h2>Creator styles</h2></div>
      {error && <p role="alert">{error}</p>}
      <div className={css.row} data-short-row="" onKeyDown={onKeyDown}>
        {SHORT_STYLES.map(style => <StyleCard key={style.id} style={style} onOpen={() => setOpen(style)} />)}
        {enabled && saved.map(style => (
          <div className={css.saved} key={style.id}>
            <StyleCard style={style} onOpen={() => setOpen(style)} />
            {remove === style.id ? <div className={css.confirm}>
              <span>Remove this style?</span>
              <button type="button" onClick={() => setRemove(null)}>Keep</button>
              <button type="button" onClick={() => void forget(style.id)}>Remove</button>
            </div> : <button className={css.remove} type="button" aria-label={'Remove ' + style.name} onClick={() => setRemove(style.id)}><X size={15} /></button>}
          </div>
        ))}
        {enabled && <CreatorLink onSaved={style => {
          setSaved(list => [...list.filter(s => s.id !== style.id), style]);
          setError(''); setRemove(null); setOpen(style);
        }} />}
      </div>
      {open && <CreativeLaunchDialog key={open.id} initial={initial} initialBrief={initialBrief} short={open} close={() => setOpen(null)} />}
    </section>
  );
}
