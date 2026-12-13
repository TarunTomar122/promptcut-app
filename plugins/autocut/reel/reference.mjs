/**
 * The inspiration reel: fetched (a link, by yt-dlp, into the project's `.promptcut/cache/reel/`) or read from the
 * project, then studied. Its picture: length, shape, where it cuts (ffmpeg's scene detection), how long its shots are
 * and whether it opens on a burst of very short cuts. Its sound: music or speech, the song's tempo and beat grid, and
 * the sharp hits of its first seconds (dsp.mjs), so the new reel's flashes cut where its clicks are. Its song is kept
 * only when requested. A contact sheet of its shots goes to the person's own AI agent, which
 * answers its style as a recipe: the title's and labels' pattern, the ending, the grade's warmth, the pacing.
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { promisify } from 'node:util';
import { HttpError, readable } from 'promptcut/plugin-server';
import { ensureYtDlp, freshYtDlp } from 'promptcut/kernel/yt-dlp';
import { envelope } from './same-recording.mjs';
import { measure } from './clips.mjs';
import { musicProfile } from '../like-video/music-match.mjs';
import { readSheet, reelBands } from '../visual.mjs';
import { askAgent } from '../agent.mjs';
import { beatTimes, burstsOf, estimateTempo, fitBeatGrid, flashCuts, sharpOnsets, shotStats, soundKind, spectralFlux } from './dsp.mjs';
import { ffmpegBytes, ffmpegRun, label, mediaFacts, paste, picture, readPcm, shrink, writeJpeg } from './media.mjs';

const exec = promisify(execFile);
const SR = 22050;
export const CACHE = '.promptcut/cache/reel';
const r3 = (t) => Math.round(t * 1000) / 1000;

/** Whether `reference` is a link (http or https). */
export const isLink = (reference) => /^https?:\/\/\S+$/i.test(String(reference ?? '').trim());

/**
 * The reference as a file on disk: a link downloaded once (kept by its address in the project's cache, with what the
 * site says of it), or a file of the project. Returns its path, the project path when it is in the project, and its
 * title, description and id when the site gave them.
 */
export async function getReference(root, reference, { signal } = {}) {
  const ref = String(reference ?? '').trim();
  if (!ref) throw new HttpError(400, 'Give the inspiration reel: a link or a file of the project.');
  if (!isLink(ref)) {
    let file;
    try { file = readable(root, ref); } catch (error) { throw new HttpError(400, `The reference ${ref} is not a file of the project (${error.message}).`); }
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new HttpError(404, `There is no file ${ref} in the project.`);
    /* its song is kept under a name of this file as it is now: another file of the same name, or this one changed, is another song */
    const version = createHash('sha1').update(`${ref}\0${info.size}\0${info.mtimeMs}`).digest('hex').slice(0, 8);
    return { file, path: ref, url: null, title: basename(ref, extname(ref)), description: '', id: `${basename(ref, extname(ref))}-${version}` };
  }
  const dir = join(root, CACHE, createHash('sha1').update(ref).digest('hex').slice(0, 12));
  await mkdir(dir, { recursive: true });
  const have = async () => (await readdir(dir).catch(() => [])).find((name) => /^ref\.(mp4|mkv|webm|mov)$/.test(name));
  let name = await have();
  if (!name) {
    /* the downloader: found, or Promptcut's own fetched on first need */
    const ytdlp = await ensureYtDlp().catch((error) => { throw new HttpError(424, `${error.message} Try again, or bring the reel into the project and give its file.`); });
    const part = join(dir, 'part');
    await rm(part, { recursive: true, force: true });
    await mkdir(part, { recursive: true });
    const fetchReel = () => exec(ytdlp, ['--no-playlist', '--no-progress', '-f', 'bv*[height<=2560]+ba/b', '--merge-output-format', 'mp4', '--write-info-json',
      '-o', join(part, 'ref.%(ext)s'), ref], { signal, timeout: 300_000, maxBuffer: 8 << 20 });
    try {
      /* sites change: a download that fails is tried once more with the downloader brought up to date */
      await fetchReel().catch(async (error) => { if (!signal?.aborted && await freshYtDlp()) return fetchReel(); throw error; });
    } catch (error) {
      if (signal?.aborted) throw error;
      const said = String(String(error.stderr ?? error.message).trim().split('\n').filter((l) => /ERROR/.test(l)).at(-1) ?? error.message);
      throw new HttpError(502, downloadProblem(said));
    }
    for (const file of await readdir(part)) await rename(join(part, file), join(dir, file));
    await rm(part, { recursive: true, force: true });
    name = await have();
    if (!name) throw new HttpError(502, 'The reel downloaded without a video.');
  }
  let info = {};
  try { info = JSON.parse(await readFile(join(dir, 'ref.info.json'), 'utf8')); } catch { /* no info: fine */ }
  return { file: join(dir, name), path: null, url: ref, title: String(info.title ?? ''), description: String(info.description ?? '').slice(0, 1500),
    id: String(info.id ?? createHash('sha1').update(ref).digest('hex').slice(0, 10)), uploader: String(info.uploader ?? '') };
}

/** What went wrong with a download, said plainly: the site's own words only when they are not about yt-dlp's options. */
export function downloadProblem(said) {
  const t = String(said).replace(/^ERROR:\s*/, '');
  const instead = 'Save the video and give its file instead.';
  if (/empty media|log(ged)?[- ]?in|cookies|private|not available|unavailable|removed|does not exist|404/i.test(t)) {
    return `Couldn't get that reel: it may be private, deleted, or need a sign-in. ${instead}`;
  }
  if (/unsupported url/i.test(t)) return `That link isn't a video Promptcut can download. ${instead}`;
  if (/timed out|network|resolve|connection/i.test(t)) return `Couldn't reach the site to download the reel. Check the connection, or ${instead.toLowerCase()}`;
  return `Couldn't download the reel (${t.replace(/\s*See\s+https?:\S+.*$/s, '').slice(0, 160)}). ${instead}`;
}

/** Where the picture cuts: ffmpeg's scene score above `threshold` on a small copy of each frame. */
export async function sceneCuts(file, { threshold = 0.3, signal } = {}) {
  const out = await ffmpegBytes(['-i', file, '-an', '-vf', `scale=144:-2,select='gt(scene,${threshold})',metadata=print:file=-`, '-f', 'null', '-'], { signal, max: 16 << 20 });
  return parseSceneLog(out.toString());
}

/** The times of ffmpeg's `metadata=print` log of selected frames. */
export function parseSceneLog(text) {
  const out = [];
  for (const m of String(text).matchAll(/pts_time:([\d.]+)/g)) out.push(r3(Number(m[1])));
  return [...new Set(out)].sort((a, b) => a - b);
}

/**
 * Frames of `file` at `times` (each the first frame at or after it), `w` pixels wide, in one pass: raw pictures.
 */
async function framesAt(file, times, w, facts, signal) {
  const h = Math.round((w * facts.h) / facts.w / 2) * 2;
  const step = 1 / facts.fps;
  const keep = [...new Set(times.map((t) => Math.max(0, Math.floor(t / step + 1e-6) * step)))].sort((a, b) => a - b);
  const pick = keep.map((t) => `between(t,${(t - step * 0.01).toFixed(4)},${(t + step * 0.99).toFixed(4)})`).join('+');
  const bytes = await ffmpegBytes(['-i', file, '-an', '-vf', `select='${pick}',scale=${w}:${h}`, '-fps_mode', 'vfr', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { signal });
  const size = w * h * 3;
  return Array.from({ length: Math.floor(bytes.length / size) }, (_, i) => ({ w, h, data: bytes.subarray(i * size, (i + 1) * size) }));
}

/** A sheet of pictures in rows of `across`, each numbered from `first` in its corner. */
export function sheetOf(frames, across, { first = 1, numbers = null, gap = 4, scale = 3 } = {}) {
  if (!frames.length) return null;
  const w = frames[0].w, h = frames[0].h;
  const rows = Math.ceil(frames.length / across);
  const sheet = picture(across * (w + gap) - gap, rows * (h + gap) - gap, 24);
  frames.forEach((f, i) => {
    const x = (i % across) * (w + gap), y = Math.floor(i / across) * (h + gap);
    paste(sheet, f, x, y);
    if (scale) label(sheet, String(numbers?.[i] ?? first + i), x, y, scale);
  });
  return sheet;
}

/**
 * Study the reference (see the top of this file). `dir`: a scratch folder for its pictures. Returns the analysis with
 * `pictures` (absolute paths of the contact sheet and the detail frames) and the PCM-derived beat grid.
 */
export async function analyseReference(file, dir, { signal } = {}) {
  const facts = await mediaFacts(file, signal);
  if (!facts.video) throw new HttpError(400, 'The reference has no picture: give the reel itself.');
  if (!(facts.duration > 1)) throw new HttpError(400, 'The reference is too short to learn from.');
  const pcmRead = facts.audio ? readPcm(file, { sr: SR, signal }) : Promise.resolve(null);
  pcmRead.catch(() => {});
  const cuts = await sceneCuts(file, { signal });
  const stats = shotStats(cuts, facts.duration);
  let sound = { kind: 'silent', quiet: 1, clarity: 0 }, grid = null, hits = [], bursts = [], flash = null;
  const pcm = await pcmRead;
  if (pcm?.length) {
    const { env, rate } = spectralFlux(pcm, SR);
    const tempo = estimateTempo(env, rate);
    const length = pcm.length / SR;
    grid = { ...fitBeatGrid(env, rate, tempo.period, length), clarity: r3(tempo.clarity) };
    sound = soundKind(pcm, SR, tempo.clarity);
    const window = Math.min(length, Math.max(3, (stats.coldOpen?.end ?? 0) + 1.5));
    hits = sharpOnsets(pcm, SR, { from: 0, to: window });
    bursts = burstsOf(hits);
    if (stats.coldOpen) flash = flashCuts(bursts, stats.coldOpen.each, stats.coldOpen.end + 0.5);
  }
  /* the cold open without bursts to cut on: the reference's own cuts, on the same song's clock */
  if (!flash && stats.coldOpen) {
    const own = [0, ...cuts.filter((t) => t < stats.coldOpen.end - 0.02), stats.coldOpen.end];
    flash = { cuts: own.map(r3), end: r3(stats.coldOpen.end), from: 'cuts' };
  } else if (flash) flash = { ...flash, from: 'clicks' };

  /* the contact sheet: a frame from the middle of each shot (at most 40), numbered; and three larger frames for its
     words: the title, a shot in the middle, the end */
  await mkdir(dir, { recursive: true });
  const edges = [0, ...cuts, facts.duration];
  let middles = edges.slice(1).map((t, i) => r3((edges[i] + t) / 2));
  /* each frame numbered as its shot is in the reel, when there are too many to show them all */
  let numbers = middles.map((_, i) => i + 1);
  if (middles.length > 40) {
    const every = Math.ceil(middles.length / 40);
    numbers = numbers.filter((_, i) => i % every === 0);
    middles = middles.filter((_, i) => i % every === 0);
  }
  const across = facts.h > facts.w ? 10 : 6;
  const cell = facts.h > facts.w ? 180 : 300;
  const titleAt = stats.coldOpen ? stats.coldOpen.end * 0.6 : Math.min(1, facts.duration / 4);
  const detailTimes = [titleAt, ...[0.4, 0.62].map((f) => middles[Math.floor(middles.length * f)] ?? facts.duration * f), Math.max(0, facts.duration - 0.6)].map(r3);
  /* one pass over the reel for both: the larger frames, shrunk here for the sheet */
  const step = 1 / facts.fps;
  const frameOf = (t) => Math.floor(Math.max(0, t) / step);
  const wanted = [...new Set([...middles, ...detailTimes].map(frameOf))].sort((a, b) => a - b);
  const frames = await framesAt(file, wanted.map((n) => n * step), facts.h > facts.w ? 480 : 720, facts, signal);
  const byFrame = new Map(wanted.map((n, i) => [n, frames[i]]));
  const sheetPath = join(dir, 'reference-shots.jpg');
  const shown = middles.map((t, i) => ({ f: byFrame.get(frameOf(t)), n: numbers[i] })).filter(({ f }) => f);
  const sheet = sheetOf(shown.map(({ f }) => shrink(f, cell)), across, { numbers: shown.map(({ n }) => n) });
  if (sheet) await writeJpeg(sheet, sheetPath, signal);
  const detailPath = join(dir, 'reference-words.jpg');
  const details = sheetOf(detailTimes.map((t) => byFrame.get(frameOf(t))).filter(Boolean), 4, { scale: 0 });
  if (details) await writeJpeg(details, detailPath, signal);
  return {
    duration: r3(facts.duration), w: facts.w, h: facts.h, fps: Math.round(facts.fps * 100) / 100, shape: facts.shape,
    sample: pcm?.length ? envelope(pcm.subarray(0, SR * 10), SR) : null,
    profile: pcm?.length ? musicProfile(pcm) : null,
    look: measure(Buffer.concat(frames.filter(Boolean).map((f) => shrink(f, 100).data))),
    cuts, stats: { ...stats, lengths: undefined }, shotLengths: stats.lengths,
    sound: { ...sound, bpm: grid?.bpm ?? null, period: grid?.period ?? null, first: grid?.first ?? null, clarity: grid?.clarity ?? 0 },
    grid, hits: hits.slice(0, 80), bursts: bursts.map(({ clicks, ...b }) => ({ ...b, count: clicks.length })), flash,
    pictures: { sheet: sheet ? sheetPath : null, words: details ? detailPath : null, middles, detailTimes },
  };
}

/** The reference's song as the new reel's music: its sound, copied (or encoded as AAC) to `assets/<name>.m4a`. */
export async function keepSong(root, file, name, { signal } = {}) {
  const rel = `assets/${name}.m4a`;
  const out = join(root, rel);
  if (await stat(out).then((s) => s.size > 0, () => false)) return rel;
  await mkdir(join(root, 'assets'), { recursive: true });
  const part = join(root, 'assets', `.${name}.part.m4a`);
  try {
    await ffmpegRun(['-i', file, '-map', '0:a:0', '-vn', '-c:a', 'copy', '-movflags', '+faststart', part], { signal })
      .catch(() => ffmpegRun(['-i', file, '-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', part], { signal }));
    await rename(part, out);
  } finally {
    await rm(part, { force: true });
  }
  return rel;
}

/** What the analysis says, for a person or an agent to read. */
export function describeReference(a, info = {}) {
  const s = a.stats;
  const lines = [
    `Length ${a.duration} s, ${a.w}×${a.h} (${a.shape}), ${s.cuts} cuts, ${s.shots} shots.`,
    `Shot lengths: median ${s.median} s (25–75 %: ${s.p25}–${s.p75} s), longest ${s.longest} s; after the opening, median ${s.bodyMedian} s.`,
    s.coldOpen ? `Cold open: ${s.coldOpen.count} flash cuts of ~${s.coldOpen.each} s each over the first ${s.coldOpen.end} s.` : 'No cold open of flash cuts.',
    `Sound: ${a.sound.kind}${a.sound.bpm ? `, ${a.sound.bpm} BPM (a beat every ${a.sound.period} s, first at ${a.sound.first} s)` : ''}.`,
    a.bursts.length ? `Its first seconds have ${a.bursts.length} burst(s) of sharp clicks: ${a.bursts.map((b) => `${b.start}–${b.end} s (${b.count}, every ${b.gap} s)`).join(', ')}.` : '',
    info.title ? `Posted as: ${info.title}${info.uploader ? ` by ${info.uploader}` : ''}.` : '',
    info.description ? `Its caption: ${info.description.replace(/\s+/g, ' ').slice(0, 500)}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

// No visual analysis means only timing and audio were measured. Don't invent
// a diary, timestamps, a sign-off or a grade for an unrelated reference.
export const DEFAULT_RECIPE = Object.freeze({
  format: '',
  title: { example: '', font: 'serif', case: 'as-is', subtitle: false, subtitleExample: '', size: 'large', align: 'center', line: 38, shots: 0 },
  labels: { left: 'none', right: 'none', layout: 'sides', clock: '12h', line: 62, case: 'lower', color: '#ffffff', examples: [] },
  ending: '',
  warmth: 0,
  sponsor: '',
  story: '',
  pace: '',
});

export function recipePrompt(analysis, info) {
  return [
    'You are a video editor studying an inspiration reel (a short vertical video) so a creator can make one in the same',
    'style with their own clips. Look at both pictures (use the Read tool on each file) before answering.',
    '',
    `reference-shots.jpg: a frame from the middle of each shot, numbered in order (left to right, top to bottom).`,
    `reference-words.jpg: four larger frames: the title at ${analysis.pictures.detailTimes[0]} s, two shots in the middle, and the end.`,
    '',
    'WHAT THE ANALYSIS FOUND:',
    describeReference(analysis, info),
    '',
    'Describe its style as a recipe another editor can follow:',
    '- format: the actual subject and structure in a few words.',
    '- title: the words on screen at the start. "example": its text exactly as shown; "font": "serif" or "sans";',
    '  "case": "lower" when it is all lower case, else "as-is"; "subtitle": whether a smaller line sits under it;',
    '  "subtitleExample": that line\'s text; "size": "large" (big display type, a few words filling the width) or',
    '  "small" (one line of ordinary text, like a caption); "align": "left" or "center"; "line": how far down the',
    '  screen it sits, in % (50 is the middle); "shots": on how many of the numbered shots, from the first, it shows.',
    '- labels: the small words on every shot. "left" and "right": what each side says: "time" (a clock time),',
    '  "activity" (what is happening), "place", or "none"; "line": how far down the screen they sit, in % (50 is the',
    '  middle); "layout": "sides" (two on one line, one each side of the middle) or "stacked" (both',
    '  centred, one above the other); "clock": "12h" (10:37am) or "24h" (22:37); "case";',
    '  "examples": label pairs exactly as shown or [] if absent.',
    '  If the shots carry no labels, say "none" for both.',
    '  "color": the labels\' text colour as a hex code (pure white is #ffffff; a cream or warm white is not).',
    '- ending: the closing words on the last shot exactly as shown ("" when there are none).',
    '- preset: closest grade, one of clean-natural, golden-room, teal-orange, portra-film, moody-night, bright-airy, seventies-faded, classic-chrome, none.',
    '- title.color: the title ink as a six digit hex color, separate from the smaller labels.',
    '- warmth: how warm the grade looks, 0 (neutral) to 100 (strongly warm, orange).',
    '- sponsor: one sentence on any sponsor or brand segment (what is shown, how long), or "".',
    '- story: one sentence on how the shots are ordered and what they show.',
    '- pace: one sentence on the rhythm (how long shots hold, where it slows or speeds up).',
    '',
    'Answer with one JSON object only, no other text:',
    '{"format":"…","title":{"example":"…","font":"serif","case":"lower","subtitle":true,"subtitleExample":"…","size":"large","align":"center","line":38,"shots":3},',
    ' "labels":{"left":"none","right":"none","layout":"sides","clock":"12h","line":50,"case":"lower","color":"#ffffff","examples":[]},',
    ' "ending":"…","warmth":40,"sponsor":"…","story":"…","pace":"…"}',
  ].join('\n');
}

const text = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const SIDES = ['time', 'activity', 'place', 'none'];

/** The agent's recipe, checked: every field of its kind and range, or null when it is not a recipe. */
export function parseRecipe(answer) {
  const json = String(answer ?? '').match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  let v;
  try { v = JSON.parse(json); } catch { return null; }
  if (!v || typeof v !== 'object' || typeof v.title !== 'object' || typeof v.labels !== 'object' || !v.title || !v.labels) return null;
  const line = Number(v.labels.line);
  const titleLine = Number(v.title.line), titleShots = Number(v.title.shots);
  const warmth = Number(v.warmth);
  const examples = Array.isArray(v.labels.examples) ? v.labels.examples.filter((p) => Array.isArray(p)).slice(0, 4).map((p) => p.slice(0, 2).map((s) => text(s, 40))) : [];
  return {
    format: text(v.format, 80),
    ...(['clean-natural','golden-room','teal-orange','portra-film','moody-night','bright-airy','seventies-faded','classic-chrome','none'].includes(v.preset) ? { preset: v.preset } : {}),
    title: { ...(/^#[a-f0-9]{6}$/i.test(v.title.color) ? { color: String(v.title.color) } : {}), example: text(v.title.example, 80), font: v.title.font === 'sans' ? 'sans' : 'serif', case: v.title.case === 'as-is' ? 'as-is' : 'lower',
      subtitle: v.title.subtitle !== false, subtitleExample: text(v.title.subtitleExample, 100),
      size: v.title.size === 'small' ? 'small' : 'large', align: v.title.align === 'left' ? 'left' : 'center',
      line: Number.isFinite(titleLine) ? Math.round(Math.max(10, Math.min(85, titleLine))) : 38,
      shots: Number.isFinite(titleShots) ? Math.round(Math.max(0, Math.min(40, titleShots))) : 0 },
    labels: { left: SIDES.includes(v.labels.left) ? v.labels.left : 'none', right: SIDES.includes(v.labels.right) ? v.labels.right : 'none',
      layout: v.labels.layout === 'stacked' ? 'stacked' : 'sides', clock: v.labels.clock === '24h' ? '24h' : '12h',
      line: Number.isFinite(line) ? Math.round(Math.max(15, Math.min(85, line))) : 62, case: v.labels.case === 'as-is' ? 'as-is' : 'lower',
      color: /^#[0-9a-f]{6}$/i.test(String(v.labels.color ?? '')) ? String(v.labels.color).toLowerCase() : '#ffffff', examples },
    ending: typeof v.ending === 'string' ? text(v.ending, 60) : DEFAULT_RECIPE.ending,
    warmth: Number.isFinite(warmth) ? Math.round(Math.max(0, Math.min(100, warmth))) : 0,
    sponsor: text(v.sponsor, 240), story: text(v.story, 240), pace: text(v.pace, 240),
  };
}

/** The reference's style: asked of the agent with its pictures, else the analysis alone. */
export async function askRecipe(analysis, info, { signal, ask = askAgent } = {}) {
  const images = [analysis.pictures.sheet, analysis.pictures.words].filter(Boolean);
  const answer = await ask(recipePrompt(analysis, info), parseRecipe, { signal, images });
  if (answer.value) return { recipe: answer.value, by: answer.by };
  const seen = await readSheet(analysis.pictures.words, 4, 1, signal);
  const local = seen && reelBands(seen, DEFAULT_RECIPE);
  return { recipe: local ?? structuredClone(DEFAULT_RECIPE), by: local ? 'local' : 'rules', why: answer.why };
}

export { beatTimes };
