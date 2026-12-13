/** Match locally. A reference supplies measurements, never audio samples for a new soundtrack. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError } from 'promptcut/plugin-server';
import { takeSaved } from 'promptcut/kernel/server/saved';
import { builtInRoot } from 'promptcut/kernel/server/library';
import { sameRecording, envelope } from './same-recording.mjs';
import { nearestMusic, PROFILE_SR } from '../like-video/music-match.mjs';
import { lookByRules } from '../like-video/reference.mjs';
import { lookStrength } from '../like-video/plan.mjs';
import { readPcm } from './media.mjs';
import { estimateTempo, fitBeatGrid, spectralFlux } from './dsp.mjs';

export async function matchMusic(root, analysis, signal) {
  const { tracks } = JSON.parse(await readFile(new URL('../like-video/music-catalogue.json', import.meta.url), 'utf8'));
  const available = tracks.filter((t) => t.local && t.duration >= Math.min(180, analysis.duration));
  let track, pcm;
  for (const candidate of nearestMusic(analysis.profile, available, { limit: available.length })) {
    const audio = await readPcm(join(builtInRoot(), candidate.local), { sr: PROFILE_SR, signal });
    if (analysis.sample && sameRecording(analysis.sample, envelope(audio, PROFILE_SR))) continue;
    track = candidate;
    pcm = audio.subarray(0, PROFILE_SR * 60);
    break;
  }
  if (!track) throw new HttpError(422, 'Couldn’t match the music. Choose a longer music reference or try without music.');
  signal?.throwIfAborted();
  const { path } = await takeSaved(root, 'promptcut/' + track.local);
  if (!path) throw new HttpError(500, 'Couldn’t import the matched music.');
  // Follow the new recording's pulse, including its initial offset.
  const { env, rate } = spectralFlux(pcm, PROFILE_SR);
  const tempo = estimateTempo(env, rate);
  const grid = fitBeatGrid(env, rate, tempo.period, pcm.length / PROFILE_SR);
  return { path, title: track.title, artist: track.artist, why: track.why, grid };
}

/** Preserve the rhythm of the reference. Only snap cuts that are already near a beat. */
export function followBeat(cuts, grid) {
  if (!grid || !(grid.period > 0)) return cuts;
  return cuts.map((time, i) => {
    const nearest = grid.first + Math.round((time - grid.first) / grid.period) * grid.period;
    const gap = Math.min(time - (cuts[i - 1] ?? 0), (cuts[i + 1] ?? Infinity) - time);
    return Math.abs(nearest - time) <= Math.min(0.115, gap / 4) ? nearest : time;
  });
}

/** Temper the grade when the camera has already captured the reference's light or colour. */
export function matchLook(target, recipe, clips) {
  const measured = lookByRules(target);
  const preset = recipe.preset ?? (recipe.warmth >= 40 ? 'golden-room' : measured.preset);
  const mean = (k) => clips.reduce((sum, clip) => sum + clip[k], 0) / clips.length;
  const warmth = Math.max(recipe.warmth || 0, measured.warmth);
  const gap = preset === 'golden-room' ? (target.warmth - mean('warmth')) * 6
    : preset === 'bright-airy' ? (target.light - mean('light')) * 3
    : preset === 'moody-night' ? (mean('light') - target.light) * 3
    : preset === 'classic-chrome' ? (mean('colour') - target.colour) * 3 : 0.5;
  const strength = Math.round(lookStrength({ preset, warmth }) * Math.max(0.18, Math.min(1, 0.46 + gap)));
  return { preset, strength: preset === 'none' ? 0 : strength };
}
