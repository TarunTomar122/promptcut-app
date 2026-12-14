import * as React from 'react';
import { Loader2, Upload, X } from 'lucide-react';
import { fileKey, kindOf } from '@/lib/home-media';
import { api } from '@/api';
import { studioHost } from '@/lib/host';
import { handOffEdit, type EditRequest } from '@/lib/edit-request';
import { productPage, creativeLaunchRequest } from '@/lib/launch-brief';
import { shortStyleRequest, shortPoster, shortUrl, type ShortStyle } from '@/lib/short-styles';
import { bringIn, isVideo, UnconfirmedStart } from './ReelStart';
import css from './HorizonCard.module.css';

type Inputs = { initial: File[]; initialBrief: string };
export function CreativeLaunchDialog({
  close,
  initial,
  initialBrief,
  pitch,
  short,
}: Inputs & {
  close: () => void;
  pitch?: (files: File[], brief: string) => void;
  short?: ShortStyle;
}) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const input = React.useRef<HTMLInputElement>(null);
  const title = React.useId();
  const look = short;
  const [index, setIndex] = React.useState(0);
  const shot = look?.examples[index];
  const instagram = shot?.id.startsWith('ig-');
  const [over, setOver] = React.useState(false);
  // Only Launch video extracts a product URL. Creator notes stay intact.
  const link = look ? '' : initialBrief.match(/https?:\/\/[^\s]+/i)?.[0] ?? (productPage(initialBrief) ? initialBrief.trim() : '');
  const [address, setAddress] = React.useState(link);
  const [note, setNote] = React.useState(initialBrief.replace(link, '').trim());
  const [files, setFiles] = React.useState(initial);
  // Retain successful imports across retries without importing the example into a style project.
  const resume = React.useRef<{ projectId: string; landed: Map<File, string> } | null>(null);
  const [busy, setBusy] = React.useState('');
  const [error, setError] = React.useState('');
  const [pending, setPending] = React.useState<EditRequest | null>(null);
  const lock = React.useRef(false);
  const page = productPage(address);
  const invalid = !!address.trim() && !page;
  const valid = !invalid && (look ? files.length > 0 : page || note.trim() || files.length);
  React.useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function addFiles(incoming: File[]) {
    if (lock.current || !incoming.length) return;
    if (!look) { setFiles([...files, ...incoming]); return; }
    const map = new Map(files.map(file => [fileKey(file), file]));
    let skipped = 0;
    for (const file of incoming) {
      if (!kindOf(file)) { skipped++; continue; }
      if (!map.has(fileKey(file))) map.set(fileKey(file), file);
    }
    setError(skipped ? 'Skipped unsupported or empty files. Add videos, photos or audio.' :
      map.size === files.length ? 'Already attached.' : '');
    setFiles([...map.values()]);
  }

  async function start() {
    if (lock.current || !valid) return;
    lock.current = true;
    setError('');
    setBusy('Preparing your project…');
    let created = '';
    try {
      const project = resume.current ? { id: resume.current.projectId } : await api.newProject(
        look ? look.name + ' short'
          : page ? new URL(page).hostname + ' launch' : 'Launch video');
      created = project.id;
      const base = 'projects/' + encodeURIComponent(created);
      setBusy('Importing your files…');
      const paths: string[] = [];
      if (look) {
        const partial = resume.current ?? { projectId: created, landed: new Map<File, string>() };
        resume.current = partial;
        for (const [index, file] of files.entries()) {
          let path = partial.landed.get(file);
          if (!path) {
            setBusy('Importing ' + (index + 1) + ' of ' + files.length + '…');
            [path] = await bringIn(base, [file], 'assets');
            if (!path) throw new Error('Could not import ' + file.name);
            partial.landed.set(file, path);
          }
          paths.push(path);
        }
      } else if (files.length) paths.push(...await bringIn(base, files, 'assets'));
      const message = look
        ? shortStyleRequest(look, { note, files: paths })
        : creativeLaunchRequest(page, note, undefined, paths);
      if (message.length > 100000) throw new Error('Shorten the brief or attach fewer files.');
      const request = { projectId: created, message, firstSource: paths[files.findIndex(isVideo)] };
      setBusy('Opening your editing agent…');
      created = '';
      if (await handOffEdit(studioHost?.conversations?.startEdit, request)) close();
      else setPending(request);
    } catch (e) {
      if (created && !resume.current?.landed.size) {
        resume.current = null;
        await api.deleteProject(created).catch(() => {});
      }
      setError(e instanceof Error ? e.message : 'Could not start your edit.');
    } finally {
      lock.current = false;
      setBusy('');
    }
  }
  return (
    <dialog
      ref={dialog}
      className={css.dialog}
      data-creator={!!look && !pending || undefined}
      aria-label={look ? look.name + ' style' : 'Launch video'}
      data-short-dialog={look?.id}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      {pending ? (
        <UnconfirmedStart request={pending} titleId={title} onClose={close} />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          <header>
            {look ? <div><strong>{look.name}</strong><div>{look.line}</div></div> :
              <strong>Launch video</strong>}
            <button type="button" disabled={!!busy} aria-label="Close" onClick={close}>
              <X size={17} />
            </button>
          </header>
          {look && shot && (
            <div className={css.examples}>
              <div className={css.preview}>
                {busy ? <img src={shortPoster(shot)} alt={shot.title} /> :
                  <iframe key={shot.id} title={look.name + ' · ' + shot.title} data-short-preview=""
                    src={instagram ? shortUrl(shot) + 'embed/' : `https://www.youtube-nocookie.com/embed/${shot.id}?rel=0&playsinline=1`}
                    allow="encrypted-media; fullscreen; picture-in-picture" referrerPolicy="origin" />}
              </div>
              <div className={css.tabs} role="group" aria-label="Original videos">
                {look.examples.length > 1 && look.examples.map((example, i) =>
                  <button type="button" key={example.id} aria-pressed={index === i} disabled={!!busy}
                    onClick={() => setIndex(i)}>Short {i + 1}</button>)}
                <a href={shortUrl(shot)} target="_blank" rel="noopener noreferrer">{instagram ? 'Open on Instagram' : 'Open on YouTube'} ↗</a>
              </div>
            </div>
          )}
          <div className={css.fields}>
            {look && <div className={css.media} data-over={over || undefined}
              onDragOver={e => {
                if (!e.dataTransfer.types.includes('Files')) return;
                e.preventDefault(); e.stopPropagation();
                if (!busy) { e.dataTransfer.dropEffect = 'copy'; setOver(true); }
              }}
              onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
              onDrop={e => {
                e.preventDefault(); e.stopPropagation(); setOver(false);
                addFiles([...e.dataTransfer.files]);
              }}>
              <button type="button" className={css.drop} disabled={!!busy} data-short-add=""
                onClick={() => input.current?.click()}>
                <Upload size={20} />
                <span>{files.length ? 'Add more files' : 'Drop your clips here'}</span>
                {!files.length && <small>or <b>browse</b> for videos, photos or audio</small>}
              </button>
              {files.length > 0 && <div className={css.attached} aria-label="Attached files">
                {files.map((file, i) => <button key={fileKey(file)} type="button" disabled={!!busy}
                  aria-label={'Remove ' + file.name} title={'Remove ' + file.name}
                  onClick={() => { setFiles(files.filter((_, j) => i !== j)); setError(''); }}>
                  <span>{file.name}</span><X size={14} />
                </button>)}
              </div>}
            </div>}
            {!look && <label>
              App or website link
              <input
                inputMode="url"
                autoComplete="off"
                disabled={!!busy}
                placeholder="yourapp.com"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                aria-invalid={invalid}
              />
            </label>}
            <label>
              {look ? 'Additional notes (optional)' : 'Direction (optional)'}
              <textarea
                rows={look ? 3 : 2}
                maxLength={80000}
                disabled={!!busy}
                placeholder={look ? 'What should the edit focus on?' : 'Anything you want the agent to try?'}
                data-short-note={look ? '' : undefined}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            <input
              ref={input}
              type="file"
              hidden
              multiple
              accept="video/*,audio/*,image/*"
              data-short-files={look ? '' : undefined}
              onChange={(e) => {
                addFiles(Array.from(e.target.files ?? []));
                e.target.value = '';
              }}
            />
            {!look && files.map((file, i) => (
              <button
                key={i}
                type="button"
                disabled={!!busy}
                aria-label={'Remove ' + file.name}
                onClick={() => setFiles(files.filter((_, j) => i !== j))}
              >
                {file.name} <X size={14} />
              </button>
            ))}
          </div>
          <div className={css.bottom}>
            <small>
              {!look ? 'Your agent chooses the story, footage and music for your product. Check archive rights before publishing.'
                : look.examples.length === 1 ? 'Your agent uses the saved style to edit your footage.'
                  : 'Your agent uses both Shorts as references.'}
            </small>
            {(invalid || error) && <div role="alert">{invalid ? 'Enter a public app or website link.' : error}</div>}
            {error && resume.current?.landed.size ? (
              <small>Imported files are saved in the project. Use style again to retry the remaining files.</small>
            ) : null}
            <footer>
              {!look && <button type="button" disabled={!!busy} onClick={() => input.current?.click()}>
                Add files
              </button>}
              {pitch && (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => pitch(files, [address, note].filter(Boolean).join('\n'))}
                >
                  Use a recorded pitch
                </button>
              )}
              {busy && (
                <span role="status">
                  <Loader2 size={14} className={css.spin} /> {busy}
                </span>
              )}
              <button type="submit" disabled={!!busy || !valid} data-short-use={look ? '' : undefined}>
                {look ? 'Use style' : 'Make launch video'}
              </button>
            </footer>
          </div>
        </form>
      )}
    </dialog>
  );
}
