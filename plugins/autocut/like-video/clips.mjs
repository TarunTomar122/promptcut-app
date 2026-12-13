/**
 * What each of the project's files is for the edit: the talking head (someone talking to the camera for most of it),
 * B-roll (videos without sustained talking, pictures), music, or nothing.
 *
 * Every video and picture is studied as the reel studies them (reel/clips.mjs: length, when it was recorded, four
 * frames); every video's sound is measured: how much of it is talking (1-second windows with speech in them) and
 * whether it sounds like a voice or music (the film's own ear, hearRole). Audio files are heard the same way: music,
 * an effect or a voice. The person's agent then looks at the frame sheets and says which videos show someone talking
 * to the camera. Both must agree for a talking head; rules alone when no agent answers. Several talking heads are
 * takes, put on the film in the order they were recorded.
 */
import { basename } from 'node:path';
import { library, readable } from 'promptcut/plugin-server';
import { listAssetSources } from 'promptcut/kernel/server/asset-sources';
import { askAgent } from '../agent.mjs';
import { clipLine, studyClips } from '../reel/clips.mjs';
import { readPcm } from '../reel/media.mjs';
import { frameLevels, SR } from './audio.mjs';

/** Prefer long takes when choosing between sustained speech and short reactions. */
export const TALK_LEAST = 20;
// Below six seconds the sound classifier cannot distinguish music from a voice.
const ROLE_WINDOW = 6;
/** Share of its 1-second windows a talking head talks in. */
export const TALK_SHARE = 0.55;
const r2 = (v) => Math.round(v * 100) / 100;

/**
 * How much of a sound is talking: the share of its 1-second windows (in the part with sound) whose loudest 20 ms is
 * within 20 dB of its loud frames; and how loud those are. `{ talk: 0 }` for a silent one.
 */
export function talkShare(pcm) {
  const levels = frameLevels(pcm);
  if (levels.length < 50) return { talk: 0, loud: -120 };
  const sorted = Float32Array.from(levels).sort();
  const loud = sorted[Math.floor(sorted.length * 0.95)];
  if (loud < -45) return { talk: 0, loud: r2(loud) };
  let windows = 0, spoken = 0;
  for (let i = 0; i + 50 <= levels.length; i += 50) {
    let top = -120;
    for (let j = i; j < i + 50; j++) top = Math.max(top, levels[j]);
    windows++;
    if (top >= loud - 20) spoken++;
  }
  return { talk: windows ? r2(spoken / windows) : 0, loud: r2(loud) };
}

/** A video's sound measured: whether it has one, how much is talking, and its role as the film hears it. */
async function hearVideo(root, clip, film, signal) {
  const file = readable(root, clip.path);
  let pcm = null;
  try { pcm = await readPcm(file, { sr: SR, most: 600, signal }); } catch (error) { if (signal?.aborted) throw error; }
  if (!pcm?.length) return { sound: false, talk: 0, role: null };
  const role = clip.duration >= ROLE_WINDOW ? await film.hearRole(file, [clip.path, clip.duration]).catch(() => null) : 'sfx';
  return { sound: true, ...talkShare(pcm), role };
}

export function rolesPrompt(clips, sheets, heard) {
  return [
    'You are sorting a creator\'s clips for a talking-head edit of any length. Look at every picture named below (use the',
    'Read tool on each file). Each row of the sheets is one clip: four frames of it, its id in the top-left corner.',
    ...sheets.map((s) => `${basename(s.file)}: rows ${s.ids[0]}–${s.ids.at(-1)}, top to bottom`),
    '',
    'CLIPS, with what their sound measured:',
    ...clips.map((c) => {
      const h = heard.get(c.path);
      const sound = c.kind === 'still' ? '' : !h?.sound ? '; no sound' : `; talking in ${Math.round(h.talk * 100)} % of it${h.role === 'music' ? ', sounds like music' : ''}`;
      return `${clipLine(c)}${sound}`;
    }),
    '',
    'For each clip say "talk" when it is a talking-head recording: a person facing the camera and talking to it for',
    'most of the clip (sitting at a desk, a selfie to camera). Say "broll" for everything else: places, objects, screens,',
    'people not talking to the camera, short reactions. "why": a few words on what it shows.',
    '',
    'Answer with a JSON array only, no other text:',
    '[{"clip":"C1","role":"talk","why":"you at your desk talking to camera"},{"clip":"C2","role":"broll","why":"street at night"}]',
  ].join('\n');
}

/** The agent's roles, checked: a Map of known clip ids to { role: talk|broll, why }; null when it is not that. */
export function parseRoles(answer, ids) {
  const text = String(answer ?? '');
  const at = text.indexOf('['), end = text.lastIndexOf(']');
  if (at < 0 || end <= at) return null;
  let items;
  try { items = JSON.parse(text.slice(at, end + 1)); } catch { return null; }
  if (!Array.isArray(items)) return null;
  const out = new Map();
  for (const item of items) {
    const id = String(item?.clip ?? '').trim().toUpperCase();
    if (!ids.has(id) || out.has(id) || !['talk', 'broll'].includes(item.role)) continue;
    out.set(id, { role: item.role, why: String(item.why ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) });
  }
  return out.size ? out : null;
}

/**
 * Each clip's role, and why (in words for the person), from what was measured (`heard`, by path) and what the agent
 * saw (`seen`, by id; null when none answered). A talking head talks for most of a clip and
 * sounds like a voice, and the agent (when there is one) sees someone talking to the camera.
 */
export function decideRoles(clips, heard, seen) {
  const hasLongTake = clips.some((c) => {
    const h = heard.get(c.path), eye = seen?.get(c.id);
    return c.kind === 'video' && c.duration >= TALK_LEAST && h?.sound && h.talk >= TALK_SHARE
      && (eye ? eye.role === 'talk' : h.role !== 'music');
  });
  return clips.map((c) => {
    const h = heard.get(c.path) ?? { sound: false, talk: 0, role: null };
    const eye = seen?.get(c.id) ?? null;
    const base = { path: c.path, id: c.id, created: c.created, duration: c.duration };
    const what = eye?.why ? ` (${eye.why})` : '';
    if (c.kind === 'still') return { ...base, role: 'broll', why: `a picture${what}` };
    if (!h.sound) return { ...base, role: 'broll', why: `no sound${what}` };
    const pct = `${Math.round(h.talk * 100)} %`;
    /* sound in most of it; the film's ear (made for dropped sounds) can take a voice in a humming room for music, so
       it only decides when no agent has looked */
    const talks = h.talk >= TALK_SHARE;
    const long = c.duration >= TALK_LEAST || (!hasLongTake && c.duration >= ROLE_WINDOW && (eye?.role === 'talk' || h.role === 'voice'));
    if (eye?.role === 'talk' && talks && long) return { ...base, role: 'talk', why: `you talk to the camera in ${pct} of it${what}` };
    if (eye?.role === 'talk' && !long) return { ...base, role: 'broll', why: `a person to camera, but only ${Math.round(c.duration)} s: used as a cutaway${what}` };
    if (eye?.role === 'talk') return { ...base, role: 'broll', why: `a person to camera, but talking in only ${pct} of it${what}` };
    if (eye?.role === 'broll') return { ...base, role: 'broll', why: talks && long ? `not someone talking to the camera for most of it${what}` : `no sustained talking${what}` };
    /* no agent: the sound alone */
    if (talks && long && h.role !== 'music') return { ...base, role: 'talk', why: `talking in ${pct} of its ${Math.round(c.duration)} s` };
    if (talks && long) return { ...base, role: 'broll', why: 'its sound is more like music than a voice' };
    return { ...base, role: 'broll', why: long ? `talking in only ${pct} of it` : `a short clip (${Math.round(c.duration)} s)${h.talk >= TALK_SHARE ? ' with talking' : ''}` };
  });
}

/**
 * Whether an audio file of the project is one the person brought: not one Promptcut made (the cleaned voice in
 * assets/audio/vo, effects in assets/audio/sfx, the reel's song, captions) nor a hidden one. Music fetched from the
 * library (assets/audio/music) is theirs to use.
 */
export const isOwnSound = (path) => !/^assets\/(?:audio\/(?:vo|sfx)\/|captions\/|like-video\/|\.)/i.test(path)
  && !/\/\./.test(path) && !/(?:^|\/)reel-music-[^/]*$/i.test(path) && !/\.source\.json$/i.test(path);

/** The takes in the order they were recorded (then by name). */
export const inRecordingOrder = (takes) => [...takes].sort((a, b) => String(a.created).localeCompare(String(b.created)) || a.path.localeCompare(b.path));

// Silent cutaways must never outvote the spoken take by duration. Use the
// same role decision as the subsequent edit, including its short-take guard.
export async function mostlyTalking(root, clips, signal) {
  const videos = clips.filter(c => c.kind === 'video' && c.duration >= ROLE_WINDOW);
  if (!videos.length) return false;
  const film = await library('film');
  for (const c of videos) {
    signal?.throwIfAborted();
    const heard = new Map([[c.path, await hearVideo(root, c, film, signal)]]);
    if (decideRoles([c], heard, null)[0].role === 'talk') return true;
  }
  return false;
}

/**
 * Sort the project's files (see the top of this file). `exclude`: project paths left out (the video edited like).
 * `dir`: a scratch folder for the sheets. Returns `{ talk (in recording order), broll, music, unused, by, why? }`, each
 * item with its path, role and why.
 */
export async function sortClips(root, { exclude = [], dir, signal, ask = askAgent, onClip = () => {} } = {}) {
  const film = await library('film');
  const files = await listAssetSources(root);
  /* the takes joined into one by an earlier run are not clips of the person's own */
  const made = files.filter(({ path }) => /^assets\/like-video\//i.test(path)).map(({ path }) => path);
  const studied = await studyClips(root, { exclude: [...exclude, ...made], dir, signal, onClip });
  const heard = new Map();
  for (const c of studied.clips) {
    signal?.throwIfAborted();
    if (c.kind !== 'still') heard.set(c.path, await hearVideo(root, c, film, signal));
  }
  const ids = new Set(studied.clips.map((c) => c.id));
  let seen = null, by = 'rules', why;
  if (studied.clips.some((c) => c.kind !== 'still' && heard.get(c.path)?.sound)) {
    const answer = await ask(rolesPrompt(studied.clips, studied.sheets, heard), (t) => parseRoles(t, ids),
      { signal, images: studied.sheets.map((s) => s.file) });
    if (answer.value) ({ value: seen, by } = answer);
    else why = answer.why;
  }
  const roles = decideRoles(studied.clips, heard, seen);
  /* sounds: music to lay under the voice; a voice without a picture or an effect is not used */
  const skip = new Set(exclude.filter(Boolean));
  const audio = files.filter(({ path, kind }) => kind === 'audio' && !skip.has(path) && isOwnSound(path))
    .sort((a, b) => a.path.localeCompare(b.path));
  const music = [], unused = [];
  for (const a of audio) {
    const role = await film.hearRole(readable(root, a.path), [a.path, a.size]).catch(() => null);
    if (role === 'music') music.push({ path: a.path, role: 'music', why: 'sounds like music' });
    else unused.push({ path: a.path, role: 'unused', why: role === 'voice' ? 'a voice without a picture' : role === 'sfx' ? 'a short sound effect' : "couldn't be heard" });
  }
  return {
    sheets: studied.sheets,
    talk: inRecordingOrder(roles.filter((r) => r.role === 'talk')),
    broll: roles.filter((r) => r.role === 'broll'),
    music, unused, by, ...(why ? { why } : {}),
    heard: Object.fromEntries([...heard].map(([path, h]) => [path, h])),
  };
}
