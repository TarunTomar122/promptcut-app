import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError, readable } from 'promptcut/plugin-server';
import { hash } from './layers.mjs';

export const OWNER = 'data-promptcut-owner';
export const STATE = 'data-promptcut-state';
export const STORE = '.autocut';
export const LEGACY_STORE = '.promptcut/autocut';

async function stateText(root, pointer) {
  const filename = `${pointer}.json`;
  try { return await readFile(readable(root, `${STORE}/${filename}`), 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const legacy = join(await realpath(root), LEGACY_STORE, filename);
  if (await realpath(legacy) !== legacy) throw new HttpError(409, 'The Auto Cut state is outside its expected folder.');
  return readFile(legacy, 'utf8');
}

export async function readAutoCutState(root, anchor) {
  const pointer = anchor.attrs?.[STATE];
  if (!pointer) return null;
  if (!/^[a-f0-9]{24}$/.test(pointer)) throw new HttpError(409, 'The Auto Cut state reference is invalid.');
  const text = await stateText(root, pointer).catch((error) => {
    if (error.code === 'ENOENT') throw new HttpError(409, 'The Auto Cut state for this clip is missing.');
    throw error;
  });
  if (hash(text) !== pointer) throw new HttpError(409, 'The Auto Cut state for this clip has changed.');
  const saved = JSON.parse(text);
  if (saved.version !== 1 || saved.original.id !== anchor.id) throw new HttpError(409, 'The Auto Cut state is incompatible.');
  return saved;
}

/**
 * The film's videos Auto Cut may cut: none of its own pieces (OWNER), none placed by Arrange B-roll or on its track,
 * none of the B-roll it made. Of several, the one already cut (it carries STATE) is the talking head: B-roll the person
 * laid over it does not make the film ambiguous.
 */
export function cuttableVideos(kindOf, tracks) {
  const videos = tracks.filter((track) => !track.attrs?.['data-promptcut-arrange-track']).flatMap((track) => track.clips)
    .filter((clip) => kindOf(clip) === 'video' && !clip.attrs?.[OWNER] && !clip.attrs?.['data-promptcut-arranged']
      && !clip.attrs?.['data-promptcut-broll-owner']);
  const cut = videos.filter((clip) => clip.attrs?.[STATE]);
  return cut.length === 1 ? cut : videos;
}
