/**
 * The clips with the creator's own face in them, for a mirror that flips those alone (a selfie camera's picture is the
 * wrong way round; the street, a screen or a sign must not be). The person's agent looks at the clips' frame sheets and
 * answers which; kept by the clips' paths in the reel's record, so it is asked again only about clips it has not seen.
 */
import { basename } from 'node:path';
import { askAgent } from '../agent.mjs';
import { clipLine } from './clips.mjs';

export function facePrompt(clips, sheets) {
  return [
    'Look at every picture named below (use the Read tool on each file). Each row of the sheets is one clip: four frames',
    'of it, its id in the top-left corner.',
    ...sheets.map((s) => `${basename(s.file)}: rows ${s.ids[0]}–${s.ids.at(-1)}, top to bottom`),
    ...clips.map(clipLine),
    '',
    'Which clips have the creator\'s own face clearly in them, facing the camera: a selfie, or them talking or reacting to',
    'the camera? These will be mirrored. Not clips with only other people, the creator seen from behind or far away, or',
    'their hands alone; not clips whose picture has writing that a mirror would turn round, unless their face fills it.',
    '',
    'Answer with one JSON object only: {"face":["C3","C9"]} (an empty list when none).',
  ].join('\n');
}

export function parseFaces(answer, ids) {
  const json = String(answer ?? '').match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  let v;
  try { v = JSON.parse(json); } catch { return null; }
  if (!v || !Array.isArray(v.face)) return null;
  return [...new Set(v.face.map((id) => String(id).trim().toUpperCase()).filter((id) => ids.has(id)))];
}

/**
 * The paths of the clips with the creator's face: `known` ({ seen: paths looked at, face: paths with a face }) for the
 * clips looked at before, the agent asked about the rest. Returns the record to keep, or null when no agent answered
 * and nothing was known.
 */
export async function faceClips(clips, sheets, known, { signal, ask = askAgent } = {}) {
  const seen = new Set(known?.seen ?? []);
  const face = new Set(known?.face ?? []);
  const fresh = clips.filter((c) => !seen.has(c.path));
  if (fresh.length) {
    const ids = new Set(clips.map((c) => c.id));
    const answer = await ask(facePrompt(clips, sheets), (t) => parseFaces(t, ids), { signal, images: sheets.map((s) => s.file) });
    if (!answer.value) return known ?? null;
    const byId = new Map(clips.map((c) => [c.id, c.path]));
    /* the answer is about every clip shown: it replaces what was known of them */
    for (const c of clips) { seen.add(c.path); face.delete(c.path); }
    for (const id of answer.value) face.add(byId.get(id));
  }
  return { seen: [...seen], face: [...face] };
}
