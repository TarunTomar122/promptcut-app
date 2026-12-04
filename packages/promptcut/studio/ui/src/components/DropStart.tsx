/**
 * Promptcut's start: drop raw footage (or choose it), and the editor opens on a new project with the footage in it
 * while it is cut, with the recipe last picked (in Modules), else My X edit. The cut runs on Studio, by the plugin that says it starts projects from footage (its
 * manifest's `footageStart`: its recipes and its start, routes of its own), whatever is shown. The rest of the projects
 * page stays below. With no such plugin on, a drop makes the project and opens it uncut.
 */
import { readKeptValue } from '../../../../src/brand-compat.mjs';
import * as React from 'react';
import { Upload } from 'lucide-react';
import { api, call } from '@/api';
import { studioHost } from '@/lib/host';
import { openProject } from '@/lib/navigate';
import { usePlugins } from '@/lib/plugins';
import { showModulesNext } from './library/LibraryDrawer';
import { LaunchStart } from './LaunchStart';
import styles from './DropStart.module.css';

type Recipe = { name: string; about?: string; modules?: unknown };
const RECIPE_KEY = 'promptcut.recipe';
const OWN_KEY = 'promptcut.recipes.v1';
const VIDEO = /\.(mp4|mov|m4v|mkv|webm|avi|mts|m2ts|hevc|3gp)$/i;

const read = (key: string) => { try { return readKeptValue(localStorage, key); } catch { return null; } };
const ownRecipes = (): Record<string, Recipe> => {
  try { const all = JSON.parse(read(OWN_KEY) ?? '{}'); return all && typeof all === 'object' ? all as Record<string, Recipe> : {}; } catch { return {}; }
};

/**
 * Footage in, a project out: made, the footage brought in, the cut started on Studio with `recipe` (a template's id;
 * else the recipe last picked), and the editor opened on it. One start at a time per caller.
 */
function useFootageStart() {
  /* the plugin on that starts projects from footage, and its routes */
  const starter = usePlugins().find((p) => p.on && p.footageStart);
  const route = (path: string, projectId = '') => (starter ? `plugins/${encodeURIComponent(starter.id)}/${path.replace(':id', encodeURIComponent(projectId))}` : null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [note, setNote] = React.useState<string | null>(null);
  /* one start at a time, whatever the person does meanwhile (a second drop, the picker again) */
  const lock = React.useRef(false);

  const start = async (files: File[], template?: string) => {
    if (lock.current) return;
    const videos = files.filter((f) => (f.type.startsWith('video/') || VIDEO.test(f.name)) && f.size > 0);
    if (!videos.length) { setError(files.some((f) => f.size === 0) ? 'That file is empty.' : 'Drop a video file.'); return; }
    lock.current = true;
    setError(null); setNote(null);
    const first = videos[0]!;
    const name = first.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 60) || 'New cut';
    let made: string | null = null;
    try {
      setBusy('Making the project…');
      const project = await api.newProject(name);
      made = project.id;
      const base = `projects/${encodeURIComponent(project.id)}`;
      setBusy(videos.length > 1 ? `Bringing in ${videos.length} clips…` : 'Bringing in your footage…');
      /* in the app the files' places are known: copied (or cloned) on this computer, not sent through the page */
      const paths = videos.map((f) => studioHost?.folders?.pathOf(f) ?? '');
      let landed: string[] = [];
      if (paths.every(Boolean)) {
        const answer = await call<{ landed?: unknown[] }>(`${base}/files/bring`, { method: 'POST', json: { paths, into: 'assets', mode: 'auto' } });
        landed = (answer.landed ?? []).map(String);
      } else {
        for (const [i, file] of videos.entries()) {
          setBusy(`Bringing in ${file.name} (${i + 1}/${videos.length})…`);
          // eslint-disable-next-line no-await-in-loop
          const answer = await call<{ path?: string; unreadable?: string }>(`${base}/files?path=${encodeURIComponent(`assets/${file.name}`)}`, { method: 'PUT', body: file });
          if (answer.unreadable) throw new Error(`${file.name} is not a video Promptcut can read.`);
          if (answer.path) landed.push(answer.path);
        }
      }
      if (!landed.length) throw new Error('The footage could not be brought in.');
      const recipe = template ?? read(RECIPE_KEY) ?? 'x-edit';
      const startAt = starter?.footageStart ? route(starter.footageStart.start, project.id) : null;
      if (startAt) {
        setBusy('Starting the cut…');
        const own = template ? undefined : ownRecipes()[recipe];
        await call(startAt, { method: 'POST', json: { source: landed[0], ...(own?.modules ? { modules: own.modules } : { recipe }) } });
      }
      if (landed.length > 1) setNote(`The first clip is being cut; the other ${landed.length - 1} are in the project's Media.`);
      made = null;
      showModulesNext();
      openProject(project.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      /* a project that never got its footage is taken away again, not left empty in the list */
      if (made) await api.deleteProject(made).catch(() => {});
    } finally {
      setBusy(null);
      lock.current = false;
    }
  };
  return { starter, route, start, busy, error, note };
}

export function DropStart() {
  const { start, busy, error, note } = useFootageStart();
  const [over, setOver] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);
  return (
    <div
      className={styles.hero} aria-label="New video" data-drop-start="" role="group"
      data-over={over || undefined} data-busy={busy ? '' : undefined}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(e) => { e.preventDefault(); setOver(false); void start([...e.dataTransfer.files]); }}
    >
      {/* a little edit, drawn: the picture, the cut's clips, the B-roll spots in yellow */}
      <span className={styles.heroArt} aria-hidden>
        <span className={styles.heroTrack}>
          <i style={{ width: '22%' }} /><i style={{ width: '14%' }} /><i style={{ width: '30%' }} /><i style={{ width: '18%' }} />
        </span>
        <span className={`${styles.heroTrack} ${styles.heroSpots}`}><i style={{ marginLeft: '24%', width: '12%' }} /><i style={{ marginLeft: '20%', width: '16%' }} /></span>
        <span className={styles.heroWave} />
        <span className={styles.heroHead} />
      </span>
      <span className={styles.heroBody}>
        <span className={styles.heroKicker}>{busy ? 'Starting' : 'New video'}</span>
        <strong className={styles.heroTitle}>{busy ?? 'Drop your raw footage'}</strong>
        <span className={styles.heroNote}>{busy ? 'One moment' : 'Ums, silences and retakes cut. Voice cleaned, graded and captioned, on this Mac.'}</span>
        {!busy ? (
          <span className={styles.heroActions}>
            <button type="button" className={styles.choose} onClick={() => input.current?.click()}><Upload size={14} aria-hidden /> Choose files</button>
            <span className={styles.heroHint}>or drag a video here</span>
          </span>
        ) : null}
        {error ? <span className={styles.error} role="alert">{error}</span> : note ? <span className={styles.note}>{note}</span> : null}
      </span>
      <input ref={input} type="file" accept="video/*" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) void start(f); }} />
    </div>
  );
}

type Template = Recipe & { template?: boolean; poster?: string };

/**
 * The home page's Templates: the starting plugin's recipes marked as templates, a card each. A click picks the footage
 * (a video dropped on a card works too) and starts a project with that template. The Launch film (LaunchStart) is a card
 * of its own after them: not a recipe of modules, it asks for more than footage in a dialog and runs a route of its own.
 */
export function TemplateCards() {
  const { starter, route, start, busy, error } = useFootageStart();
  const at = starter?.footageStart ? route(starter.footageStart.recipes) : null;
  const [templates, setTemplates] = React.useState<[string, Template][] | null>(null);
  const [picked, setPicked] = React.useState<string | null>(null);
  const [over, setOver] = React.useState<string | null>(null);
  const input = React.useRef<HTMLInputElement>(null);
  /* the Launch film's card shows with Auto Cut on */
  const launch = usePlugins().some((p) => p.on && p.id === 'autocut');
  React.useEffect(() => {
    if (!at) { setTemplates([]); return undefined; }
    let live = true;
    void call<{ recipes?: Record<string, Template> }>(at).then((got) => {
      if (live) setTemplates(Object.entries(got.recipes ?? {}).filter(([, r]) => r?.template === true));
    }).catch(() => { if (live) setTemplates([]); });
    return () => { live = false; };
  }, [at]);
  if (templates === null) return null;
  if (!templates.length) return launch ? <><LaunchStart /><TemplatesSoon /></> : <div className={styles.templateEmpty}>No templates yet</div>;
  return (
    <>
      {templates.map(([id, r]) => (
        <button
          key={id} type="button" className={styles.template} data-template={id} disabled={Boolean(busy)}
          data-over={over === id || undefined}
          onClick={() => { setPicked(id); input.current?.click(); }}
          onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(id); } }}
          onDragLeave={() => setOver(null)}
          onDrop={(e) => { e.preventDefault(); setOver(null); void start([...e.dataTransfer.files], id); }}
        >
          <span className={styles.templateArt} aria-hidden>
            {r.poster && starter ? <img src={`/api/plugins/${encodeURIComponent(starter.id)}/templates/${encodeURIComponent(r.poster)}`} alt="" draggable={false} /> : <>
              <span className={styles.templateBand} style={{ left: '12%', width: '18%' }} />
              <span className={styles.templateBand} style={{ left: '46%', width: '12%' }} />
              <span className={styles.templateBand} style={{ left: '72%', width: '20%' }} />
              <span className={styles.templateSticker}>{r.name}</span>
            </>}
            {r.poster && starter ? <span className={styles.templateUse}>Use template · choose footage</span> : null}
          </span>
          <span className={styles.templateName}>{busy && picked === id ? busy : r.name}</span>
          {r.about ? <span className={styles.templateAbout}>{error && picked === id ? error : r.about}</span> : null}
        </button>
      ))}
      <LaunchStart />
      <TemplatesSoon />
      <input ref={input} type="file" accept="video/*" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length && picked) void start(f, picked); }} />
    </>
  );
}

/* more to come: a quiet card in the row, so a few templates don't look like all there is */
function TemplatesSoon() {
  return (
    <div className={styles.templateSoon} aria-label="More templates coming soon">
      <span className={styles.templateSoonArt}><span>More templates<br />coming soon</span></span>
    </div>
  );
}
