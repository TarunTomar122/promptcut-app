// Read the local viewing copy, never the project timeline. The optional detector
// only measures shot boundaries. No model, transcription or third-party service.
import { createHash } from 'node:crypto';
import { access, lstat, mkdir, mkdtemp, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError, readable } from 'promptcut/plugin-server';
import { runTool, WHOLE } from './like-video/reference.mjs';
import { ffmpegBytes, mediaFacts, writeJpeg } from './reel/media.mjs';
import { sceneCuts, sheetOf } from './reel/reference.mjs';
import { pickFrames, sceneStudy, segmentFrames } from './reference-frames.mjs';
import { EVIDENCE_VERSION, evidenceMarkdown, keyframePass, readSound, referenceEvidence } from './reference-evidence.mjs';

const detect = `
import json,sys
from rea_video.media import video_info
from rea_video.shots import build_track,detect_shots
path=sys.argv[1]
shots=detect_shots(build_track(path,video_info(path)))
print(json.dumps([[round(s.start,6),s.transition_in,[round(s.t(i),6) for i in s.beats]] for s in shots]))
`;
const devPython = fileURLToPath(new URL('../../.dev/rea-video/bin/python', import.meta.url));
const number = n => String(n).padStart(2, '0');
const rel = (base, file) => relative(base, file).split(sep).join('/');

async function measure(file, facts, python, signal) {
  // The optional detector keeps thumbnails in memory. On long inputs use
  // the streaming scene detector already shipped with Studio.
  if (python && facts.duration * facts.fps <= 9000 && facts.h <= 4 * facts.w) {
    try {
      const rows = JSON.parse(await runTool(python, ['-I', '-B', '-c', detect, file], { signal, timeout: 30000 }));
      if (rows[0]?.[0] === 0 && rows.every(([t], i) => Number.isFinite(t) && t < facts.duration && (!i || t > rows[i - 1][0]))) {
        return { detector: 'rea-video', rows };
      }
    } catch { signal.throwIfAborted(); }
  }
  signal.throwIfAborted();
  // A reference often has a constant foreground title over changing footage.
  // Look for smaller changes than the general montage picker. FFmpeg can also
  // flag the frame immediately after a hard cut as motion settles.
  // The same pass also lists every frame, so the storyboard can skip a second full decode.
  const options = { threshold: 0.12, signal };
  const { cuts: candidates, index } = await sceneStudy(file, options).catch(async () => {
    // A build without showinfo or an oversized index must still be able to study the reference.
    signal.throwIfAborted();
    return { cuts: await sceneCuts(file, options), index: null };
  });
  const cuts = [];
  for (const time of candidates) {
    if (!cuts.length || time - cuts.at(-1) > 1.5 / facts.fps) cuts.push(time);
  }
  return { detector: 'ffmpeg', index, rows: [[0, 'start', []], ...cuts.filter(t => t > 0 && t < facts.duration).map(t => [t, 'cut', []])] };
}

// Use presentation time, including variable-rate footage. Show the opening
// before and after titles settle, then representative shots across the film.
async function storyboard(file, dir, facts, rows, signal, index = null) {
  const targets = [0];
  const step = Math.max(1 / facts.fps, 0.08);
  const add = t => {
    if (targets.length < 16 && t >= 0 && t < facts.duration && targets.every(other => Math.abs(t - other) >= step)) targets.push(t);
  };
  const count = Math.min(rows.length, 13);
  for (let i = 0; i < count; i++) {
    const idx = Math.round(i * (rows.length - 1) / Math.max(1, count - 1));
    const t = rows[idx][0], end = rows[idx + 1]?.[0] ?? facts.duration;
    add(t + Math.min((end - t) / 2, i === 0 ? 0.65 : 1.5));
  }
  add(facts.duration - Math.max(step, 0.2));
  for (const [, , beats] of rows) for (const beat of beats) {
    add(beat + step);
    add(beat - step);
  }
  // Text and screen changes can happen without a cut, especially in tutorials.
  // Fill the largest remaining gaps so one continuous take also has coverage.
  while (targets.length < 16) {
    targets.sort((a, b) => a - b);
    const gaps = targets.slice(1).map((t, i) => t - targets[i]);
    const widest = Math.max(...gaps);
    if (widest < Math.max(1.8, 2 * step)) break;
    const mid = targets[gaps.indexOf(widest)] + widest / 2;
    targets.push(mid);
  }
  targets.sort((a, b) => a - b);
  const w = facts.w < facts.h ? 216 : 320;
  const h = Math.min(480, Math.max(2, 2 * Math.round(w * facts.h / facts.w / 2)));
  const chain = `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`;
  const picked = index && pickFrames(index, targets);
  // Four concurrent 1440p decoders already consume about 1 GB. Scale down for larger sources.
  const pixels = facts.w * facts.h;
  const maxDecoders = Math.max(1, Math.floor(4 * 1440 * 2560 / pixels));
  let frames = picked?.length && maxDecoders > 1
    ? await segmentFrames(file, index, picked, { chain, w, h, signal, maxDecoders }) : null;
  if (!frames) frames = await wholeFilm(file, targets, chain, w, h, signal);
  if (!frames.length) throw new HttpError(422, 'No reference pictures could be decoded.');
  await writeJpeg(sheetOf(frames, Math.min(4, frames.length)), join(dir, 'storyboard.jpg'), signal);
  // A gap can merge two selections into a single frame. Never guess its label.
  const aligned = frames.length === targets.length;
  const pictures = aligned ? targets.map((t, i) => `#${i + 1} ≥ ${t.toFixed(3)}s`).join(', ') : 'In order. Frame times could not be aligned.';
  return { pictures, story: { frames, targets, aligned } };
}

// One pass over the whole film: the reference behaviour, and the fallback.
async function wholeFilm(file, targets, chain, w, h, signal) {
  const pick = targets.map(t => `gte(t,${t.toFixed(6)})*lt(if(isnan(prev_selected_t),-1,prev_selected_t),${t.toFixed(6)})`).join('+');
  const bytes = await ffmpegBytes(['-i', file, '-an', '-vf', `setpts=PTS-STARTPTS,select='${pick}',${chain}`,
    '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { signal, max: 10 << 20 });
  const size = w * h * 3;
  return Array.from({ length: Math.floor(bytes.length / size) }, (_, i) =>
    ({ w, h, data: bytes.subarray(i * size, (i + 1) * size) }));
}

async function writeMap(dir, file, facts, detector, rows, pictures, signal, more = []) {
  const folder = join(dir, 'video/shots');
  await mkdir(folder, { recursive: true });
  const timeline = [];
  for (const [i, [start, kind, beats]] of rows.entries()) {
    signal.throwIfAborted();
    const end = rows[i + 1]?.[0] ?? facts.duration;
    const shot = number(i + 1);
    const line = `#${shot} ${start}-${end} | transition~ ${kind}` + (beats.length ? ' | beats~ ' + beats.join(', ') : '');
    timeline.push(line);
    await writeFile(join(folder, shot + '.md'), `---
videomd: 1
part: shot
shot: ${i + 1}
time: [${start}, ${end}]
tokens: ${Math.ceil(line.length / 4)}
---

${line}
`);
  }
  const body = ['```videomd-timeline', ...timeline, '```'].join('\n');
  const tokens = Math.ceil(body.length / 4);
  await writeFile(join(dir, 'video/timeline.md'), `---\nvideomd: 1\npart: timeline\nshots: ${rows.length}\ntokens: ${tokens}\n---\n\n${body}\n`);
  await writeFile(join(dir, 'VIDEO.md'), `---
videomd: 1
name: reference
description: Estimated shot boundaries in the available viewing copy
source:
  file: ${JSON.stringify(basename(file))}
  duration: ${facts.duration}
  size: ${facts.w}x${facts.h}
  fps: ${facts.fps}
shots: ${rows.length}
lang: en
---

# Reference study

${detector} estimates, in seconds. Check against the footage. Beats are visual changes within a shot.
Storyboard numbers identify samples, not shot numbers. ${pictures}

\`\`\`videomd-map
video/timeline.md | ${tokens} | Estimated cuts and visual changes
video/shots/*.md | - | Individual shots
storyboard.jpg | - | Opening and selected frames in playback order
${more.join('\n')}\`\`\`
`);
}

export async function referenceShots(project, source, { signal: stop, python = process.env.PROMPTCUT_REA_PYTHON ?? devPython, evidence = true } = {}) {
  const timeout = AbortSignal.timeout(120000);
  const active = stop ? AbortSignal.any([timeout, stop]) : timeout;
  active.throwIfAborted();
  const root = await realpath(project);
  const cached = /^\.promptcut\/cache\/like-video\/[a-f0-9]{12}\/ref\.(mp4|webm|mkv|mov)$/.test(source);
  if (!cached && (typeof source !== 'string' || !source.startsWith('assets/') || source.split(/[\\/]/).includes('..'))) throw new HttpError(400, 'Give a local reference from assets or reference-video.');
  const file = cached ? join(root, source) : readable(root, source);
  if (cached && await realpath(file) !== file) throw new HttpError(400, 'The cached reference must be a local file.');
  const info = await stat(file);
  if (!info.isFile()) throw new HttpError(400, 'Choose a reference video file.');
  // Probe only on a cache miss. Installing the optional detector invalidates
  // the previous fallback entry, even if the source file has not changed.
  if (python && isAbsolute(python)) {
    try { await access(python); } catch { python = null; }
  } else python = null;
  let parent = root;
  for (const part of ['.promptcut', 'cache', 'reference-shots']) {
    parent = join(parent, part);
    try { await mkdir(parent); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (!(await lstat(parent)).isDirectory()) throw new HttpError(400, 'The reference cache must use local directories.');
  }
  active.throwIfAborted();
  const key = createHash('sha256').update(JSON.stringify([4, evidence ? EVIDENCE_VERSION : 0, source, info.ino, info.size, info.mtimeMs, info.ctimeMs, python])).digest('hex').slice(0, 24);
  const dest = join(parent, key);
  const result = { card: rel(root, join(dest, 'VIDEO.md')), timeline: rel(root, join(dest, 'video/timeline.md')), storyboard: rel(root, join(dest, 'storyboard.jpg')) };
  if (evidence) result.evidence = rel(root, join(dest, 'video/evidence.md'));
  const complete = async () => {
    try {
      for (const path of Object.values(result)) {
        const abs = join(root, path);
        if (await realpath(abs) !== abs || !(await stat(abs)).isFile()) return false;
      }
      return true;
    } catch { return false; }
  };
  if (await complete()) return result;
  const facts = await mediaFacts(file, active);
  if (!facts.video || !(facts.duration > 0 && facts.duration <= WHOLE + 1)) {
    throw new HttpError(400, 'Choose a video or an excerpt up to ' + WHOLE / 60 + ' minutes long.');
  }
  const dir = await mkdtemp(join(parent, 'study-'));
  // Evidence is extra: its own deadline, and a failure is written down instead of failing the study.
  // The keyframe pass and the sound read run alongside the scene pass.
  const done = new AbortController();
  const quick = evidence ? AbortSignal.any([active, done.signal, AbortSignal.timeout(45000)]) : null;
  const keys = evidence ? keyframePass(file, facts, quick) : null;
  const pcm = evidence ? readSound(file, facts, quick) : null;
  keys?.catch(() => {}); pcm?.catch(() => {});
  try {
    const { detector, rows, index } = await measure(file, facts, python, active);
    const { pictures, story } = await storyboard(file, dir, facts, rows, active, index);
    let more = [], body = null;
    if (evidence) {
      let text;
      try { text = evidenceMarkdown(await referenceEvidence({ file, facts, rows, index, story, keys, pcm, signal: quick })); }
      catch (e) {
        active.throwIfAborted();
        text = evidenceMarkdown({ failed: quick.aborted ? 'the measurement ran out of time.' : 'the measurement failed.' });
      }
      const tokens = Math.ceil(text.length / 4);
      body = `---\nvideomd: 1\npart: evidence\nversion: ${EVIDENCE_VERSION}\ntokens: ${tokens}\n---\n\n${text}`;
      more = [`video/evidence.md | ${tokens} | Measured per-shot light, contrast and colour, pace and sound, with limits\n`];
    }
    await writeMap(dir, file, facts, detector, rows, pictures, active, more);
    if (body) await writeFile(join(dir, 'video/evidence.md'), body);
    active.throwIfAborted();
    const after = await stat(file);
    if (after.ino !== info.ino || after.ctimeMs !== info.ctimeMs || after.size !== info.size || after.mtimeMs !== info.mtimeMs) {
      throw new HttpError(409, 'The reference changed during analysis. Read it again.');
    }
    try { await rename(dir, dest); } catch (e) { if (!(await complete())) throw e; }
    return result;
  } finally {
    done.abort();
    await rm(dir, { force: true, recursive: true });
  }
}
