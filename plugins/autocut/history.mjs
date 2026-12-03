import { library } from 'promptcut/plugin-server';
import { LEGACY_STORE, STORE } from './state.mjs';

async function keptIn(view) {
  const film = await library('film');
  const text = await view.text('film.html').catch(() => null);
  const { value } = film.readFilmFile(text ?? '');
  const held = new Map();
  for (const track of value?.tracks ?? []) for (const clip of track.clips) {
    const id = clip.attrs?.['data-promptcut-state'];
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
