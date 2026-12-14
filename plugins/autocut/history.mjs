import { library } from 'promptcut/plugin-server';
import { LEGACY_STORE, STATE, STORE } from './state.mjs';

/* film-doc lowercases attribute names and never decodes them, so a film.html without this text (in any case) has no
   clip with the attribute: nothing to parse. */
const MENTIONS_STATE = new RegExp(STATE, 'i');

async function keptIn(view) {
  const held = new Map();
  const text = await view.text('film.html').catch(() => null);
  if (!text || !MENTIONS_STATE.test(text)) return held;
  const film = await library('film');
  /* status has usually just read this same text for the film's own files: reuse that view, else read it */
  const { value } = film.heldSnapshot?.(text) ?? film.readFilmFile(text);
  for (const track of value?.tracks ?? []) for (const clip of track.clips) {
    const id = clip.attrs?.[STATE];
    if (!id || !/^[a-f0-9]{24}$/.test(id)) continue;
    for (const folder of [STORE, LEGACY_STORE]) {
      const path = `${folder}/${id}.json`;
      const size = await view.size(path).catch(() => null);
      if (size != null) { held.set(path, size); break; }
    }
  }
  return held;
}

export const history = {
  kept: async (root) => keptIn((await library('film')).folderView(root)),
  keptIn,
};
