/**
 * The Library page of Promptcut's app (components/LibraryPage draws it in the app; the full asset manager stays the
 * Studio's in a browser): two things only, the person's music and the archive footage their films used.
 *
 *   Music            Promptcut's own pieces and the person's music packs in Saved (`Promptcut Packs/<mood>/`), a section
 *                    a pack, chips to show one; each a card: its cover, name, maker and style, how lively, its length;
 *                    pressed, it plays.
 *   Archive footage  the Internet Archive shots the Launch film kept in Saved (`Archive footage/<film>/`, plugins/autocut
 *                    launch/archive.mjs keepFootage), a section a film with its year and licence; each shot a picture
 *                    that plays under the pointer, opened large on a click.
 *
 * With a film open, each has "Add to film": it goes into that film's media.
 */
import * as React from 'react';
import { Check, ExternalLink, Film, LoaderCircle, Music2, Pause, Play, Plus } from 'lucide-react';
import { api } from '@/api';
import { useLanguage, useT } from '@/i18n';
import { ARCHIVE_FOOTAGE, clockOf, energyOf, filmOfFolder, filmTitle, matches, moodOf, styleOf, trackName, type Energy } from '@/lib/app-library';
import { coverLook, libraryUrl, nameOf, prepareLibraryItem, useLibraryIndex, type LibraryItem } from '@/lib/library';
import { useOwnPacks, packTitle } from '@/lib/own-packs';
import { refreshSaved, SAVED, savedSources, useSavedListing } from '@/lib/saved';
import { useSourceRecords } from '@/lib/source-records';
import type { WorkspaceResource } from '@/lib/workspace-resources';
import { SidePageBar, SidePageFrame, SidePageSearch } from '../SidePage';
import { AssetViewer, type Viewed } from '../viewer/AssetViewer';
import { usePlayer } from './AudioList';
import s from './AppLibrary.module.css';

type Place = 'music' | 'archive';
const PLACE_KEY = 'promptcut.app-library.place';
const PACKS = 'Promptcut Packs';

export function AppLibrary({ projectId }: { projectId: string | null }) {
  const t = useT();
  const [place, setPlace] = React.useState<Place>(() => { try { return localStorage.getItem(PLACE_KEY) === 'archive' ? 'archive' : 'music'; } catch { return 'music'; } });
  const choose = (next: Place) => { setPlace(next); try { localStorage.setItem(PLACE_KEY, next); } catch { /* private window */ } };
  const [query, setQuery] = React.useState('');
  const music = useMusic();
  const films = useFilms();
  const add = useAddToFilm(projectId);
  const tab = (id: Place, icon: React.ReactNode, label: string, n: number | null) => (
    <button type="button" role="tab" id={`app-library-${id}`} aria-selected={place === id} aria-controls="app-library-panel" className={s.tab} onClick={() => choose(id)}>
      {icon}{label}{n ? <span className={s.count}>{n}</span> : null}
    </button>
  );
  return (
    <SidePageFrame kind="library" data={{ 'data-library-page': '', 'data-app-library': '' }}>
      <SidePageBar><nav className="side-page-way" aria-label={t('projectBrowser.path')}><span aria-current="page">{t('appLibrary.title')}</span></nav></SidePageBar>
      <div className={s.scroll}>
        <div className={s.page}>
          <header className={s.head}>
            <h1 className={s.title}>{t('appLibrary.title')}</h1>
            <div className={s.search}>
              <SidePageSearch value={query} onChange={setQuery} placeholder={t(place === 'music' ? 'appLibrary.searchMusic' : 'appLibrary.searchArchive')} />
            </div>
          </header>
          <div role="tablist" aria-label={t('appLibrary.title')} className={s.tabs}>
            {tab('music', <Music2 size={16} strokeWidth={1.9} aria-hidden />, t('appLibrary.music'), music.count)}
            {tab('archive', <Film size={16} strokeWidth={1.9} aria-hidden />, t('appLibrary.archive'), films.count)}
          </div>
          <div role="tabpanel" id="app-library-panel" aria-labelledby={`app-library-${place}`}>
            {place === 'music' ? <MusicPlace music={music} query={query} add={add} /> : <ArchivePlace films={films} query={query} add={add} />}
          </div>
        </div>
      </div>
    </SidePageFrame>
  );
}

/* ── adding to the film open ── */

type AddState = 'adding' | 'added' | 'failed';
interface AddToFilm { on: boolean; state: (key: string) => AddState | undefined; add: (key: string, path: string, prepare?: () => Promise<unknown>) => void }

/** "Add to film": a file of Saved (or of Promptcut's library, `promptcut/…`) put in the media of the film being edited. */
function useAddToFilm(projectId: string | null): AddToFilm {
  const [states, setStates] = React.useState<Readonly<Record<string, AddState>>>({});
  const set = (key: string, state: AddState) => setStates((was) => ({ ...was, [key]: state }));
  return {
    on: Boolean(projectId),
    state: (key) => states[key],
    add: (key, path, prepare) => {
      if (!projectId || states[key] === 'adding') return;
      set(key, 'adding');
      void (async () => {
        await prepare?.();
        await api.takeSaved(projectId, path);
        refreshSaved();
      })().then(() => set(key, 'added'), () => set(key, 'failed'));
    },
  };
}

/** "Add to film" in words (a shot's, the viewer's), or as a round "+" (`round`: a piece of music's card). */
function AddButton({ add, id, path, prepare, round = false }: { add: AddToFilm; id: string; path: string; prepare?: () => Promise<unknown>; round?: boolean }) {
  const t = useT();
  if (!add.on) return null;
  const state = add.state(id);
  const label = t(state === 'adding' ? 'appLibrary.adding' : state === 'added' ? 'appLibrary.added' : state === 'failed' ? 'appLibrary.addFailed' : 'appLibrary.add');
  return (
    <button type="button" className={round ? s.addRound : s.add} data-state={state} disabled={state === 'adding' || state === 'added'} aria-label={label} title={round ? label : undefined}
      onClick={(e) => { e.stopPropagation(); add.add(id, path, prepare); }}>
      {state === 'adding' ? <LoaderCircle size={14} className="animate-spin" aria-hidden /> : state === 'added' ? <Check size={14} strokeWidth={2.4} aria-hidden /> : <Plus size={14} strokeWidth={2.4} aria-hidden />}
      {round ? null : label}
    </button>
  );
}

/* ── music ── */

interface Track {
  /** what the player and "Add to film" know it by: its path (`saved/…`, `promptcut/…`) */
  id: string;
  title: string;
  /** its maker, and its style or mood */
  by: string | null;
  style: string | null;
  energy: Energy | null;
  durationMs?: number;
  /** where it is heard from */
  src: string;
  cover: { background: string };
  picture: string | null;
  item?: LibraryItem;
}
interface Pack { id: string; name: string; tracks: Track[] }
interface Music { packs: Pack[]; count: number | null; ready: boolean }

/** Promptcut's own music, then each music pack of the person's, its pieces with what their records say of them. */
function useMusic(): Music {
  const t = useT();
  const lang = useLanguage();
  const index = useLibraryIndex();
  const own = useOwnPacks('music');
  const listing = useSavedListing(true, true, { at: PACKS, view: 'all' });
  const files = React.useMemo(() => listing.files.filter((f) => f.kind === 'audio' && own.some((p) => f.path.startsWith(`${p.path}/`))), [listing.files, own]);
  const records = useSourceRecords(React.useMemo(() => files.map((f) => f.path), [files]));
  return React.useMemo(() => {
    const builtIn = (index?.items ?? []).filter((item) => item.cat === 'music').map((item): Track => {
      const about = item as LibraryItem & { about?: string; energy?: number };
      const style = styleOf(about.about);
      return {
        id: `promptcut/${item.id}`, title: nameOf(item.name, lang), by: item.source?.kind === 'third-party' ? item.source.name : null, style,
        energy: energyOf(about.energy), durationMs: item.durationMs, src: libraryUrl(item.sample ?? item.id),
        cover: coverLook({ id: item.id, group: moodOf(style ?? '') }), picture: item.cover ? libraryUrl(item.cover) : null, item,
      };
    });
    const packs: Pack[] = builtIn.length ? [{ id: 'promptcut', name: t('appLibrary.essentials'), tracks: builtIn }] : [];
    for (const pack of own) {
      const name = packTitle(pack, lang);
      const tracks = files.filter((f) => f.path.startsWith(`${pack.path}/`)).map((f): Track => {
        const record = records.get(f.path);
        const named = trackName(f.name);
        return {
          id: f.path, title: record?.title || named.title, by: record?.author || named.artist, style: record?.mood ?? null,
          energy: energyOf(record?.energy), durationMs: record?.durationMs ?? f.durationMs, src: savedSources.file(f),
          cover: coverLook({ id: f.path, group: moodOf(`${name} ${record?.mood ?? ''}`) }), picture: null,
        };
      }).sort((a, b) => a.title.localeCompare(b.title));
      if (tracks.length) packs.push({ id: pack.id, name, tracks });
    }
    return { packs, count: packs.reduce((n, p) => n + p.tracks.length, 0) || null, ready: Boolean(index) && (listing.ready || listing.error) };
  }, [index, own, files, records, lang, t, listing.ready, listing.error]);
}

function MusicPlace({ music, query, add }: { music: Music; query: string; add: AddToFilm }) {
  const t = useT();
  const [shown, setShown] = React.useState<string | null>(null);
  const player = usePlayer<Track>(() => {}, (track) => track.id);
  React.useEffect(() => () => player.close(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const packs = music.packs
    .filter((p) => !shown || p.id === shown)
    .map((p) => ({ ...p, tracks: p.tracks.filter((track) => matches(query, track.title, track.by, track.style, p.name)) }))
    .filter((p) => p.tracks.length);
  if (!music.packs.length) {
    return music.ready ? <Empty icon={<Music2 size={24} strokeWidth={1.7} />} title={t('appLibrary.noMusic')} note={t('appLibrary.noMusicNote')} />
      : <p className={s.quiet}>{t('appLibrary.loading')}</p>;
  }
  return (
    <>
      {music.packs.length > 1 ? (
        <div className={s.chips}>
          {[{ id: null, name: t('appLibrary.all') }, ...music.packs].map((p) => (
            <button key={p.id ?? ''} type="button" className={s.chip} aria-pressed={shown === p.id} onClick={() => setShown(p.id)}>{p.name}</button>
          ))}
        </div>
      ) : null}
      {packs.length ? packs.map((pack) => (
        <section key={pack.id} className={s.section} aria-label={pack.name}>
          <div className={s.sectionHead}>
            <h2 className={s.sectionTitle}>{pack.name}</h2>
            <span className={s.sectionNote}>{pack.tracks.length === 1 ? t('appLibrary.oneTrack') : t('appLibrary.tracks').replace('{n}', String(pack.tracks.length))}</span>
          </div>
          <div className={s.tracks}>
            {pack.tracks.map((track) => <TrackCard key={track.id} track={track} player={player} add={add} />)}
          </div>
        </section>
      )) : <p className={s.quiet}>{t('appLibrary.nothingFound').replace('{q}', query.trim())}</p>}
    </>
  );
}

function TrackCard({ track, player, add }: { track: Track; player: ReturnType<typeof usePlayer<Track>>; add: AddToFilm }) {
  const t = useT();
  const mine = player.item?.id === track.id;
  const sounding = mine && (player.playing || player.loading);
  const play = () => player.toggle(track, track.src);
  const length = track.durationMs ?? (mine && player.duration ? player.duration * 1000 : 0);
  const sub = [track.by, track.style].filter(Boolean).join(' · ');
  const energyWord = track.energy ? t(`appLibrary.energy_${track.energy}`) : '';
  return (
    <div className={s.track} data-on={mine || undefined} data-library-audio={track.id} onClick={play}>
      <button type="button" className={s.cover} style={track.cover} aria-label={`${t(sounding ? 'appLibrary.pause' : 'appLibrary.play')} ${track.title}`}
        onClick={(e) => { e.stopPropagation(); play(); }}>
        {track.picture ? <img src={track.picture} alt="" draggable={false} loading="lazy" /> : null}
        {track.picture ? null : <Music2 size={20} strokeWidth={1.8} className={s.coverMark} aria-hidden />}
        <span className={s.coverPlay} aria-hidden><span>{sounding ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" className="translate-x-px" />}</span></span>
      </button>
      <div className={s.trackText}>
        <div className={s.trackTitle} title={track.title}>{track.title}</div>
        {sub ? <div className={s.trackSub} title={sub}>{sub}</div> : null}
      </div>
      <div className={s.trackEnd} data-kept={add.state(track.id) ? '' : undefined}>
        <span className={s.trackAdd}><AddButton round add={add} id={track.id} path={track.id} prepare={track.item ? () => prepareLibraryItem(track.item!.id) : undefined} /></span>
        {track.energy ? (
          <span className={s.energy} role="img" aria-label={energyWord} title={energyWord}>
            {[1, 2, 3].map((n) => <i key={n} data-lit={n <= track.energy! || undefined} />)}
          </span>
        ) : null}
        <span className={s.length}>{length ? clockOf(length) : ''}</span>
      </div>
      {mine && player.duration ? (
        <div className={s.played} onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); player.seek(((e.clientX - r.left) / r.width) * player.duration); }}>
          <span style={{ width: `${Math.min(100, (player.time / player.duration) * 100)}%` }} />
        </div>
      ) : null}
    </div>
  );
}

/* ── archive footage ── */

interface FilmShots { folder: string; title: string; year: number | null; licence: string | null; page: string | null; shots: WorkspaceResource[] }
interface Films { films: FilmShots[]; count: number | null; ready: boolean }

/** The archive shots kept in Saved, a film a folder, with what the first shot's record says of the film. */
function useFilms(): Films {
  const listing = useSavedListing(true, true, { at: ARCHIVE_FOOTAGE, view: 'all' });
  const groups = React.useMemo(() => {
    const by = new Map<string, WorkspaceResource[]>();
    for (const f of listing.files) {
      const folder = f.path.split('/')[2];
      if (f.kind !== 'video' || !folder || f.path.split('/').length !== 4) continue;
      by.set(folder, [...(by.get(folder) ?? []), f]);
    }
    return [...by].map(([folder, shots]) => ({ folder, shots: shots.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })) }));
  }, [listing.files]);
  const records = useSourceRecords(React.useMemo(() => groups.map((g) => g.shots[0]!.path), [groups]));
  return React.useMemo(() => {
    const films = groups.map(({ folder, shots }): FilmShots => {
      const record = records.get(shots[0]!.path);
      const named = filmOfFolder(folder);
      return { folder, title: record?.title ? filmTitle(record.title) : filmTitle(named.title), year: record?.year ?? named.year,
        licence: record?.license ?? null, page: record?.page_url ?? null, shots };
    }).sort((a, b) => b.shots[0]!.mtimeMs - a.shots[0]!.mtimeMs || a.title.localeCompare(b.title));
    return { films, count: films.reduce((n, f) => n + f.shots.length, 0) || null, ready: listing.ready || listing.error };
  }, [groups, records, listing.ready, listing.error]);
}

function ArchivePlace({ films, query, add }: { films: Films; query: string; add: AddToFilm }) {
  const t = useT();
  const lang = useLanguage();
  const [viewing, setViewing] = React.useState<{ film: FilmShots; at: number } | null>(null);
  const shown = films.films.filter((film) => matches(query, film.title, film.year ? String(film.year) : null, film.licence));
  if (!films.films.length) {
    return films.ready ? <Empty icon={<Film size={24} strokeWidth={1.7} />} title={t('appLibrary.noArchive')} note={t('appLibrary.noArchiveNote')} />
      : <p className={s.quiet}>{t('appLibrary.loading')}</p>;
  }
  const about = (film: FilmShots) => [film.year, film.licence].filter(Boolean).join(' · ');
  return (
    <>
      {shown.length ? shown.map((film) => (
        <section key={film.folder} className={s.section} aria-label={film.title}>
          <div className={s.filmHead}>
            <div className={s.filmText}>
              <h2 className={s.sectionTitle} title={film.title}>{film.title}</h2>
              <div className={s.filmMeta}>
                {film.year ? <span>{film.year}</span> : null}
                {film.licence ? <span className={s.licence}>{film.licence}</span> : null}
                <span>{film.shots.length === 1 ? t('appLibrary.oneShot') : t('appLibrary.shots').replace('{n}', String(film.shots.length))}</span>
              </div>
            </div>
            {film.page ? (
              <a className={s.source} href={film.page} target="_blank" rel="noreferrer" title={t('appLibrary.onArchive')}>
                <span>{t('appLibrary.onArchive')}</span><ExternalLink size={13} strokeWidth={1.9} aria-hidden />
              </a>
            ) : null}
          </div>
          <div className={s.shots}>
            {film.shots.map((shot, at) => <ShotTile key={shot.path} shot={shot} film={film.title} add={add} onOpen={() => setViewing({ film, at })} />)}
          </div>
        </section>
      )) : <p className={s.quiet}>{t('appLibrary.nothingFound').replace('{q}', query.trim())}</p>}
      {viewing ? (
        <AssetViewer list={viewing.film.shots.map((file): Viewed => ({ kind: 'file', file: { ...file, name: viewing.film.title }, sources: savedSources }))}
          at={viewing.at} lang={lang} onAt={(at) => setViewing({ ...viewing, at })} onClose={() => setViewing(null)}
          about={() => about(viewing.film)}
          actions={(v) => (v.kind === 'file' ? <AddButton add={add} id={v.file.path} path={v.file.path} /> : null)} />
      ) : null}
    </>
  );
}

/** A shot: its picture, playing under the pointer; a click opens it large. */
function ShotTile({ shot, film, add, onOpen }: { shot: WorkspaceResource; film: string; add: AddToFilm; onOpen: () => void }) {
  const [hover, setHover] = React.useState(false);
  const poster = savedSources.poster?.(shot);
  return (
    <div role="button" tabIndex={0} className={s.shot} aria-label={film} data-library-shot={shot.path.slice(SAVED.length + 1)}
      onClick={onOpen} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}
      onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}>
      {poster ? <img src={poster} alt="" draggable={false} loading="lazy" /> : null}
      {hover ? <video src={savedSources.file(shot)} muted loop autoPlay playsInline aria-hidden /> : null}
      {shot.durationMs ? <span className={s.shotTime}>{clockOf(shot.durationMs)}</span> : null}
      <span className={s.shotAdd} data-kept={add.state(shot.path) ? '' : undefined}><AddButton add={add} id={shot.path} path={shot.path} /></span>
    </div>
  );
}

function Empty({ icon, title, note }: { icon: React.ReactNode; title: string; note: string }) {
  return (
    <div className={s.empty}>
      <span className={s.emptyMark} aria-hidden>{icon}</span>
      <p className={s.emptyTitle}>{title}</p>
      <p className={s.emptyNote}>{note}</p>
    </div>
  );
}
