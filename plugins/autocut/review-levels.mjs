import { createHash } from 'node:crypto';
import { library } from 'promptcut/plugin-server';
import { mixSound } from './sound.mjs';

// Only offer the volume part of the existing mixer's voice plan. Never enable
// automatic mixing, replace gain lanes or write anything to the edit here.
export async function reviewLevels(root, { signal, progress = () => {} } = {}) {
  const film = await library('film');
  const { value, rev, problems } = await film.readProjectFilm(root);
  if (!value || !rev || problems?.length) throw new Error('Check the timeline before measuring.');
  let measurements = [], keys = [];
  const mix = await mixSound(root, value, { music: 'medium' }, signal, {
    onStep: message => progress({ status: '', message }),
    onMeasurements: (rows, identities) => { measurements = rows; keys = identities; },
  });
  const clips = new Map((mix ?? value).tracks.flatMap(t => t.clips.map(c => [c.id, c])));
  const rows = measurements.flatMap(row => {
    if (!['voice', 'dialogue'].includes(row.role)) return [];
    const { id, name, at, length, fixed, volume, lufs, heard } = row;
    const clip = clips.get(id);
    const before = Number.isFinite(lufs) && volume > 0 ? lufs + 20 * Math.log10(volume) : null;
    const to = clip?.volume ?? 1;
    const mixGain = clip?.attrs?.['data-sound-mix'];
    const change = !fixed && before !== null && mixGain && to > 0 && Number.isFinite(to) && to !== volume
      ? { to, mixGain, db: 20 * Math.log10(to / volume) } : null;
    return [{ id, name, at, length, fixed, heard, before, change }];
  }).sort((a,b) => a.at - b.at);
  const identity = createHash('sha256').update(JSON.stringify([rev, keys, rows])).digest('hex');
  return { rev, identity, rows };
}
