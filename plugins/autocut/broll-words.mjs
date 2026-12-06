import { HttpError, library, readable } from 'promptcut/plugin-server';
import { readTranscript } from 'promptcut/kernel/server/transcripts';
import { round } from './planner.mjs';
import { readSpeech, transcribe, withScratch } from './speech.mjs';
import { OWNER, readAutoCutState } from './state.mjs';

export function checkedRange({ from, to }, minimum = 0.001) {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || round(to) - round(from) < minimum - 1e-8) {
    throw new HttpError(400, `Choose a timeline range at least ${minimum} seconds long.`);
  }
  return [round(from), round(to)];
}

export async function pictureSpans(root, film, value, { from, to, clipId, factsOf = film.mediaFacts } = {}) {
  const known = new Map();
  const spans = [];
  for (const track of value.tracks) {
    if (track.hidden) continue;
    for (const clip of track.clips) {
      if (clip.disabled || film.kindOf(clip) !== 'video' || (clipId && clip.id !== clipId && clip.attrs?.[OWNER] !== clipId)) continue;
      const at = clip.at ?? 0;
      if (to !== undefined && at >= to) continue;
      const speed = film.clipSpeed(clip);
      if (from !== undefined && clip.time?.length === 2 && at + (clip.time[1] - clip.time[0]) / speed <= from) continue;
      if (!known.has(clip.src)) known.set(clip.src, Promise.resolve().then(() => factsOf(readable(root, clip.src))).catch(() => null));
      const facts = await known.get(clip.src);
      if (!facts?.w) continue;
      const { from: trim, to: out, length: duration } = film.clipSpan(clip, facts.duration, clip.id);
      const length = out - trim;
      const end = at + duration;
      if (from !== undefined && end <= from) continue;
      spans.push({ clip, track, at, end, trim, length, speed, facts });
    }
  }
  return spans;
}

function audibleParts(film, span, tracks) {
  const { clip, track, at, end, trim, speed, facts } = span;
  if (!facts.audio || track.muted) return [];
  if (clip.volume !== 0) return [[at, end]];
  if (clip.reverse) return [];
  const owner = clip.attrs?.[OWNER] ?? clip.id;
  // Auto Cut's sound and picture share a clock, even when either clip is trimmed.
  return tracks.flatMap((row) => {
    if (row.hidden || row.muted || row.attrs?.[OWNER] !== owner) return [];
    return row.clips.flatMap((audio) => {
      if (!audio.sound || audio.disabled || audio.volume === 0 || audio.src !== clip.src || film.clipSpeed(audio) !== speed) return [];
      const source = film.clipSpan(audio, facts.duration, audio.id);
      const audioAt = audio.at ?? 0;
      if (Math.abs(audioAt - at - (source.from - trim) / speed) > .001) return [];
      const start = Math.max(at, audioAt), stop = Math.min(end, audioAt + source.length);
      return start < stop ? [[start, stop]] : [];
    });
  });
}

function timedWords(transcript) {
  return (transcript?.lines ?? []).flatMap((line) => {
    const marks = line.marks ?? (/\s/.test(line.text) ? [] : [{ index: 0, startMs: line.startMs }]);
    return marks.map((mark, index) => {
      const next = marks[index + 1];
      return { text: line.text.slice(mark.index, next?.index).trim(), start: mark.startMs / 1000, end: (next?.startMs ?? line.endMs) / 1000 };
    });
  });
}

function placeWords(words, span, from, to) {
  const { clip, at, trim, length, speed } = span;
  const place = (time) => at + (clip.reverse ? trim + length - time : time - trim) / speed;
  return words.flatMap((word) => {
    const times = [place(word.start), place(word.end)].sort((a, b) => a - b);
    const start = Math.max(at, from, times[0]);
    const end = Math.min(span.end, to, times[1]);
    return start < end && word.text ? [{ text: word.text, start: round(start), end: round(end), clipId: clip.id, ...(clip.attrs?.[OWNER] ? { anchorId: clip.attrs[OWNER] } : {}) }] : [];
  });
}

export async function wordsForRange(root, input, current, signal) {
  const [from, to] = checkedRange(input);
  if (to - from > 300) throw new HttpError(400, 'Read up to five minutes of words at a time.');
  const film = await library('film');
  current ??= await film.readProjectFilm(root);
  if (!current.value) throw new HttpError(404, 'Open a film with a talking-head clip first.');
  const tracks = (current.doc ?? current.value).tracks;
  const spans = await pictureSpans(root, film, { tracks }, { ...input, from, to });
  const clips = tracks.flatMap((track) => track.clips);
  const cached = new Map();
  const vtt = new Map();
  const words = [];
  const gaps = [];
  for (const span of spans) {
    const { clip, at, trim, length, speed } = span;
    const audible = audibleParts(film, span, tracks).flatMap(([start, finish]) => {
      const first = Math.max(from, start), last = Math.min(to, finish);
      return first < last ? [[first, last]] : [];
    });
    if (!audible.length) continue;
    const place = (sourceWords) => audible.flatMap(([first, last]) => placeWords(sourceWords, span, first, last));
    const ownerId = clip.attrs?.[OWNER] ?? clip.id;
    const anchor = clips.find((item) => item.id === ownerId);
    if (!cached.has(ownerId)) cached.set(ownerId, anchor ? await readAutoCutState(root, anchor) : null);
    const saved = cached.get(ownerId);
    if (!vtt.has(clip.src)) vtt.set(clip.src, timedWords(await readTranscript(root, clip.src)));
    let placed = place(vtt.get(clip.src));
    if (!placed.length && saved?.original.src === clip.src && saved.analysis?.words?.length) {
      const offset = saved.original.time?.[0] ?? 0;
      const originalWords = saved.analysis.words.map((word) => ({ ...word, start: offset + word.start, end: offset + word.end }));
      placed = place(originalWords);
    }
    if (!placed.length && !saved?.analysis?.words && !clip.reverse && input.transcribe !== false) {
      const start = trim + (Math.min(...audible.map(([first]) => first)) - at) * speed;
      const duration = Math.min(trim + length, trim + (Math.max(...audible.map(([, last]) => last)) - at) * speed) - start;
      if (duration > 0.1) {
        const local = await withScratch(async (tmp) => {
          const speech = await readSpeech(readable(root, clip.src), start, duration, tmp, signal);
          return transcribe(speech.pcm, tmp, signal);
        });
        placed = place(local.map((word) => ({ ...word, start: start + word.start, end: start + word.end })));
      }
    }
    if (!placed.length) for (const [first, last] of audible) gaps.push({ clipId: clip.id, from: round(first), to: round(last) });
    words.push(...placed);
  }
  words.sort((a, b) => a.start - b.start || a.end - b.end);
  return { from, to, timebase: 'film seconds', words, gaps };
}
