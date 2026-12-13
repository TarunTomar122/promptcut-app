import * as React from 'react';
import { Blend, RotateCcw, ChevronLeft, Copy, ImagePlus, Loader2, Plus, Scan, Sparkles, Trash2, X } from 'lucide-react';
import { pluginApi } from 'promptcut/studio';
import { Artwork, thumbnail, type Direction } from './Artwork';
import { MixStyles, mixDraft, type Pair } from './MixStyles';
import css from './directions.css?inline';

type Library = { examples: Direction[]; styles: Direction[]; current: Direction | null; currentProblem?: boolean; skipped?: number };
type Frame = { src: string | null };
const blank = (): Direction => ({ name: '', notes: '', id: 'draft', palette: [], images: [], version: 1 });

export function DirectionBrowser({ projectId, frame, onClose, onPick, onLoaded, onOnce, override }: {
  override?: Direction | null;
  onOnce?(style: Direction | null): void;
  onLoaded(style: Direction | null, problem?: boolean): void;
  projectId: string; frame: Frame | null; onClose(): void; onPick(style: Direction | null): void;
}) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const api = React.useMemo(() => pluginApi('autocut', { project: projectId }), [projectId]);
  const path = 'projects/' + encodeURIComponent(projectId) + '/directions';
  const [library, setLibrary] = React.useState<Library>();
  const [selected, setSelected] = React.useState<Direction | null>(null);
  const [mix, setMix] = React.useState<Pair | null>(null);
  const [draft, setDraft] = React.useState<Direction | null>(null);
  const [play, replay] = React.useReducer(n => n + 1, 0);
  const [link, setLink] = React.useState('');
  const [index, setIndex] = React.useState(0);
  const [problem, setProblem] = React.useState('');
  const [busy, setBusy] = React.useState('Loading styles…');
  const [removing, setRemoving] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  const [reload, retry] = React.useReducer(n => n + 1, 0);
  const upload = React.useRef<HTMLInputElement>(null);
  const controller = React.useRef<AbortController | null>(null);
  const perform = async (message: string, job: (signal: AbortSignal) => Promise<void>) => {
    if (controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(message); setProblem(''); setNotice('');
    try { await job(request.signal); }
    catch (error) { if (!request.signal.aborted) setProblem(error instanceof Error ? error.message : 'Try again.'); }
    finally { if (controller.current === request) { setBusy(''); controller.current = null; } }
  };
  React.useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => { el.close(); controller.current?.abort(); controller.current = null; };
  }, []);
  React.useEffect(() => {
    void perform('Loading styles…', async signal => {
      const data = await api.get<Library>(path);
      if (signal.aborted) return;
      setLibrary(data);
      onLoaded(data.current, data.currentProblem);
      const initial = override === undefined ? data.current : override;
      const style = data.styles.find(s => s.id === initial?.id) ?? initial;
      setSelected(style);
      if (!frame && style?.thumbnail && !style.images) {
        const full = await api.post<Direction>(path, { action: 'read', id: style.id }, signal);
        if (!signal.aborted) setSelected(full);
      }
      if (frame) {
        setDraft(blank());
        if (!frame.src) throw new Error('No frame available here. Add a screenshot instead.');
        const sample = await thumbnail(frame.src).catch(() => { throw new Error('Couldn’t read this frame. Add a screenshot instead.'); });
        if (!signal.aborted) setDraft({ ...blank(), images: [sample.url], palette: sample.palette });
      }
    });
  }, [api, path, frame, reload]);

  const choose = (style: Direction | null) => {
    setSelected(style); setIndex(0); setProblem(''); setRemoving(false); setNotice('');
    if (style?.thumbnail && !style.images) void perform('Loading references…', async signal => {
      const full = await api.post<Direction>(path, { action: 'read', id: style.id }, signal);
      if (!signal.aborted) setSelected(full);
    });
  };
  const create = (from?: Direction) => {
    setDraft(from ? { ...from, id: 'draft', name: (from.name + ' copy').slice(0, 54) } : blank());
    setProblem(''); setNotice(''); setLink(''); setRemoving(false); setIndex(0);
  };
  const choices = [...(library?.examples ?? []), ...(library?.styles ?? [])];
  if (selected && !choices.some(s => s.id === selected.id)) choices.push(selected);
  const mixing = mix !== null && !draft;
  const startMix = () => {
    const first = selected ?? choices[0];
    const second = choices.find(s => s.id !== first?.id);
    if (!first || !second) return;
    setMix([{ style: first, role: '' }, { style: second, role: '' }]);
    setNotice(''); setProblem(''); setRemoving(false); setIndex(0);
  };
  const tooLong = (draft?.notes.trim().length ?? 0) > 900;
  const valid = !!draft?.name.trim() && !!draft.notes.trim() && !tooLong && !busy;
  const save = (activate: boolean) => perform('Saving style…', async signal => {
    if (!draft || !library) return;
    const style = await api.post<Direction>(path, { action: 'save', style: draft }, signal);
    setLibrary({ ...library, styles: [style, ...library.styles] });
    setSelected(style); setDraft(null); setMix(null); setIndex(0);
    setNotice('Saved to My styles. Your project style is unchanged.');
    if (activate) {
      const result = await api.post<{current: Direction}>(path, { action: 'select', id: style.id }, signal);
      onPick(result.current); onClose();
    }
  });
  const pick = () => perform('Updating preference…', async signal => {
    const {current} = await api.post<{current: Direction | null}>(path, { action: 'select', id: selected?.id ?? null }, signal);
    onPick(current); onClose();
  });
  const remove = () => perform('Removing style…', async signal => {
    if (!library || !selected) return;
    await api.post(path, { action: 'delete', id: selected.id }, signal);
    setLibrary({ ...library, styles: library.styles.filter(s => s.id !== selected.id) });
    choose(null);
    setNotice('Removed from My styles. Projects using it keep their saved direction.');
  });
  const attach = async (sources: string[]) => {
    if (!draft) return;
    if ((draft.images?.length ?? 0) + sources.length > 4) throw new Error('Use up to four frames. Remove one to make space.');
    const items = await Promise.all(sources.map(thumbnail));
    const images = [...(draft.images ?? []), ...items.map(item => item.url)];
    setIndex(draft.images?.length ?? 0);
    setDraft(old => old && { ...old, images, palette: old.palette.length ? old.palette : items[0].palette });
  };
  const sampleLink = () => perform('Sampling four frames…', async signal => {
    const result = await api.post<{ images: string[] }>(path + '/study', { link: link.trim() }, signal);
    await attach(result.images);
    setLink('');
  });
  const analyse = () => perform('Studying these frames…', async signal => {
    if (!draft) return;
    const result = await api.post<{notes: string}>(path + '/study', { images: draft.images }, signal);
    const notes = [draft.notes.trim(), result.notes].filter(Boolean).join(' ');
    if (notes.length > 900) throw new Error('Shorten your notes to make room for suggestions.');
    setDraft(old => old && { ...old, notes });
    setNotice('Review the suggested notes before saving.');
  });
  const art = draft ?? selected;
  const images = art?.images ?? [];
  const active = library?.current;
  const different = library?.currentProblem || selected?.id !== active?.id;
  const status = library?.currentProblem
    ? 'Couldn’t read the project style. Choose a replacement or reset to Auto.'
    : 'Project default · ' + (active?.name ?? 'Auto') + '　 Existing clips stay as they are.';
  const isSaved = !!selected && library?.styles.some(s => s.id === selected.id);
  const ink = <div className="bd-inks">{art?.palette.map((c, i) => draft ?
    <input key={i} aria-label={'Colour ' + (i + 1)} type="color" value={c} onChange={e => {
      const palette = draft.palette.slice(); palette[i] = e.target.value; setDraft({...draft, palette});
    }}/> : <i key={i} style={{ background: c }} title={c}/>)}</div>;
  const artPreview = <Artwork key={(art?.id ?? 'auto') + play} motion={!draft} style={art} poster={images[index]}/>;
  const thumbnails = images.length > 0 && <div className="bd-tools">
    {images.map((src, i) => <button key={i} className="bd-frame" aria-label={'Reference ' + (i + 1)} aria-pressed={i === index} onClick={() => setIndex(i)}><img alt="" src={src}/></button>)}
    {draft && <button className="bd-btn bd-action" disabled={!!busy} onClick={() => {
      setDraft({ ...draft, images: images.filter((_, i) => i !== index) }); setIndex(0);
    }}><Trash2 size={14}/>Remove frame {index + 1}</button>}
  </div>;
  const item = (style: Direction | null) => <button key={style?.id ?? 'auto'} className="bd-item" disabled={!!busy}
    aria-pressed={style?.id === selected?.id} onClick={() => choose(style)}>
    {style ? <div className="bd-thumb"><Artwork style={style}/></div> : <div className="bd-auto"><Sparkles size={17}/></div>}
    <span className="bd-name"><strong>{style?.name ?? 'Auto'}</strong>
      <em>{!style ? 'Free direction' : style.id === 'byte' ? 'Dark · Fireship-inspired' :
        style.id === 'vector' ? 'Light · AI & science' : style.id === 'diary' ? 'Light · Daily vlog' :
        style.id === 'folio' ? 'Light · Print' : style.id === 'atlas' ? 'Light · Vox-inspired' : 'Saved locally'}</em>
    </span>

  </button>;
  return <dialog role="dialog" className="bd-dialog" aria-labelledby="bd-heading" ref={dialog} onCancel={e => { e.preventDefault(); onClose(); }}
    onKeyDown={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
    <style>{css}</style>
    <header>
      {(draft || mixing) && <button className="bd-btn bd-icon" disabled={!!busy} aria-label={mix && draft ? 'Back to mix' : 'Back to styles'} onClick={() => {
        if (mixing) setMix(null);
        setDraft(null); setIndex(0); setProblem(''); setNotice('');
      }}><ChevronLeft size={17}/></button>}
      <h2 id="bd-heading" style={{marginRight:'auto'}}>{mixing ? 'Mix styles' : mix ? 'Review your mix' : draft ? 'Create a style' : 'B-roll styles'}</h2>
      {!draft && !mix && library && <button className="bd-btn" disabled={!!busy} onClick={startMix}><Blend size={15}/>Mix styles</button>}
      {!draft && !mix && library && <button className="bd-btn" disabled={!!busy} onClick={() => create()}><Plus size={15}/>Create style</button>}
      <button className="bd-btn bd-icon" aria-label="Close" onClick={onClose}><X size={18}/></button>
    </header>
    {!library ? <div style={{flex:1}}/> : mixing ? <MixStyles styles={choices} pair={mix} change={setMix}/> : draft ? <div className="bd-create">
      {mix ? <section className="bd-mix-preview">
        {mix.map(({style, role}) => <div key={style.id}><Artwork style={style}/><p>{role || style.name}</p></div>)}
      </section> : <section className="bd-form">
        {artPreview}{thumbnails}
        <input type="file" ref={upload} hidden multiple accept="image/png,image/jpeg,image/webp,image/avif" onChange={e => {
          const files = [...(e.target.files ?? [])]; e.target.value = '';
          if (!files.length) return;
          void perform('Reading images…', async () => {
            if (files.some(file => !/^image\/(png|jpeg|webp|avif)$/.test(file.type) || file.size > 25000000)) throw new Error('Use PNG, JPEG, WebP or AVIF images under 25 MB.');
            const urls = files.map(file => URL.createObjectURL(file));
            try { await attach(urls); } finally { urls.forEach(url => URL.revokeObjectURL(url)); }
          });
        }}/>
        <div className="bd-tools">
          <button className="bd-btn" disabled={!!busy || images.length >= 4} onClick={() => upload.current?.click()}><ImagePlus size={15}/>Add images</button>
          {!!images.length && <button className="bd-btn" disabled={!!busy} title="Append a suggestion to your notes" onClick={analyse}><Sparkles size={14}/>Suggest notes</button>}
        </div>
        {!images.length && <div className="bd-url"><input aria-label="YouTube link" type="url" value={link} onChange={e => setLink(e.target.value)} placeholder="Paste a public YouTube link"/>
          <button className="bd-btn" onClick={sampleLink} disabled={!link.trim() || !!busy}><Scan size={14}/>Get frames</button></div>}
        <p className="bd-soft">{images.length ? 'Suggest notes shares these frames with your connected agent. Only the notes and colours guide future edits.' : 'Optional references stay separate from your timeline. You can also right-click a clip to save its look.'}</p>
      </section>}
      <section className="bd-form">
        <label>Name<input autoFocus maxLength={54} value={draft.name} placeholder="My documentary style" onChange={e => setDraft({...draft, name: e.target.value})}/></label>
        <label>Visual direction<textarea rows={mix ? 12 : 9} disabled={!!busy} maxLength={tooLong ? undefined : 900} value={draft.notes} placeholder="Describe colours, type, movement or imagery. What should the editor avoid?" onChange={e => setDraft({...draft, notes: e.target.value})}/></label>
        {tooLong && <p role="alert" className="bd-error">Shorten the direction by {draft.notes.trim().length - 900} characters to save it.</p>}
        {!mix && <div className="bd-tools">{ink}
          {draft.palette.length < 5 && <button className="bd-btn" onClick={() => setDraft({...draft, palette:[...draft.palette, '#4581bf']})}><Plus size={14}/>Colour</button>}
          {draft.palette.length > 0 && <button className="bd-btn bd-icon" onClick={() => setDraft({...draft,palette:[]})}>Clear colours</button>}
        </div>}
        <p className="bd-soft">{mix ? 'Edit the combined notes above. The agent chooses how to bring both looks into the story.' : 'Describe the pacing and what the viewer should notice. The editor can still choose the shots.'}</p>
      </section>
    </div> : <div className="bd-split">
      <aside className="bd-list" aria-label="Styles">
        {item(null)}
        <h3>Collection</h3>{library.examples.map(item)}
        {!!(library.styles.length || library.skipped) && <><h3>My styles</h3>{library.styles.map(item)}</>}
        {!!library.skipped && <p className="bd-soft" role="status">Couldn’t open {library.skipped} saved {library.skipped === 1 ? 'style' : 'styles'}. The original files are unchanged.</p>}
        {active && ![...library.examples,...library.styles].some(s=>s.id===active.id) && <><h3>This project</h3>{item(active)}</>}
      </aside>
      <section className="bd-detail" key={selected?.id ?? 'auto'}>
        {selected ? artPreview : <div className="bd-free">
          <div className="bd-gallery">{library.examples.slice(-3).map(example =>
            <button key={example.id} aria-label={'Preview ' + example.name} onClick={() => choose(example)}><Artwork style={example}/></button>
          )}</div>
          <strong>Follow the story</strong>
          <p>Let the agent choose the look for each moment, or select a style to guide new B-roll.</p>
        </div>}{thumbnails}
        <div className="bd-heading"><h3>{selected?.name ?? 'Auto'}</h3>{ink}
          {library.examples.some(s => s.id === selected?.id) && <button className="bd-btn bd-replay" onClick={replay}><RotateCcw size={14}/>Replay</button>}
          {selected && <button disabled={!!busy} className="bd-btn bd-action" aria-label="Customize a copy" title="Customize a copy" onClick={() => create(selected)}><Copy size={14}/>Make a copy</button>}
          {isSaved && <button disabled={!!busy} className="bd-btn bd-icon" aria-label="Delete style" onClick={() => setRemoving(true)}><Trash2 size={15}/></button>}
        </div>
        <p className="bd-notes">{selected?.notes ?? 'Your instructions in chat come first. You can change the project style at any time without changing existing shots.'}</p>
      </section>
    </div>}
    <footer>
      {busy && <Loader2 size={15} className="animate-spin"/>}
      <p role={problem ? 'alert' : 'status'} className={problem ? 'bd-error' : ''}>{busy || problem || notice || (removing ? 'Remove from My styles? Existing projects keep their direction.' : mixing ? 'Optionally give each look a role. You can edit the combined notes before saving.' : draft ? 'Save the look for future projects. The animation stays in this film.' : status)}</p>
      {!library ? !busy && <button className="bd-btn" onClick={retry}>Retry</button> : mixing ?
        <button className="bd-btn bd-primary" onClick={() => setDraft(mixDraft(mix))}>Review mix</button> : draft ?
        <><button className="bd-btn" disabled={!valid} onClick={() => save(false)}>Save to My styles</button>
        <button className="bd-btn bd-primary" disabled={!valid} onClick={() => save(true)}>Save and use for project</button></> :
        removing ? <><button className="bd-btn" onClick={() => setRemoving(false)}>Cancel</button><button className="bd-btn" disabled={!!busy} onClick={remove}>Remove</button></> :
        <>{onOnce && selected?.id !== active?.id && <button className="bd-btn" disabled={!!busy} onClick={() => {onOnce(selected); onClose();}}>This message only</button>}
        <button className="bd-btn bd-primary" disabled={!!busy} onClick={different ? pick : () => {
          if (override !== undefined) onPick(active ?? null);
          onClose();
        }}>{library.currentProblem && !selected ? 'Reset to Auto' : different ? 'Set for project' : override !== undefined ? 'Use project default' : 'Done'}</button></>}
    </footer>
  </dialog>;
}
