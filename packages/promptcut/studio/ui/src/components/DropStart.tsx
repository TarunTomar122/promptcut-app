/**
 * Promptcut's start: drop raw footage (or choose it), and the editor opens on a new project with the footage in it
 * while it is cut, with the recipe last picked (in Modules), else My X edit. The cut runs on Studio, by the plugin that says it starts projects from footage (its
 * manifest's `footageStart`: its recipes and its start, routes of its own), whatever is shown. The rest of the projects
 * page stays below. With no such plugin on, a drop makes the project and opens it uncut.
 */
import { readKeptValue } from '../../../../src/brand-compat.mjs';
import * as React from 'react';
import { AudioLines, Captions, Loader2, Scissors, Upload } from 'lucide-react';
import { api, call } from '@/api';
import { openProject } from '@/lib/navigate';
import { usePlugins } from '@/lib/plugins';
import { showModulesNext } from './library/LibraryDrawer';
import { LaunchStart } from './LaunchStart';
import { bringIn, ReelStart } from './ReelStart';
import styles from './DropStart.module.css';
import { LITE_EDIT, liteOverrides } from '../lib/lite-edit';
export { LITE_EDIT };

type Recipe = { name: string; about?: string; modules?: unknown };
/* the recipe last picked (plugins/autocut ui.js PICKED: v2 since the default became Clean natural, mirrored) */
const RECIPE_KEY = 'promptcut.recipe.v2';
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
/* a camera's own file name (PXL_20261206_124035391, IMG_1234, DJI_0042, GX010123, C0001…) says nothing to the person */
const CAMERA_NAME = /^(pxl|img|vid|mvi|dsc[fn]?|dji|gx|gh|gopr|mov|c|clip|video|screen recording|rpreplay)[\s_-]*\d{3,}/i;

/** A new project's name from the footage: its file's name, or for a camera's file name the day it was filmed. */
export function projectNameOf(file: { name: string; lastModified?: number }): string {
  const base = file.name.replace(/\.[^.]+$/, '').replace(/\.(ts|mts|m2ts)$/i, '').replace(/[_-]+/g, ' ').trim();
  if (base && !CAMERA_NAME.test(base)) return base.slice(0, 60);
  const ymd = /(20\d{2})(\d{2})(\d{2})/.exec(base);
  /* a real day only (20261340 is a counter, not a date): else the file's own date */
  const named = ymd ? new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])) : null;
  const real = named && named.getMonth() === Number(ymd![2]) - 1 && named.getDate() === Number(ymd![3]) ? named : null;
  const day = real ?? (file.lastModified ? new Date(file.lastModified) : null);
  if (!day || Number.isNaN(day.getTime())) return base.slice(0, 60) || 'New cut';
  return `Video, ${day.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
}

/** Import every selected clip in order. If a clip is missing, never silently cut the next one. */
export async function importFootage(projectId: string, videos: File[], setBusy: (status: string) => void) {
  const base = `projects/${encodeURIComponent(projectId)}`;
  setBusy(videos.length > 1 ? `Bringing in ${videos.length} clips…` : 'Bringing in your footage…');
  return bringIn(base, videos, 'assets', (file, i) =>
    setBusy(`Bringing in ${file.name} (${i + 1}/${videos.length})…`));
}

export function useFootageStart() {
  /* the plugin on that starts projects from footage, and its routes */
  const starter = usePlugins().find((p) => p.on && p.footageStart);
  const route = (path: string, projectId = '') => (starter ? `plugins/${encodeURIComponent(starter.id)}/${path.replace(':id', encodeURIComponent(projectId))}` : null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [savedProject, setSavedProject] = React.useState<string | null>(null);
  const [note, setNote] = React.useState<string | null>(null);
  /* one start at a time, whatever the person does meanwhile (a second drop, the picker again) */
  const lock = React.useRef(false);

  /* `open`: the footage on the timeline as it is, nothing cut or run (the start's "Just open it") */
  const start = async (files: File[], template?: string, how?: { open?: boolean }) => {
    if (lock.current) return;
    setSavedProject(null);
    const videos = files.filter((f) => (f.type.startsWith('video/') || VIDEO.test(f.name)) && f.size > 0);
    const carried = files.find((f) => LITE_EDIT.test(f.name));
    if (!videos.length) {
      setError(carried ? 'Drop the video together with its .promptcut file.' : files.some((f) => f.size === 0) ? 'That file is empty.' : 'Drop a video file.');
      return;
    }
    /* held from here: a second drop while the Lite file is read must not start a second project */
    lock.current = true;
    const open = how?.open === true;
    const overrides = carried && !template && !open ? await liteOverrides(carried) : null;
    setError(null); setNote(null);
    const first = videos[0]!;
    const name = projectNameOf(first);
    let made: string | null = null;
    let imported = false;
    try {
      setBusy('Making the project…');
      const project = await api.newProject(name);
      made = project.id;
      const landed = await importFootage(project.id, videos, setBusy);
      // The project now has footage. A failed response from the cut may still mean it started.
      imported = true;
      const recipe = template ?? read(RECIPE_KEY) ?? 'x-edit';
      const startAt = starter?.footageStart ? route(starter.footageStart.start, project.id) : null;
      if (startAt && open) {
        setBusy('Opening…');
        await call(startAt, { method: 'POST', json: { source: landed[0], place: true } });
      } else if (startAt) {
        setBusy('Starting the cut…');
        const own = template ? undefined : ownRecipes()[recipe];
        await call(startAt, { method: 'POST', json: { source: landed[0], ...(own?.modules ? { modules: own.modules } : { recipe }), ...(overrides ? { overrides } : {}) } });
      }
      if (landed.length > 1) setNote(`The first clip is ${open ? 'on the timeline' : 'being cut'}; the other ${landed.length - 1} are in the project's Media.`);
      /* cut, or one clip opened: its Auto panel (each step a click). Several opened: Media, where the others are */
      if (startAt && !(open && landed.length > 1)) showModulesNext(project.id);
      openProject(project.id);
      return true;
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      if (imported) setSavedProject(made);
      setError(imported ? `${reason} Your footage is saved. Open the project to continue.` : reason);
      /* a project that never got its footage is taken away again, not left empty in the list */
      if (made && !imported) await api.deleteProject(made).catch(() => {});
    } finally {
      setBusy(null);
      lock.current = false;
    }
  };
  return { starter, route, start, busy, error, note, openSaved: savedProject ? () => { openProject(savedProject); } : null,
    clearError: () => { setError(null); setSavedProject(null); } };
}

/**
 * The home page's one start, the full width: an abstract picture on the left (FlowArt), the words and the action on the
 * right. Plain, as an editor's start screen is. The
 * whole card takes a drop.
 */
export function DropStart() {
  const { starter, start, busy, error, note } = useFootageStart();
  const [over, setOver] = React.useState(false);
  /* one of its two pictures, a different one now and then */
  const [art] = React.useState(pictureOfTwo);
  const input = React.useRef<HTMLInputElement>(null);
  return (
    <div
      className={styles.startCard} aria-label="New video" data-drop-start="" role="group"
      data-over={over || undefined} data-busy={busy ? '' : undefined}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(e) => { e.preventDefault(); setOver(false); void start([...e.dataTransfer.files]); }}
    >
      {/* the start's picture (the starting plugin's start-art.jpg); the abstract one without it */}
      <span className={styles.startArt} aria-hidden>
        {starter ? <img className={styles.startImg} src={`/api/plugins/${encodeURIComponent(starter.id)}/templates/start-art-${art}.jpg`} alt="" draggable={false} /> : <FlowArt />}
      </span>
      <span className={styles.startBody}>
        <strong className={styles.startTitle}>{busy ?? 'Drop your raw footage'}</strong>
        <span className={styles.startNote}>{busy ? 'One moment' : 'Cut, cleaned, graded and captioned, right on this Mac.'}</span>
        <span className={styles.floats} aria-hidden>
          <span className={styles.float}><Scissors size={13} /> Ums and retakes cut</span>
          <span className={styles.float}><AudioLines size={13} /> Voice cleaned</span>
          <span className={styles.float}><Captions size={13} /> Captions</span>
        </span>
        {!busy ? (
          <span className={styles.startActions}>
            <button type="button" className={styles.startPrimary} onClick={() => input.current?.click()}><Upload size={15} aria-hidden /> Choose files</button>
            <span className={styles.startHint}>or drag a video anywhere here</span>
          </span>
        ) : <span className={styles.startActions}><Loader2 size={16} className={styles.spin} aria-hidden /></span>}
        {error ? <span className={styles.error} role="alert">{error}</span> : note ? <span className={styles.note}>{note}</span> : null}
      </span>
      <input ref={input} type="file" accept="video/*" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) void start(f); }} />
    </div>
  );
}

/**
 * The start's picture, abstract: soft fields of light (the accent, a violet, a peach) and ribbons flowing through them,
 * as a voice runs through a cut. Drifts slowly (still when the system asks for less motion); its colours follow the
 * theme.
 */
function FlowArt() {
  const id = React.useId().replace(/:/g, '');
  const ribbons = [
    { d: 'M-20 210 C 90 120, 190 300, 310 190 S 520 90, 640 170', w: 26, o: 0.5 },
    { d: 'M-20 232 C 110 160, 210 300, 330 214 S 530 130, 640 196', w: 10, o: 0.75 },
    { d: 'M-20 188 C 80 110, 200 270, 300 170 S 510 70, 640 140', w: 3, o: 0.9 },
    { d: 'M-20 252 C 120 200, 220 320, 350 236 S 540 168, 640 222', w: 2, o: 0.6 },
    { d: 'M-20 168 C 70 96, 190 246, 290 150 S 500 52, 640 118', w: 1.5, o: 0.45 },
  ];
  return (
    <span className={styles.flow}>
      <i className={`${styles.glow} ${styles.glowA}`} /><i className={`${styles.glow} ${styles.glowB}`} /><i className={`${styles.glow} ${styles.glowC}`} />
      <svg viewBox="0 0 620 340" preserveAspectRatio="xMidYMid slice" className={styles.ribbons}>
        <defs>
          <linearGradient id={`${id}g`} x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor="var(--accent)" /><stop offset=".55" stopColor="#8b7bff" /><stop offset="1" stopColor="#ff9a6b" />
          </linearGradient>
        </defs>
        {ribbons.map((r, i) => <path key={i} d={r.d} fill="none" stroke={`url(#${id}g)`} strokeWidth={r.w} strokeLinecap="round" opacity={r.o} className={styles.ribbon} style={{ animationDelay: `${-i * 1.7}s` }} />)}
        {[[120, 176], [318, 196], [470, 118]].map(([x, y], i) => <circle key={i} cx={x} cy={y} r={i === 1 ? 5 : 3.5} className={styles.spark} />)}
      </svg>
      <i className={styles.grain} />
    </span>
  );
}

/** Which of a slot's two pictures to show this time (each page opening may differ). */
export const pictureOfTwo = () => 1 + Math.floor(Math.random() * 2);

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
  if (!templates.length) return launch ? <><ReelStart /><LaunchStart /></> : <div className={styles.templateEmpty}>No templates yet</div>;
  return (
    <>
      <ReelStart />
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
            {r.poster && starter ? <span className={styles.templateUse}>Use template</span> : null}
            <span className={styles.templateText}>
              <span className={styles.templateName}>{busy && picked === id ? busy : r.name}</span>
              {r.about ? <span className={styles.templateAbout}>{error && picked === id ? error : r.about}</span> : null}
            </span>
          </span>
        </button>
      ))}
      <LaunchStart />
      <input ref={input} type="file" accept="video/*" multiple hidden onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length && picked) void start(f, picked); }} />
    </>
  );
}
