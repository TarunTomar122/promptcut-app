/**
 * The video to edit like: a talking-head video or reel, fetched (a link, by yt-dlp: a light copy, 480p at most, its
 * first ten minutes, kept in the project's `.promptcut/cache/like-video/`) or read from the project, then studied.
 *
 * Measured: where its picture cuts (ffmpeg's scene detection) and how often; how tightly its talking is cut (the
 * pauses left between phrases, audio.mjs); whether music plays under the voice and how far under; how light, warm and
 * colourful its picture is. Seen by the person's own AI agent on two sheets of frames taken evenly through it: which
 * frames are the face, B-roll or a title card; its captions; whether the framing of the face changes between cuts
 * (punch-ins); its grade. Rules stand in for what the agent would see when none answers.
 */
import { localStyle } from '../visual.mjs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { HttpError, readable } from 'promptcut/plugin-server';
import { askAgent } from '../agent.mjs';
import { measure } from '../reel/clips.mjs';
import { ffmpegBytes, mediaFacts, readPcm, shrink, writeJpeg } from '../reel/media.mjs';
import { ensureYtDlp, freshYtDlp } from 'promptcut/kernel/yt-dlp';
import { isLink, sceneCuts, sheetOf } from '../reel/reference.mjs';
import { soundFacts, SR } from './audio.mjs';

export const CACHE = '.promptcut/cache/like-video';
/** How much of a long video is studied, in seconds. */
export const STUDIED = 600;
/** A video longer than this is fetched in part (its first STUDIED seconds); a shorter one whole, which is quicker. */
export const WHOLE = 1200;
const MOST_FRAMES = 96;
const PER_SHEET = 48;
const ACROSS = 8;
const CELL = 240;
const CLOSE = 480;
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;

export const LOOK_PRESETS = Object.freeze(['clean-natural', 'golden-room', 'teal-orange', 'portra-film', 'moody-night', 'bright-airy', 'seventies-faded', 'classic-chrome', 'none']);
export const CAPTION_STYLES = Object.freeze(['none', 'quiet', 'bold', 'boxed']);
const POSITIONS = ['bottom', 'middle', 'top'];

/** What went wrong with a download, said plainly: the site's own words only when they are not about yt-dlp's options. */
export function downloadTrouble(said) {
  const t = String(said).replace(/^ERROR:\s*/, '');
  const instead = 'Save the video and give its file instead.';
  if (/empty media|log(ged)?[- ]?in|sign in|cookies|private|not available|unavailable|removed|does not exist|404|confirm your age/i.test(t)) {
    return `Couldn't get that video: it may be private, deleted, or need a sign-in. ${instead}`;
  }
  if (/unsupported url|is not a valid url|no video formats/i.test(t)) return `That link isn't a video Promptcut can download. ${instead}`;
  if (/timed out|network|resolve|connection|getaddrinfo/i.test(t)) return `Couldn't reach the site to download the video. Check the connection, or ${instead.toLowerCase()}`;
  return `Couldn't download the video (${t.replace(/\s*See\s+https?:\S+.*$/s, '').slice(0, 160)}). ${instead}`;
}

/**
 * A tool run to its end in a process group of its own, its input closed: on a time limit or when stopped, the whole
 * group is ended (yt-dlp's own ffmpeg with it). Resolves with what it printed; rejects with `stderr` and `timedOut`.
 */
export function runTool(file, args, { signal, timeout = 600_000 } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let out = '', err = '', timedOut = false;
    const end = () => { try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* gone */ } };
    const timer = setTimeout(() => { timedOut = true; end(); }, timeout);
    const stop = () => end();
    signal?.addEventListener('abort', stop, { once: true });
    proc.stdout.on('data', (d) => { if (out.length < 4 << 20) out += d; });
    proc.stderr.on('data', (d) => { err = (err + d).slice(-20000); });
    proc.on('error', (error) => { clearTimeout(timer); signal?.removeEventListener('abort', stop); reject(error); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      if (code === 0 && !timedOut) resolve(out);
      else reject(Object.assign(new Error(timedOut ? 'timed out' : `exit ${code}`), { stderr: err, timedOut }));
    });
  });
}

/**
 * The video as a file on disk: a link downloaded once (kept by its address, with what the site says of it), or a file
 * of the project. Returns its path, its project path when it is in the project, its title, uploader and full length.
 */
export async function checkPicture(file, signal) {
  // Container metadata alone does not establish decoder compatibility.
  try {
    const bytes = await ffmpegBytes(['-i', file, '-map', '0:v:0', '-an', '-vf', 'scale=32:32',
      '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { signal });
    if (bytes.length !== 32 * 32 * 3) throw new Error('missing frame');
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new HttpError(422, 'The reference has no readable picture. An H.264 MP4 works best.');
  }
}

export async function fetchVideo(root, reference, { signal } = {}) {
  const ref = String(reference ?? '').trim();
  if (!ref) throw new HttpError(400, 'Give the video to edit like: a YouTube link or a video file of the project.');
  if (!isLink(ref)) {
    let file;
    try { file = readable(root, ref); } catch (error) { throw new HttpError(400, `${ref} is not a file of the project (${error.message}).`); }
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new HttpError(404, `There is no file ${ref} in the project.`);
    return { file, path: ref, url: null, title: basename(ref, extname(ref)), uploader: '', length: null };
  }
  const dir = join(root, CACHE, createHash('sha1').update(ref).digest('hex').slice(0, 12));
  await mkdir(dir, { recursive: true });
  const have = async () => (await readdir(dir).catch(() => [])).find((name) => /^ref\.(mp4|mkv|webm|mov)$/.test(name));
  let name = await have();
  if (!name) {
    /* the downloader: found, or Promptcut's own fetched on first need */
    const ytdlp = await ensureYtDlp().catch((error) => { throw new HttpError(424, `${error.message} Try again, or bring the video into the project and give its file.`); });
    const part = join(dir, 'part');
    await rm(part, { recursive: true, force: true });
    await mkdir(part, { recursive: true });
    const fetchVideo = async () => {
      /* what the site says of it first (its length): a long video is fetched in part, through ffmpeg, which the site
         serves slowly; a shorter one whole, by yt-dlp's own downloader */
      /* only the few facts used: the whole of what a site says of a long video (every format, every caption link) runs
         to many megabytes */
      const info = JSON.parse(await runTool(ytdlp, ['--no-playlist', '--skip-download', '--print', '%(.{id,title,uploader,channel,duration})j', '--', ref], { signal, timeout: 120_000 }));
      await writeFile(join(part, 'ref.info.json'), JSON.stringify({ id: info.id, title: info.title, uploader: info.uploader, channel: info.channel, duration: info.duration }));
      const long = Number(info.duration) > WHOLE;
      /* a light copy is enough to learn the edit from: 480p at most */
      await runTool(ytdlp, ['--no-playlist', '--no-progress', '-f', 'b[height<=480][vcodec^=avc]/bv[height<=480][vcodec^=avc]+ba/bv*[height<=480]+ba/b[height<=480]/wv*+ba/w', '--merge-output-format', 'mp4',
        ...(long ? ['--download-sections', `*0-${STUDIED}`] : []), '-o', join(part, 'ref.%(ext)s'), '--', ref], { signal, timeout: 900_000 });
    };
    try {
      /* sites change: a download that fails is tried once more with the downloader brought up to date */
      await fetchVideo().catch(async (error) => { if (!signal?.aborted && !error.timedOut && await freshYtDlp()) return fetchVideo(); throw error; });
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error.timedOut) throw new HttpError(504, 'Downloading the video took too long. Try again, or save the video and give its file instead.');
      const said = String(String(error.stderr ?? error.message).trim().split('\n').filter((l) => /ERROR/.test(l)).at(-1) ?? error.message);
      throw new HttpError(502, downloadTrouble(said));
    }
    for (const file of await readdir(part)) await rename(join(part, file), join(dir, file));
    await rm(part, { recursive: true, force: true });
    name = await have();
    if (!name) throw new HttpError(502, 'The video downloaded without a picture.');
  }
  let info = {};
  try { info = JSON.parse(await readFile(join(dir, 'ref.info.json'), 'utf8')); } catch { /* no info: fine */ }
  return { file: join(dir, name), path: null, url: ref, title: String(info.title ?? ''), uploader: String(info.uploader ?? info.channel ?? ''),
    length: Number(info.duration) || null };
}

/** Frames of `file` every `every` seconds from `every / 2`, `w` pixels wide, `count` of them, in one pass. */
async function framesEvery(file, every, count, w, facts, signal) {
  const h = Math.round((w * facts.h) / facts.w / 2) * 2;
  const bytes = await ffmpegBytes(['-ss', String(r3(every / 2)), '-i', file, '-an', '-vf', `fps=1/${r3(every)},scale=${w}:${h}`,
    '-frames:v', String(count), '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { signal });
  const size = w * h * 3;
  return Array.from({ length: Math.floor(bytes.length / size) }, (_, i) => ({ w, h, data: bytes.subarray(i * size, (i + 1) * size) }));
}

/**
 * Study the video (see the top of this file). `dir`: a scratch folder for its sheets. Returns its facts: length (all
 * of it and the part studied), shape, cuts, the frames' times and sheets, its picture's light, warmth and colour, and
 * its sound (audio.mjs).
 */
export async function studyVideo(file, dir, { signal } = {}) {
  const facts = await mediaFacts(file, signal);
  if (!facts.video) throw new HttpError(400, 'The video to edit like has no picture.');
  // A reel can reach this path when the clips or the reference contain speech.
  if (!(facts.duration > 1)) throw new HttpError(400, 'Choose a reference video longer than one second.');
  const seconds = Math.min(facts.duration, STUDIED);
  const pcmRead = facts.audio ? readPcm(file, { sr: SR, most: seconds, signal }) : Promise.resolve(null);
  pcmRead.catch(() => {});
  const cuts = (await sceneCuts(file, { signal })).filter((t) => t < seconds);
  // For short references spread the same ten samples used for a 20 s video over the available footage.
  const count = Math.min(MOST_FRAMES, Math.max(10, Math.floor(seconds / 2)));
  const every = seconds / count;
  const big = await framesEvery(file, every, count, CLOSE, facts, signal);
  if (!big.length) throw new HttpError(400, 'Couldn’t read frames from this reference. Try another video or re-export it as MP4.');
  const frames = big.map((f) => shrink(f, CELL));
  const times = frames.map((_, i) => r2(every / 2 + i * every));
  await mkdir(dir, { recursive: true });
  const sheets = [];
  for (let s = 0; s * PER_SHEET < frames.length; s++) {
    const sheet = sheetOf(frames.slice(s * PER_SHEET, (s + 1) * PER_SHEET), ACROSS, { first: s * PER_SHEET + 1 });
    const out = join(dir, `video-frames-${s + 1}.jpg`);
    await writeJpeg(sheet, out, signal);
    sheets.push({ file: out, from: s * PER_SHEET + 1, to: Math.min(frames.length, (s + 1) * PER_SHEET) });
  }
  /* six frames larger, to read its captions by: evenly through it, numbered as on the sheets */
  const closeAt = Array.from({ length: Math.min(6, big.length) }, (_, i) => Math.floor(((i + 0.5) * big.length) / Math.min(6, big.length)));
  const close = join(dir, 'video-close.jpg');
  await writeJpeg(sheetOf(closeAt.map((i) => big[i]), 3, { numbers: closeAt.map((i) => i + 1) }), close, signal);
  const look = measure(Buffer.concat(frames.map((f) => f.data)));
  const pcm = await pcmRead.catch(() => null);
  const sound = pcm?.length ? soundFacts(pcm) : { silent: true };
  const minutes = seconds / 60;
  return {
    duration: r3(facts.duration), seconds: r3(seconds), w: facts.w, h: facts.h, shape: facts.shape,
    cuts, cutsPerMinute: r2(cuts.length / minutes), every: r2(every), times,
    pictures: { sheets, close, closeAt: closeAt.map((i) => i + 1) },
    look, sound,
  };
}

/** What was measured, for a person or an agent to read. */
export function describeStudy(s, info = {}) {
  const m = s.sound;
  return [
    `Studied ${Math.round(s.seconds)} s${info.length && info.length > s.seconds + 5 ? ` of ${Math.round(info.length / 60)} min` : ''}, ${s.w}×${s.h} (${s.shape}).`,
    `Picture cuts: ${s.cuts.length} (${s.cutsPerMinute} a minute).`,
    m.silent ? 'No sound.' : `Pauses between phrases: median ${m.pause.median} s, 75 % under ${m.pause.p75} s (${m.pace} pace). ` +
      `Music under the voice: ${m.music.under ? `yes (the pauses ${Math.min(m.music.depth, m.music.bassDepth)} dB under the voice)` : 'no'}.`,
    `Picture: light ${s.look.light}, warmth ${s.look.warmth >= 0 ? '+' : ''}${s.look.warmth}, colour ${s.look.colour}.`,
    info.title ? `Posted as: ${info.title}${info.uploader ? ` by ${info.uploader}` : ''}.` : '',
  ].filter(Boolean).join('\n');
}

export function stylePrompt(study, info) {
  const n = study.times.length;
  return [
    'You are a video editor studying a reference video so a creator can edit their own recording in the same style.',
    'Describe only what the sample shows. Look at every picture named below (use the Read tool on',
    'each file) before answering.',
    '',
    ...study.pictures.sheets.map((s) => `${basename(s.file)}: frames ${s.from}–${s.to}, numbered in their corners, left to right, top to bottom.`),
    `The ${n} frames are taken every ${study.every} s through the video: frame k is at ${r2(study.every / 2)} + (k − 1) × ${study.every} s.`,
    `${basename(study.pictures.close)}: frames ${study.pictures.closeAt.join(', ')} larger, to read the words on screen.`,
    '',
    'WHAT WAS MEASURED:',
    describeStudy(study, info),
    '',
    'Answer:',
    `- frames: one letter for each of the ${n} frames, in order, no spaces: F when it shows the speaker talking to the`,
    '  camera (any framing, captions or not), B when it shows B-roll (other footage, a screen recording, a photo, a chart,',
    '  a meme, the speaker in another place not talking to the camera), T when it is a title or text card (words on a',
    '  plain background).',
    '- captions: the running captions of the speech (not titles, not labels). "style": "none" when there are none;',
    '  "quiet" for small plain subtitle lines; "bold" for big heavy words a few at a time, often one word highlighted;',
    '  "boxed" for words on a coloured or dark box. "position": "bottom", "middle" or "top".',
    '  Give "line" as the vertical centre of the speech from the top in percent, "color" as #rrggbb,',
    '  "font" as serif or sans and "height" as the letter height in percent of frame height.',
    '  For words appearing individually set captions.perWord to true. Give center in percent if off center.',
    '  Treat opening display type separately. If present give "opening" with its own line, font and color.',
    '  Only describe that treatment. Never transcribe a title or use it to locate speech later.',
    '- punchIns: true when the framing of the speaker changes between cuts (a closer and a wider shot alternating, or',
    '  zooming in on a line), false when the face is always framed the same.',
    `- look: "preset", the nearest grade of: ${LOOK_PRESETS.map((p) => `"${p}"`).join(', ')} ("none": natural camera colour,`,
    '  no visible grade); "warmth" 0 (neutral or cool) to 100 (strongly warm, orange).',
    '- titleCards: true when it cuts to text cards between parts, else false.',
    '- broll: one sentence on what the B-roll is (screen recordings, stock footage, memes, the speaker\'s own clips…).',
    '- summary: one sentence on the editing style.',
    '',
    'Answer with one JSON object only, no other text:',
    `{"frames":"${'F'.repeat(Math.min(6, n))}…","captions":{"style":"bold","position":"middle","line":56,"height":4,"color":"#ffffff","font":"sans"},"punchIns":true,`,
    ' "look":{"preset":"golden-room","warmth":40},"titleCards":false,"broll":"…","summary":"…"}',
  ].join('\n');
}

const text = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

function typeDetails(v) {
  return {
    ...(Number.isFinite(v.line) ? { line: Math.max(10, Math.min(90, Math.round(v.line))) } : {}),
    ...(/^#[a-f0-9]{6}$/i.test(v.color) ? { color: String(v.color) } : {}),
    ...(['serif', 'sans'].includes(v.font) ? { font: v.font } : {}),
  };
}

/**
 * The agent's answer checked: a JSON object whose frames are one F, B or T for each of the `count` frames, whose
 * captions, punch-ins, look and title cards are of their kinds; null otherwise (the next agent, or the rules).
 */
export function parseStyle(answer, count) {
  const json = String(answer ?? '').match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  let v;
  try { v = JSON.parse(json); } catch { return null; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const frames = typeof v.frames === 'string' ? v.frames.replace(/[\s,]+/g, '').toUpperCase() : '';
  if (frames.length !== count || !/^[FBT]+$/.test(frames)) return null;
  const captions = v.captions;
  if (!captions || typeof captions !== 'object' || !CAPTION_STYLES.includes(captions.style)) return null;
  if (typeof v.punchIns !== 'boolean' || typeof v.titleCards !== 'boolean') return null;
  if (!v.look || typeof v.look !== 'object' || !LOOK_PRESETS.includes(v.look.preset)) return null;
  const warmth = Number(v.look.warmth);
  if (!Number.isFinite(warmth)) return null;
  return {
    frames,
    captions: { style: captions.style, position: POSITIONS.includes(captions.position) ? captions.position : 'bottom',
      ...(captions.perWord === true ? { perWord: true } : {}),
      ...(Number.isFinite(captions.center) ? { center: Math.max(25, Math.min(75, captions.center)) } : {}),
      ...typeDetails(captions), ...(Number.isFinite(captions.height) ? { height: Math.max(2.5, Math.min(6, captions.height)) } : {}),
      ...(Number.isFinite(v.opening?.line) ? { opening: typeDetails(v.opening) } : {}) },
    punchIns: v.punchIns,
    look: { preset: v.look.preset, warmth: Math.round(Math.max(0, Math.min(100, warmth))) },
    titleCards: v.titleCards,
    broll: text(v.broll, 240),
    summary: text(v.summary, 240),
  };
}

/** The look from the picture's measures alone: a warm picture the golden room, a muted one classic chrome, else by its light. */
export function lookByRules({ light, warmth, colour }) {
  const warm = Math.round(Math.max(0, Math.min(100, (warmth + 0.02) * 500)));
  if (colour < 0.08) return { preset: 'classic-chrome', warmth: 0 };
  if (warmth >= 0.06) return { preset: 'golden-room', warmth: warm };
  if (light >= 0.5) return { preset: 'bright-airy', warmth: warm };
  if (light <= 0.3) return { preset: 'moody-night', warmth: warm };
  return { preset: 'clean-natural', warmth: warm };
}

/** What the rules say when no agent sees the frames: no frames read, quiet captions, no punch-ins, the measured look. */
export function styleByRules(study) {
  return { frames: null, captions: { style: 'quiet', position: 'bottom' }, punchIns: false, look: lookByRules(study.look),
    titleCards: false, broll: '', summary: '' };
}

/** The video's style: the agent's, from its frames; else the rules' (with why no agent answered). */
export async function askStyle(study, info, { signal, ask = askAgent } = {}) {
  const images = [...study.pictures.sheets.map((s) => s.file), study.pictures.close];
  const answer = await ask(stylePrompt(study, info), (t) => parseStyle(t, study.times.length), { signal, images });
  if (answer.value) {
    const style = answer.value;
    // Keep agent decisions, filling in a missing placement from the picture.
    if (style.captions.style !== 'none' && !Number.isFinite(style.captions.line)) {
      const measured = await localStyle(study, style, signal);
      if (measured?.captions.line) style.captions = { ...measured.captions, ...style.captions, line: measured.captions.line };
    }
    return { style, by: answer.by };
  }
  const basic = styleByRules(study);
  const local = await localStyle(study, basic, signal);
  return { style: local ?? basic, by: local ? 'local' : 'rules', why: answer.why };
}

/**
 * The cuts that fall inside the talking: a cut between two sampled frames that both show the face (F), as a rate
 * a minute of the face. Null without frames.
 */
export function talkingCuts(cuts, frames, every) {
  if (!frames) return null;
  /* frame k (from 0) is at every / 2 + k × every: the frames either side of a cut at t */
  const inside = cuts.filter((t) => {
    const k = Math.floor(t / every - 0.5);
    return frames[k] === 'F' && frames[k + 1] === 'F';
  });
  const faceMinutes = ([...frames].filter((f) => f === 'F').length * every) / 60;
  return faceMinutes > 0.2 ? r2(inside.length / faceMinutes) : null;
}

/**
 * The recipe: what the edit will copy, from the measures and the style seen. `pace` from the pauses; `broll` the share
 * of frames that are not the face (null when no agent read them); captions, punch-ins, look and title cards as seen;
 * `music` as heard.
 */
export function recipeOf(study, style) {
  const frames = style.frames;
  const share = (letter) => (frames ? r2([...frames].filter((f) => f === letter).length / frames.length) : null);
  const sound = study.sound;
  return {
    pace: sound.silent ? 'natural' : sound.pace,
    pauses: sound.silent ? null : sound.pause,
    cutsPerMinute: study.cutsPerMinute,
    talkingCutsPerMinute: talkingCuts(study.cuts, frames, study.every),
    broll: { share: frames ? r2((share('B') ?? 0) + (share('T') ?? 0)) : (style.screenShare ? r2(style.screenShare) : null), cards: share('T') },
    captions: style.captions,
    music: sound.silent ? { under: false } : { under: sound.music.under, ...(sound.music.under ? { level: sound.music.level } : {}),
      depth: Math.min(sound.music.depth, sound.music.bassDepth) },
    punchIns: style.punchIns,
    look: style.look,
    titleCards: style.titleCards,
    ...(style.broll ? { brollKind: style.broll } : {}),
    ...(style.summary ? { summary: style.summary } : {}),
  };
}
