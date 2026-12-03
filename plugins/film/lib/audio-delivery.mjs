import { rm } from 'node:fs/promises';
import { mix } from 'promptcut/kernel/media-tools';
import { loudnessOf } from './loudness.mjs';
import { selectionClips } from './render-ranges.mjs';
import { isAbsolute, relative, sep } from 'node:path';
import { creditsMarkdown } from 'promptcut/kernel/server/asset-sources';

export const VOICE_LUFS = -14;
export const VOICE_PEAK = -1.5;

/** Only sources actually in the rendered mix warrant an export credit. */
export async function audioExportCredits(root, clips, duration) {
  const paths = [], required = [];
  for (const clip of clips) {
    if (clip.at >= duration || clip.volume <= 0) continue;
    const relativePath = relative(root, clip.file);
    const path = relativePath.split(sep).join('/');
    if (!isAbsolute(relativePath) && path.split('/')[0] !== '..') paths.push(path);
    if (clip.creditRequired) required.push(path);
  }
  return creditsMarkdown(root, { paths, required, empty: false });
}

/** Measure only wet fragments in this export. A muted or silent edit must not change the delivery target. */
export async function hasProcessedDialogue(clips, duration, scratch, signal) {
  const wet = clips.filter((clip) => clip.voiceFixed && clip.at < duration && clip.volume > 0);
  if (!wet.length) return false;
  const ranges = [];
  for (const clip of wet.toSorted((a, b) => a.at - b.at)) {
    const from = clip.at, to = Math.min(duration, from + (clip.to - clip.from) / (clip.speed ?? 1));
    if (to <= from) continue;
    const last = ranges.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else ranges.push({ from, to });
  }
  const length = ranges.reduce((sum, { from, to }) => sum + to - from, 0);
  if (!length) return false;
  try {
    await mix(selectionClips(wet, ranges), length, scratch, ['-c:a', 'pcm_f32le'], { signal });
    const { peak } = await loudnessOf(scratch, signal);
    return peak > -65;
  } finally { await rm(scratch, { force: true }); }
}
