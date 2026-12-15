import { appEnv } from 'promptcut/kernel/brand-compat';
import { homedir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { readdir, readFile } from 'node:fs/promises';
import { builtInRoot, libraryIndex } from 'promptcut/kernel/server/library';
import { readAssetSource, restrictions } from 'promptcut/kernel/server/asset-sources';
import { savedRoot } from 'promptcut/kernel/locations';
import { namedSoundRole, soundRole } from '../lib/film-doc.mjs';
import { mediaFacts } from '../lib/host.mjs';
import { foundSounds } from './sfx-online.mjs';

const AUDIO = /\.(mp3|m4a|wav|aiff?|aac|flac|ogg|opus)$/i;
const MUSIC = /music|lo.?fi|soundtrack|background tracks/i;
const KENNEY = 'https://kenney.nl/assets/interface-sounds';
const CC0 = 'https://creativecommons.org/publicdomain/zero/1.0/';
const LOCAL_SOUNDS = [
  ['pop', 'bubbles popping sound #bubble #popping #sound #shorts #short.mp3', 0.36, 0.25, -29],
  ['click', 'click/clicksoundeffect.mp3', 0, 0.6, -30],
  ['soft', 'click/150382__orginaljun__soft-sound-plastic-button-click.mp3', 0, 0.13, -30],
  ['whoosh', 'whoosh-sfx.mp3', 0, 0.98, -28],
  ['wind', 'whoosh-wind.mp3', 0, 0.65, -28],
  ['type', 'whatsapp-type.mp3', 0.30, 1.15, -32],
  ['ding', 'notification_o14egLP.mp3', 0, 1.6, -31],
];
const curated = new Map(LOCAL_SOUNDS.map(([id, rel, from, length, peak]) => [rel, { id, from, length, peak }]));

/**
 * Library audio is copied into assets/ by basename. Keep its role after that copy. With `guess` false, a sound nothing
 * names (no role set, not from the library, a folder and name that say nothing) is undefined instead of a voice: the
 * mixer then hears what it is (server/sound-kind).
 */
export function projectSoundRoles({ guess = true } = {}) {
  const library = new Map(libraryIndex().items.filter((item) => item.kind === 'sound')
    .map((item) => [basename(item.id), item.cat === 'music' ? 'music' : 'sfx']));
  return (clip, track) => clip.attrs?.['data-sound-role'] ?? track.attrs?.['data-sound-role']
    ?? (/^assets\/[^/]+$/.test(clip.src) ? library.get(basename(clip.src)) : undefined)
    ?? (guess ? soundRole(clip.src) : namedSoundRole(clip.src));
}

async function json(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; }
}

async function audioFiles(root, folder = '', pack = null) {
  const dir = join(root, folder);
  const info = await json(join(dir, '.pack.json')) ?? pack;
  const result = [];
  const entries = await readdir(dir, { withFileTypes: true }).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.')) continue;
    const rel = folder ? `${folder}/${entry.name}` : entry.name;
    if (entry.isDirectory()) result.push(...await audioFiles(root, rel, info));
    else if (entry.isFile() && AUDIO.test(entry.name)) result.push({ file: join(root, rel), rel, pack: info });
  }
  return result;
}

const words = (value) => String(value ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const intent = {
  chill: ['lofi', 'relaxed', 'calm', 'dreamy', 'mellow', 'soft', 'warm', 'study'],
  upbeat: ['bright', 'happy', 'cheerful', 'playful', 'funky', 'energetic'],
  tense: ['dramatic', 'dark', 'suspense', 'cinematic', 'eerie'],
};
const energyValue = (value) => {
  const numeric = Number(value);
  if (numeric >= 1 && numeric <= 5) return numeric;
  return { 'very low': 1, low: 2, medium: 3, high: 4, 'very high': 5 }[String(value).toLowerCase()];
};
const searchable = (item) => words([item.title, item.mood, item.tags, item.about, item.id].flat().join(' '));
function moodScore(query, item) {
  if (!query) return 0;
  const known = new Set(searchable(item));
  return words(query).reduce((score, word) => score + (known.has(word) ? 3 : (intent[word] ?? []).filter((s) => known.has(s)).length), 0);
}

/** Saved packs and the same bundled track metadata that powers Library → Music. */
async function musicLibrary() {
  const index = libraryIndex();
  const bundled = index.items.filter((x) => x.cat === 'music' && x.id.startsWith('music/') && AUDIO.test(x.id)).map((x) => ({
    id: x.id, file: join(builtInRoot(), x.id), title: x.name.en, duration: x.durationMs / 1000,
    bpm: x.bpm, energy: x.energy, tags: x.tags, about: x.about,
    source: { provider: 'bundled', kind: 'audio', source_url: x.source.url, title: x.name.en, author: x.source.name,
      license: x.license, attribution: x.credit },
  }));
  const saved = [];
  for (const row of await audioFiles(savedRoot())) {
    const sidecar = await json(row.file + '.source.json');
    if (row.pack?.kind !== 'music' && !MUSIC.test(row.rel) && sidecar?.kind !== 'music') continue;
    const source = await readAssetSource(row.file + '.source.json');
    if (!source?.provider.trim() || !source.source_url || !source.attribution?.trim() || !source.license?.trim()
      || source.license.toLowerCase() === 'unknown') continue;
    const { nc, nd } = restrictions(source);
    const permission = source.sync_permission;
    if ((nc || nd) && !(permission && (!nc || permission.commercial === true))) continue;
    saved.push({
      id: `saved/${row.rel}`, file: row.file, title: typeof sidecar.title === 'string' && sidecar.title.trim() ? sidecar.title : basename(row.rel, extname(row.rel)),
      duration: sidecar.durationMs ? sidecar.durationMs / 1000 : sidecar.duration,
      bpm: sidecar.bpm, energy: energyValue(sidecar.energy), tags: [sidecar.tags ?? [], row.pack?.name?.en].flat(), mood: sidecar.mood ?? sidecar.moods,
      about: row.pack?.about, source: { ...sidecar, ...source, kind: 'audio' },
    });
  }
  return [...bundled, ...saved];
}

/** The effects there are: the person's own, those found online for this project (`root`), then the bundled ones. @param {string | null} [root] */
export async function sfxLibrary(root = null) {
  const base = appEnv.PROMPTCUT_LOCAL_SOUNDS ?? join(homedir(), 'Documents', 'Content', 'sounds');
  const local = (await audioFiles(base)).filter(({ rel }) => !MUSIC.test(rel)).map(({ rel, file }) => {
    const cue = curated.get(rel);
    const title = basename(rel, extname(rel));
    return { ...cue, id: cue?.id ?? `local/${rel}`, file, title, local: true, shutter: cue?.id === 'click' || /click|shutter/i.test(title) && cue?.id !== 'soft' };
  });
  const bundled = ['shutter', 'pop', 'soft', 'sweep', 'ding'].map((name) => ({
    id: `sfx/${name}`, file: join(builtInRoot(), 'sfx', `${name}.ogg`), title: `Kenney ${name}`,
    shutter: name === 'shutter', tags: name === 'sweep' ? ['whoosh', 'transition'] : name === 'shutter' ? ['click'] : [],
    source: { provider: 'bundled', kind: 'audio', source_url: KENNEY, title: name, author: 'Kenney', license: 'CC0-1.0', license_url: CC0 },
  }));
  // Synthesized locally by packages/promptcut/scripts/generate-sfx.mjs.
  const original = [
    'airy-whoosh', 'quick-swish', 'deep-whoosh', 'reverse-riser',
    'mouse-click', 'double-click', 'key-press', 'typing', 'typewriter',
    'bubble', 'bubble-trail', 'soft-plop', 'message', 'success', 'sparkle',
    'soft-impact', 'wood-knock', 'paper-flick',
  ].map(name => ({
    id: 'sfx/' + name, file: join(builtInRoot(), 'sfx', name + '.wav'),
    title: name.replaceAll('-', ' '), peak: -18,
    source: { provider: 'bundled', kind: 'audio', title: name, author: 'Promptcut', license: 'CC0-1.0', license_url: CC0 },
  }));
  // Physical actions for editorial cutaways. Keep them independently placeable.
  const foley = [
    ['impact-deep-soft', 'sounds/sfx-kit/impacts/impact-deep-soft.wav', 'SFX Kit'],
    ['impact-medium-soft', 'sounds/sfx-kit/impacts/impact-medium-soft.wav', 'SFX Kit'],
    ['mechanical-latch-light', 'sounds/sfx-kit/mechanical/mechanical-latch-light.wav', 'SFX Kit'],
    ['mechanical-lock-light', 'sounds/sfx-kit/mechanical/mechanical-lock-light.wav', 'SFX Kit'],
    ['mechanical-slider-heavy', 'sounds/sfx-kit/mechanical/mechanical-slider-heavy.wav', 'SFX Kit'],
    ['camera-shutter-snap', 'sounds/soundkit/sfx/camera-shutter-snap.wav', 'SoundKit'],
    ['fast-cloth-whoosh', 'sounds/soundkit/sfx/fast-cloth-whoosh.wav', 'SoundKit'],
    ['paper-rip', 'sounds/soundkit/sfx/paper-rip.wav', 'SoundKit'],
    ['quick-air-whoosh', 'sounds/soundkit/sfx/quick-air-whoosh.wav', 'SoundKit'],
    ['foley-paper-slide', 'sounds/sfx-kit/foley/foley-paper-slide.wav', 'SFX Kit'],
  ].map(([name, path, author]) => ({
    id: 'sfx/' + name, file: join(builtInRoot(), 'sfx', name + '.wav'),
    title: name.replaceAll('-', ' '), shutter: name === 'camera-shutter-snap',
    source: { provider: 'bundled', kind: 'audio', title: name, author, license: 'CC0-1.0', license_url: CC0,
      source_url: 'https://github.com/Robj1925/free-sfx-library/blob/main/' + path },
  }));
  return [...local, ...(root ? await foundSounds(root) : []), ...bundled, ...original, ...foley];
}

export async function musicCandidates({ id, mood, energy, length, limit = 8 }) {
  let candidates = (await musicLibrary()).filter((item) => !id || item.id === id)
    .map((item) => ({ ...item, score: moodScore(mood, item) }))
    .filter((item) => id || !mood || item.score > 0);
  let result = [];
  // Keep the number of simultaneous media probes bounded for large Saved packs.
  while (candidates.length) {
    const batch = candidates.slice(0, 8);
    candidates = candidates.slice(8);
    result.push(...await Promise.all(batch.map(async (item) => {
      const facts = await mediaFacts(item.file);
      return { ...item, duration: facts?.audio ? facts.duration : null };
    })));
  }
  const rank = (item) => item.score * 3
    + (energy == null ? 0 : item.energy == null ? -1 : 4 - Math.abs(item.energy - energy) * 2)
    + (length > 0 ? (item.duration >= length ? 2 : item.duration / length) : 0);
  result = result.filter((item) => item.duration > 0).sort((a, b) => rank(b) - rank(a) || a.id.localeCompare(b.id));
  return result.slice(0, limit);
}

export function publicSound(item) {
  return { id: item.id, title: item.title, duration: item.duration ?? item.length, energy: item.energy, tags: item.tags,
    mood: item.mood, local: item.local, found: item.found, kind: item.kind, problem: item.problem,
    credit: item.source?.attribution, license: item.source?.license, terms: item.source?.terms };
}
