import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { hearTrims } from './caption-hearing.mjs';
import { HttpError, readable } from 'promptcut/plugin-server';
import { cuePlain, readVtt, vttTime, vttSeconds, writeVtt } from 'promptcut/kernel/webvtt';
import { captionVtt, hash, writeProjectAsset } from './layers.mjs';
import { cutPlan, PACES, round } from './planner.mjs';
import { probeVideo, readSpeech, speechModelKey, transcribe, withScratch } from './speech.mjs';

const requireTrack = (test, message) => { if (!test) throw new HttpError(409, message); };
/* `heard: false`: a clip no one hears (switched off, at volume 0, on a muted or hidden track) needs only its length */
async function span(root, film, clip, signal, { heard = true } = {}) {
  const duration = clip.time?.length === 2 ? undefined : (await probeVideo(readable(root, clip.src), signal)).duration;
  if (heard) requireTrack(!clip.reverse && (clip.speed ?? 1) === 1, 'Use normal-speed video for speech edits.');
  return film.clipSpan(clip, duration);
}
const save = (root, text) => writeProjectAsset(root, 'captions/auto-' + hash(text) + '.vtt', text);
/* kept where Auto Cut keeps what it heard: a stretch Auto Cut already heard (the same samples, the same way) is not heard again */
const listenAll = (root, signal) => (pcm, { quiet, key }) => withScratch(tmp => transcribe(pcm, tmp, signal, { quiet, key, keep: join(root, '.promptcut', 'cache', 'heard') }));
const readAll = (root, signal) => (src, from, length) => withScratch(tmp => readSpeech(readable(root, src), from, length, tmp, signal));
/* the same name only for the same file, unchanged, the same stretch of it and the same speech model: in-memory reuse in transcribe */
const nameAll = async (root, clips) => {
  const seen = new Map();
  const model = clips.length ? await speechModelKey() : '';
  for (const { src } of clips) if (!seen.has(src)) {
    const info = await stat(readable(root, src), { bigint: true }).catch(() => null);
    seen.set(src, info ? `captions:${hash([root, src, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs, model].join('\0'))}` : null);
  }
  return ({ src, from, to }) => seen.get(src) && `${seen.get(src)}:${from}:${to}`;
};

/* ids of the clips given that sit on a muted or hidden track of the film on disk (the timeline being edited); film
   captions hear nothing there either. A film that cannot be read changes nothing. */
async function unheardTracks(root, film, clips) {
  const ids = new Set(clips.map(c => c.id).filter(Boolean));
  const unheard = new Set();
  if (!ids.size || typeof film.readProjectFilm !== 'function') return unheard;
  const value = await Promise.resolve().then(() => film.readProjectFilm(root)).then(r => r?.value, () => null);
  for (const track of value?.tracks ?? []) if (track.muted || track.hidden)
    for (const c of track.clips ?? []) if (ids.has(c.id)) unheard.add(c.id);
  return unheard;
}

// Trims of one recording that sit close are heard together, in one model run per stretch (caption-hearing.mjs).
export async function makeCaptions(root, film, clips, style, signal, { read = readAll(root, signal), listen = listenAll(root, signal) } = {}) {
  const unheard = await unheardTracks(root, film, clips);
  const items = [];
  let end = 0;
  for (const clip of clips) {
    const audible = !clip.disabled && clip.volume !== 0 && !unheard.has(clip.id);
    const { from, length } = await span(root, film, clip, signal, { heard: audible });
    const at = clip.at ?? 0;
    end = Math.max(end, at + length);
    if (!audible) continue;
    items.push({ src: clip.src, from, length, at });
  }
  const { words: heard } = await hearTrims(items, { read, listen, signal, keyOf: await nameAll(root, items) });
  const words = items.flatMap(({ at }, i) => heard[i].map(w => ({ ...w, start: at + w.start, end: at + w.end })));
  requireTrack(words.length, 'No speech was found on the main track.');
  return save(root, captionVtt(words.sort((a,b) => a.start - b.start), cutPlan(end, []), style, 0));
}

// Work from the existing trims, never the uncut source recordings. A different
// pace starts from that same edit. Refuse to overwrite later timeline edits.
const conflict = 'The timeline has changed since Cuts ran. Undo the later edits before changing pace.';
const signature = (clips, captions) => hash(JSON.stringify([clips.map(c => [c.id, c.src, c.at ?? 0, c.time, c.speed, c.reverse]), captions.map(t => t.captions.src)]));
const payload = c => JSON.stringify(Object.entries(c).filter(([k]) => !['at','id','time'].includes(k)).sort());
export async function changeCuts(root, film, value, main, setting, previous, signal) {
  const { track, clips, captions } = main;
  const { pace, retakes, on } = setting;
  requireTrack(Object.hasOwn(PACES, pace) && typeof retakes === 'boolean', 'Choose a pace for the cut.');
  const overlays = value.tracks.filter(t => t !== track && t.clips.length);
  requireTrack(clips.length === track.clips.length && !captions.some(t => t.locked) &&
    overlays.every(t => !t.locked && t.clips.every(c => ['page','still'].includes(film.kindOf(c)) &&
      c.time?.length === 2 && !c.reverse && (c.speed ?? 1) === 1 && c.attrs?.['data-locked'] !== 'true')),
    'Cuts needs one video track with no separate audio or video layers. Your timeline is unchanged.');
  const graphics = overlays.flatMap(t => t.clips);
  const fingerprint = rows => signature([...rows, ...graphics], captions);
  if (previous?.on) {
    requireTrack(previous.after === fingerprint(clips) && /^[a-f0-9]{24}$/.test(previous.base), conflict);
    const text = await readFile(readable(root, '.autocut/' + previous.base + '.json'), 'utf8');
    requireTrack(hash(text) === previous.base, conflict);
    const base = JSON.parse(text);
    for (const [i,c] of graphics.entries()) {
      const original = base.graphics[i];
      requireTrack(original?.id === c.id, conflict);
      c.time = original.time;
      if (original.at == null) delete c.at; else c.at = original.at;
    }
    track.clips = base.rows.map(row => {
      const parts = clips.filter(c => row.ids.includes(c.id));
      requireTrack(parts.length && parts.every(c => payload(c) === payload(parts[0])), conflict);
      const restored = { ...parts[0], id: row.id, at: row.at, time: row.time };
      if (!row.time) delete restored.time;
      if (row.at == null) delete restored.at;
      return restored;
    });
    for (const [i,t] of captions.entries()) {
      const original = await readFile(readable(root, base.captions[i].src), 'utf8');
      requireTrack(hash(original) === base.captions[i].hash, conflict);
      t.captions.src = base.captions[i].src;
    }
    delete track.attrs['data-auto-cuts'];
  }
  if (!on) return '';
  const vtts = await Promise.all(captions.map(t => readFile(readable(root, t.captions.src), 'utf8')));
  const parsed = vtts.map(readVtt);
  const base = { rows: [], graphics: graphics.map(({ id, at, time }) => ({ id, at, time })), captions: captions.map((t,i) => ({ src: t.captions.src, hash: hash(vtts[i]) })) };
  const removed = [], result = [];
  const ids = new Set(track.clips.map(c => c.id));
  const { minPause, pause } = PACES[pace];
  let saved = 0;
  for (const c of track.clips) {
    signal.throwIfAborted();
    const { from, length } = await span(root, film, c, signal);
    const at = c.at ?? 0;
    const row = { id: c.id, at: c.at, time: c.time, ids: [] };
    base.rows.push(row);
    const cuts = [];
    if (!c.disabled && c.volume !== 0 && length > minPause) {
      const { quiet } = await withScratch(tmp => readSpeech(readable(root,c.src), from, length, tmp, signal));
      for (const [a,b] of quiet) {
        if (b - a < minPause || b - a >= length - 0.08) continue;
        cuts.push({ start: a + pause/2, end: Math.min(length, b) - pause/2 });
      }
      if (retakes) {
        const cues = parsed[0]?.cues ?? [];
        const line = q => cuePlain(q.text).trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
        for (let i = 1; i < cues.length; i++) {
          const prev = cues[i-1], next = cues[i];
          if (prev.start < at + 0.1 || next.end > at + length || next.start - prev.end > 2) continue;
          if (line(prev).split(' ').length >= 4 && line(prev) === line(next))
            cuts.push({ start: prev.start - at, end: prev.end - at });
        }
      }
    }
    const ranges = [];
    for (const cut of cuts.sort((a,b) => a.start-b.start)) {
      if (ranges.length && ranges.at(-1).end >= cut.start) ranges.at(-1).end = Math.max(ranges.at(-1).end,cut.end);
      else ranges.push(cut);
    }
    const plan = cutPlan(length, ranges);
    let cursor = round(at - saved);
    for (const part of plan.kept) {
      let id = c.id;
      if (row.ids.length) {
        let n = row.ids.length;
        do { id = c.id + '-cut-' + n++; } while (ids.has(id));
        ids.add(id);
      }
      row.ids.push(id);
      const copy = { ...c, id, at: cursor };
      if (ranges.length) copy.time = [round(from + part.start), round(from + part.end)];
      result.push(copy);
      cursor = round(cursor + part.end - part.start);
    }
    for (const { start,end } of ranges) removed.push([at+start, at+end]);
    saved = round(saved + plan.seconds_saved);
  }
  if (!removed.length) return 'No pauses or repeated takes found at this pace.';
  track.clips = result;
  const shift = time => round(time - removed.reduce((sum,[a,b]) => sum + Math.max(0,Math.min(time,b)-a),0));
  // A graphic keeps its own animation and parameters. Move its boundaries
  // using the same time mapping as captions, preserving the source offset.
  for (const c of graphics) {
    const at = c.at ?? 0;
    const length = round(shift(at + c.time[1] - c.time[0]) - shift(at));
    requireTrack(length > 0, 'A graphic would be lost in this cut. Your timeline is unchanged.');
    c.at = shift(at);
    c.time = [c.time[0], round(c.time[0] + length)];
  }
  for (const [i,t] of captions.entries()) {
    const vtt = parsed[i];
    vtt.cues = vtt.cues.map(c => ({ ...c, start: shift(c.start), end: shift(c.end),
      text: c.text.replace(/<(\d[\d:.]+)>/g,(m,s) => Number.isFinite(vttSeconds(s)) ? '<' + vttTime(shift(vttSeconds(s))) + '>' : m)
    })).filter(c => c.end > c.start);
    t.captions.src = await save(root, writeVtt(vtt));
  }
  const text = JSON.stringify(base);
  const pointer = hash(text);
  await writeProjectAsset(root, '.autocut/' + pointer + '.json', text, { exact: true });
  track.attrs = { ...track.attrs, 'data-auto-cuts': JSON.stringify({ on, pace, retakes, base: pointer, after: fingerprint(result) }) };
  return 'Trimmed ' + saved.toFixed(1) + ' seconds';
}
