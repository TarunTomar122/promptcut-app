import { nativeWhisper } from 'promptcut/kernel/whisper-cli';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ffmpeg, sourceAudioClock } from 'promptcut/kernel/media-tools';
import { localSpeech } from 'promptcut/kernel/server/providers/local';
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

export async function probeVideo(file) {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_entries',
    'format=duration,start_time:stream=codec_type,width,height,duration:stream_side_data=rotation', '-of', 'json', '-i', file]);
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

/** Group Whisper's token fragments and use attention timing when the native model supplies it. */
export function whisperWords(result) {
  const words = [];
  for (const segment of result.transcription ?? []) {
    let word = null;
    for (const { text, offsets, t_dtw: dtw, t_dtw_start: dtwStart } of segment.tokens ?? []) {
      if (/^\s*(\[_|<\|)/.test(text)) continue;
      const anchor = dtw >= 0 ? dtw / 100 : null;
      const begin = dtwStart >= 0 ? dtwStart / 100 : null;
      const start = Number.isFinite(offsets?.from) ? offsets.from / 1000 : anchor;
      const end = Number.isFinite(offsets?.to) ? offsets.to / 1000 : anchor;
      if (start == null || end == null) continue;
      if ((/^\s/.test(text) && wordKey(text)) || !word) {
        word = { text: text.trim(), start, end, first: anchor, last: anchor, begin };
        words.push(word);
      } else {
        word.text += text.trim();
        word.end = Math.max(word.end, end);
        if (anchor !== null && wordKey(text)) word.last = anchor;
      }
    }
  }
  return words.map(({ text, start, end, first, last, begin }, i) => {
    if (first == null || last < first) return { text, start, end };
    if (begin != null && begin <= last) return { text, start: begin, end: last };
    // Older whisper-cli reports one attention anchor per token. Bound its looser token offsets by neighboring anchors.
    const previous = words[i - 1]?.last;
    const next = words[i + 1]?.first;
    const left = previous != null && previous < first ? (first + previous) / 2 : first - 0.3;
    const right = next != null && next > last ? (next + last) / 2 : last + 0.22;
    return { text, start: Math.max(left, first - 0.3, Math.min(start, first - 0.03)),
      end: Math.min(right, last + 0.22, Math.max(end, last + 0.035)) };
  });
}

function wav(pcm) {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(data.length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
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

/** The words heard in each piece already, by the take and the piece: a run stopped and begun again hears only the rest. */
const heardPieces = new Map();

/**
 * The take's words, heard a piece at a time (`pieceEdges` over its `quiet`): `onPiece({ heard, length, words })` after
 * each, with the seconds heard so far and every word so far. `key` names the take for `heardPieces` (and the files in
 * `keep`, when given).
 */
export async function transcribe(pcm, tmp, signal, { preserveFillers = true, quick = false, quiet = [], key = null, keep = null, onPiece = () => {} } = {}) {
  const duration = pcm.length / SAMPLE_RATE;
  const pieces = pieceEdges(duration, quiet);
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
      const id = key ? `${key}:${a}:${b}` : null;
      /* kept in memory, and in `keep` (a folder of the project) so a stopped edit picks up after a restart too */
      const file = id && keep ? join(keep, `${createHash('sha1').update(id).digest('hex').slice(0, 20)}.json`) : null;
      let got = id ? heardPieces.get(id) ?? (file ? await readFile(file, 'utf8').then((t) => JSON.parse(t).words, () => null) : null) : null;
      if (!got) {
        const part = pcm.subarray(Math.round(a * SAMPLE_RATE), Math.round(b * SAMPLE_RATE));
        got = (await hear(part, tmp, signal, preserveFillers, quick)).map((w) => ({ ...w, start: w.start + a, end: w.end + a }))
          .filter((w) => w.start < b);
        if (file) mkdir(keep, { recursive: true }).then(() => writeFile(file, JSON.stringify({ id, words: got }))).catch(() => {});
        if (id) {
          heardPieces.set(id, got);
          if (heardPieces.size > 400) heardPieces.delete(heardPieces.keys().next().value);
        }
      }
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
    await rm(path + '.json', { force: true });
    await writeFile(path + '.wav', wav(pcm));
    const { command, model } = cli;
    const args = ['-m', model, '-f', path + '.wav', '-ojf', '-of', path, '-np'];
    // Flash attention hides the attention weights needed for token alignment.
    if (/large-v3-turbo/i.test(model)) args.push('-dtw', 'large.v3.turbo', '-nfa');
    // The CLI uses its English model setting by default. Preserve disfluencies in the raw transcript.
    if (preserveFillers) args.push('--prompt', DISFLUENT_PROMPT, '--carry-initial-prompt');
    if (quick) args.push('-bs', '1');
    const run = () => exec(command, args, { signal, timeout: 600_000, killSignal: 'SIGKILL', maxBuffer: 16 << 20 });
    try {
      await run();
    } catch (error) {
      if (signal?.aborted || error.signal !== 'SIGABRT' || !args.includes('-dtw')) throw error;
      // A very short final attention window can abort DTW's median filter.
      const padded = new Int16Array(pcm.length + SAMPLE_RATE);
      padded.set(pcm);
      await writeFile(path + '.wav', wav(padded));
      await run();
    }
    words = whisperWords(JSON.parse(await readFile(path + '.json', 'utf8')));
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
