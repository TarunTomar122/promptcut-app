import { nativeWhisper, whisperPcm } from 'promptcut/kernel/whisper-cli';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { ffmpeg, sourceAudioClock } from 'promptcut/kernel/media-tools';
import localProvider, { localSpeech } from 'promptcut/kernel/server/providers/local';
import { measureSpeech, round, spanIndex, wordKey } from './planner.mjs';

const exec = promisify(execFile);
export const SAMPLE_RATE = 16_000;
export const JOIN_FADE = 0.015;
const DISFLUENT_PROMPT = 'Um, so, uh, I, like, ah, hmm. Well, um, I, I mean, uh, okay.';

export async function withScratch(run) {
  const tmp = await mkdtemp(join(tmpdir(), 'promptcut-autocut-'));
  try { return await run(tmp); }
  finally { await rm(tmp, { recursive: true, force: true }); }
}

export async function probeVideo(file, signal) {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_entries',
    'format=duration,start_time:stream=codec_type,width,height,duration:stream_side_data=rotation', '-of', 'json', '-i', file], { signal });
  const { streams, format } = JSON.parse(stdout);
  const video = streams.find((stream) => stream.codec_type === 'video' && stream.width && stream.height);
  if (!video) throw new Error('Auto Cut needs a video clip.');
  const rotate = video.side_data_list?.some((item) => Math.abs(item.rotation) % 180 === 90);
  const duration = Number(video.duration ?? format.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('The source video has no usable duration.');
  return { duration, start: Number(format.start_time) || 0, w: rotate ? video.height : video.width,
    h: rotate ? video.width : video.height, audio: streams.some((stream) => stream.codec_type === 'audio') };
}

export async function frameTimes(file, from, duration, origin, signal) {
  // Packet PTS are the display times of source frames, even when packets arrive out of order.
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-read_intervals',
    `${Math.max(0, from + origin)}%${from + origin + duration + 2}`,
    '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', '-i', file], { signal, maxBuffer: 32 << 20 });
  const abs = stdout.split('\n').map((line) => Number.parseFloat(line)).filter(Number.isFinite);
  if (!abs.length) throw new Error('Could not read source frame timestamps.');
  return [...new Set([0, duration, ...abs.map((t) => round(t - origin) - from).map(round).filter((t) => t > 0 && t < duration)])]
    .sort((a, b) => a - b);
}

export async function readSpeech(file, from, duration, tmp, signal) {
  const path = join(tmp, 'source.pcm');
  await ffmpeg(['-ss', String(from), '-i', file, '-map', '0:a:0', '-vn', '-ac', '1',
    '-af', `${sourceAudioClock(SAMPLE_RATE)},apad`, '-t', String(duration), '-f', 's16le', path],
  { signal, idleTimeoutMs: 60_000, what: 'reading speech for Auto Cut' }).done;
  const bytes = await readFile(path);
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
  return { pcm, ...measureSpeech(pcm) };
}

export { whisperWords } from 'promptcut/kernel/whisper-cli';

/**
 * Which speech model `hear` would use now, as a short name for cache keys: the native model's path and its file facts
 * (a model swapped in at the same path counts as another), else the Studio model's id. Nothing is read, hashed or loaded.
 */
export async function speechModelKey() {
  const cli = await nativeWhisper();
  if (cli) {
    const info = await stat(cli.model, { bigint: true }).catch(() => null);
    // Project caches may travel with the footage. Keep the local model path private.
    return 'native:' + createHash('sha256').update(['language-auto-v1', resolve(cli.model), info?.dev, info?.ino, info?.size, info?.mtimeNs].join(':')).digest('hex');
  }
  let id;
  try { id = (localProvider.models?.asr ?? []).filter((m) => m.id !== 'whisper-cli').at(-1)?.id; } catch { /* no Studio models */ }
  return 'local:' + (id ?? 'none');
}

/** The first piece heard, and then each, in seconds (about: each ends in the quiet nearest). */
const FIRST_PIECE = 60;
const PIECE = 180;

/**
 * Where a take is split to be heard in pieces: the first about a minute (its cut can show soon), the rest about
 * PIECE seconds each, every split in the middle of the quiet stretch nearest its mark (never inside a word), else
 * at the mark. A take not much longer than the first piece is one piece.
 */
export function pieceEdges(duration, quiet = [], { first = FIRST_PIECE, each = PIECE } = {}) {
  const edges = [0];
  let mark = first;
  while (duration - mark > first / 2) {
    const near = quiet.map(([a, b]) => (a + b) / 2).filter((t) => t > edges.at(-1) + 10 && Math.abs(t - mark) <= 20)
      .sort((p, q) => Math.abs(p - mark) - Math.abs(q - mark))[0];
    edges.push(round(near ?? mark));
    mark = edges.at(-1) + each;
  }
  edges.push(round(duration));
  return edges.slice(1).map((b, i) => [edges[i], b]);
}

/**
 * The words already heard, by the audio itself: the speech mode (model, fillers kept, quick search) and a hash of the
 * exact samples given to the model. The same samples heard the same way give the same words, whoever asks (Auto Cut,
 * captions on the same stretch, the joins verify listens to, a hole listened to again): heard once. Any change to the
 * audio, the model or its file, or the mode is another name, so nothing stale is reused.
 */
const heardPieces = new Map();
const HEARD_LIMIT = 400;
let keptSeq = 0;

export function heardId(mode, pcm) {
  return createHash('sha256').update(`heard-v1\0${SAMPLE_RATE}\0${mode}\0`)
    .update(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)).digest('hex');
}

/** Words of `pcm` as `hear` gives them (timed from its start), from memory, then `keep`, else heard and kept in both. */
async function hearOnce(pcm, tmp, signal, mode, keep, preserveFillers, quick) {
  const id = heardId(mode, pcm);
  const file = keep ? join(keep, `${id.slice(0, 40)}.json`) : null;
  let got = heardPieces.get(id);
  if (!got && file) {
    /* a file cut short (a crash mid-write), damaged or foreign is not trusted: the piece is heard again */
    got = await readFile(file, 'utf8').then((t) => {
      const kept = JSON.parse(t);
      return kept?.id === id && Array.isArray(kept.words)
        && kept.words.every((w) => w && Number.isFinite(w.start) && Number.isFinite(w.end)) ? kept.words : null;
    }).catch(() => null);
  }
  if (!got) {
    got = await hear(pcm, tmp, signal, preserveFillers, quick);
    /* written whole, then renamed into place: a reader never sees half a file */
    const part = `${file}.${process.pid}-${++keptSeq}.part`;
    if (file) mkdir(keep, { recursive: true }).then(() => writeFile(part, JSON.stringify({ id, words: got }))).then(() => rename(part, file))
      .catch(() => rm(part, { force: true }).catch(() => {}));
  }
  heardPieces.delete(id);
  heardPieces.set(id, got);
  if (heardPieces.size > HEARD_LIMIT) heardPieces.delete(heardPieces.keys().next().value);
  return got.map((w) => ({ ...w }));
}

/**
 * The take's words, heard a piece at a time (`pieceEdges` over its `quiet`): `onPiece({ heard, length, words })` after
 * each, with the seconds heard so far and every word so far. A piece heard before (the same samples, the same way) is
 * not heard again (`heardPieces`); `keep`, a folder of the project, keeps them past a restart. `key` is accepted for
 * older callers and no longer needed: the audio names itself.
 */
export async function transcribe(pcm, tmp, signal, { preserveFillers = true, quick = false, quiet = [], key = null, keep = null, onPiece = () => {} } = {}) {
  const duration = pcm.length / SAMPLE_RATE;
  const pieces = pieceEdges(duration, quiet);
  // An English-only transcript, filler-preserving cut and clean dialogue map
  // are not interchangeable, even when they came from the same source.
  const mode = [await speechModelKey(), preserveFillers, quick].join(':');
  const words = [];
  /* each piece's `onPiece` runs while the next piece is heard, one after another; a failed one stops the run as soon
     as it is seen, and a run that stops waits for the one still going (its draft never lands after the put-back) */
  let pieceTask = Promise.resolve();
  let pieceFailed = null;
  try {
    for (let idx = 0; idx < pieces.length; idx++) {
      const [a, b] = pieces[idx];
      signal?.throwIfAborted();
      if (pieceFailed) throw pieceFailed.error;
      const part = pcm.subarray(Math.round(a * SAMPLE_RATE), Math.round(b * SAMPLE_RATE));
      const got = (await hearOnce(part, tmp, signal, mode, keep, preserveFillers, quick))
        .map((w) => ({ ...w, start: w.start + a, end: w.end + a })).filter((w) => w.start < b);
      words.push(...got);
      const snapshot = words.slice();
      const heard = round(b);
      const length = round(duration);
      pieceTask = pieceTask.then(() => (signal?.aborted || pieceFailed ? undefined : onPiece({ heard, length, words: snapshot })))
        .catch((error) => { pieceFailed ??= { error }; });
    }
  } catch (error) {
    await pieceTask;
    throw error;
  }
  await pieceTask;
  if (pieceFailed) throw pieceFailed.error;
  return words.filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.start < duration)
    .map((w) => ({ ...w, start: round(Math.max(0, w.start)), end: round(Math.min(duration, Math.max(w.start, w.end))) }))
    .sort((a, b) => a.start - b.start);
}

let asrSeq = 0;

/** One stretch of speech heard: its words, timed from its own start (`quick`: a greedy search, not a beam of five). */
async function hear(pcm, tmp, signal, preserveFillers, quick = false) {
  const duration = pcm.length / SAMPLE_RATE;
  const path = join(tmp, `asr-${++asrSeq}`);
  const cli = await nativeWhisper();
  let words;
  if (cli) {
    // The shipped multilingual model otherwise assumes English. That can translate
    // the recording, changing meaning and the words the editor can select.
    const detectLanguage = /large-v3-turbo/i.test(cli.model);
    words = await whisperPcm(cli, pcm, path, signal, { prompt: preserveFillers ? DISFLUENT_PROMPT : '', quick, detectLanguage });
  } else {
    const floats = Float32Array.from(pcm, (sample) => sample / 32768);
    await writeFile(path + '.f32', Buffer.from(floats.buffer));
    const time = AbortSignal.timeout(600_000);
    const output = await localSpeech(path + '.f32', signal ? AbortSignal.any([signal, time]) : time, undefined, preserveFillers ? DISFLUENT_PROMPT : undefined);
    words = output.words.map(({ token, start, end }) => ({ text: token, start, end }));
  }
  if (words.length && !words.some((word) => word.end > word.start)) throw new Error('The local transcript has no word timings.');
  return words.filter((w) => wordKey(w.text) && Number.isFinite(w.start) && Number.isFinite(w.end) && w.start < duration);
}

/**
 * Stretches of sound the transcript has no words for, in seconds: Whisper skips a take said again almost word for
 * word, and an unheard take can be neither compared nor cut. Breaths and clicks are too short to count.
 */
export function untranscribed(words, quiet, duration, { min = 0.9, join = 0.6 } = {}) {
  const voiced = [];
  let at = 0;
  for (const [a, b] of quiet) {
    if (a > at) voiced.push([at, a]);
    at = Math.max(at, b);
  }
  if (at < duration) voiced.push([at, duration]);
  /* the words in order of their starts (as transcribe gives them), each padded, the padding of overlapping ones joined:
     a sweep then cuts each voiced stretch where the old cut of it word by word did; a word not timed, or padded to end
     before it starts, falls back to that */
  if (!words.every((w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end + 0.3 >= w.start - 0.3)) {
    return untranscribedEach(words, voiced, join, min);
  }
  const byStart = words.every((w, i) => !i || words[i - 1].start <= w.start) ? words : words.slice().sort((p, q) => p.start - q.start);
  const spoken = [];
  for (const w of byStart) {
    const x = w.start - 0.3, y = w.end + 0.3;
    const last = spoken.at(-1);
    if (last && x <= last[1]) last[1] = Math.max(last[1], y);
    else spoken.push([x, y]);
  }
  const index = spanIndex(words);
  const holes = [];
  let si = 0;
  for (const [a, b] of voiced) {
    while (si < spoken.length && spoken[si][1] <= a) si++;
    /* a stretch no word reaches is whole, however short; one a word reaches keeps only its pieces longer than 0.05 s */
    const pieces = [];
    let cur = a, touched = false;
    for (let k = si; k < spoken.length && spoken[k][0] < b; k++) {
      touched = true;
      const [x, y] = spoken[k];
      if (x - cur > 0.05) pieces.push([cur, x]);
      cur = Math.max(cur, y);
    }
    if (!touched) pieces.push([a, b]);
    else if (b - cur > 0.05) pieces.push([cur, b]);
    for (const piece of pieces) {
      const last = holes.at(-1);
      if (last && piece[0] - last.end < join && !index.near(last.end, piece[0]).some((k) => words[k].start < piece[0] && words[k].end > last.end)) {
        last.end = piece[1];
        last.voiced += piece[1] - piece[0];
      } else holes.push({ start: piece[0], end: piece[1], voiced: piece[1] - piece[0] });
    }
  }
  return holes.filter((hole) => hole.voiced >= min).map(({ start, end }) => [round(start), round(end)]);
}

/** untranscribed as it was first written, word by word: for words whose times are not all numbers. */
function untranscribedEach(words, voiced, join, min) {
  const spoken = words.map((w) => [w.start - 0.3, w.end + 0.3]);
  const holes = [];
  for (const [a, b] of voiced) {
    let pieces = [[a, b]];
    for (const [x, y] of spoken) {
      if (y <= a || x >= b) continue;
      pieces = pieces.flatMap(([p, q]) => (y <= p || x >= q ? [[p, q]] : [[p, x], [y, q]].filter(([u, v]) => v - u > 0.05)));
    }
    for (const piece of pieces) {
      const last = holes.at(-1);
      if (last && piece[0] - last.end < join && !words.some((w) => w.start < piece[0] && w.end > last.end)) {
        last.end = piece[1];
        last.voiced += piece[1] - piece[0];
      } else holes.push({ start: piece[0], end: piece[1], voiced: piece[1] - piece[0] });
    }
  }
  return holes.filter((hole) => hole.voiced >= min).map(({ start, end }) => [round(start), round(end)]);
}

/** The transcript with the speech it skipped (see `untranscribed`) transcribed on its own and put in place. */
export async function recoverSkipped(pcm, words, quiet, tmp, signal, listen = transcribe) {
  const duration = pcm.length / SAMPLE_RATE;
  const holes = untranscribed(words, quiet, duration).slice(0, 24);
  if (!holes.length) return words;
  /* each hole heard on its own, as before: heard together, Whisper times the words across the joins differently and
     passes over short bursts it finds alone. Only the check against the words already there is faster (spanIndex) */
  const index = spanIndex(words);
  const overlapsExisting = (start, end) => index.near(start + 0.05, end - 0.05)
    .some((k) => words[k].end > start + 0.05 && words[k].start < end - 0.05);
  const found = [];
  for (const [a, b] of holes) {
    const from = Math.max(0, a - 0.2);
    const to = Math.min(duration, b + 0.2);
    let heard;
    try {
      heard = await listen(pcm.subarray(Math.round(from * SAMPLE_RATE), Math.round(to * SAMPLE_RATE)), tmp, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      continue;
    }
    for (const w of heard) {
      const start = round(w.start + from), end = round(w.end + from);
      const mid = (start + end) / 2;
      if (mid < a - 0.1 || mid > b + 0.1 || overlapsExisting(start, end)) continue;
      found.push({ ...w, start, end });
    }
  }
  return found.length ? [...words, ...found].sort((x, y) => x.start - y.start) : words;
}

/** Reconstruct the edited mono audio with the same kept ranges and linear join fades as the timeline. */
export function spliceSpeech(pcm, plan, outer = [0, 0]) {
  const sample = (seconds) => Math.round(seconds * SAMPLE_RATE);
  const out = new Int16Array(plan.kept.reduce((sum, span) => sum + sample(span.end) - sample(span.start), 0));
  let at = 0;
  for (const { start, end } of plan.kept) {
    const slice = pcm.subarray(sample(start), sample(end));
    out.set(slice, at);
    const [rise, fall] = joinFades({ start, end }, plan.duration_before, outer).map(sample);
    for (let i = 0; i < rise; i++) out[at + i] *= i / rise;
    for (let i = 0; i < fall; i++) out[at + slice.length - 1 - i] *= i / fall;
    at += slice.length;
  }
  return out;
}

/** Fit both fades in integer milliseconds, as film.html represents them. */
export function fitFades([rise, fall], length) {
  const limit = Math.round(length * 1000);
  const total = rise + fall;
  if (!total) return [0, 0];
  const ms = Math.min(limit, Math.round(total * 1000));
  const first = Math.round(ms * rise / total);
  return [first / 1000, (ms - first) / 1000];
}

export function joinFades({ start, end }, duration, outer) {
  return fitFades([start > 0 ? JOIN_FADE : outer[0], end < duration ? JOIN_FADE : outer[1]], end - start);
}
