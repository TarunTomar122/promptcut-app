/**
 * The launch film's music: a track of the person's own library (Saved's music packs) made for it, tagged `launch` in
 * its `.source.json` (ambient, cinematic or modern electronic, from artists who let their music be reused with
 * credit), else any of theirs tagged ambient or cinematic; which one is picked by the film, so films differ and the same
 * film keeps its own. Laid under the whole film, faded in and out; the live sound mix ducks it under the voice.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const AUDIO = /\.(m4a|mp3|wav|aac|flac|ogg|opus)$/i;

/** The tracks in `packs` (Saved's Promptcut Packs) with what their sidecars say: { file, title, author, tags, credit }. */
export async function libraryTracks(packs) {
  const out = [];
  for (const pack of await readdir(packs, { withFileTypes: true }).catch(() => [])) {
    if (!pack.isDirectory()) continue;
    for (const name of await readdir(join(packs, pack.name)).catch(() => [])) {
      if (!AUDIO.test(name)) continue;
      const file = join(packs, pack.name, name);
      const meta = await readFile(`${file}.source.json`, 'utf8').then(JSON.parse, () => ({}));
      const tags = (Array.isArray(meta.tags) ? meta.tags : []).map((t) => String(t).toLowerCase());
      out.push({ file, pack: pack.name, title: meta.title ?? name.replace(AUDIO, ''), author: meta.author ?? '', tags,
        mood: String(meta.mood ?? ''), credit: meta.attribution ?? '' });
    }
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

/** The track for a film named `key`: one tagged `launch` first, else ambient or cinematic; null when there is none. */
export function pickLaunchTrack(tracks, key) {
  const made = tracks.filter((t) => t.tags.includes('launch'));
  const pool = made.length ? made : tracks.filter((t) => t.tags.some((x) => ['ambient', 'cinematic', 'piano'].includes(x)) || /cinematic|ambient/i.test(t.mood));
  if (!pool.length) return null;
  const n = parseInt(createHash('sha1').update(String(key)).digest('hex').slice(0, 8), 16);
  return pool[n % pool.length];
}

/** The music's clips under `length` seconds of film from `src` (its own length `duration`): faded in, faded out. */
export function launchMusicClips(src, duration, length, { fadeIn = 1.5, fadeOut = 2.5, id = 'launch-music' } = {}) {
  if (!(duration > 1) || !(length > 0)) return [];
  const out = [];
  for (let at = 0, n = 1; at < length - 0.05; at += duration, n++) {
    const take = Math.min(duration, length - at);
    /* no volume of its own: the live mix sets it (one set here would read as the person's) */
    out.push({ src, id: n === 1 ? id : `${id}-${n}`, at: Math.round(at * 1000) / 1000, time: [0, Math.round(take * 1000) / 1000], attrs: { 'data-sound-role': 'music' } });
  }
  const first = out[0], last = out.at(-1);
  first.overrides = [{ fade: [Math.min(fadeIn, first.time[1] / 3), first === last ? Math.min(fadeOut, first.time[1] / 3) : 0] }];
  if (last !== first) last.overrides = [{ fade: [0, Math.min(fadeOut, last.time[1] / 2)] }];
  return out;
}
