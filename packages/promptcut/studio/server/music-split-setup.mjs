// @ts-check
/**
 * The music model (src/music-split.mjs), as Settings → General → Copying videos shows it: downloaded only when the
 * person asks (39 MB), its progress asked again while it comes, and thrown away on Remove. Once it is here, "Make it
 * like this video" takes a talking-head video's music out from under its voice and lays it under the person's.
 *
 *   GET    /api/music-split-setup     where it stands: { name, bytes, ready, received?, error? }
 *   POST   /api/music-split-setup     downloaded now
 *   DELETE /api/music-split-setup     its download stopped, its files thrown away
 */
import { fetchMusicSplit, musicSplitState, removeMusicSplit } from '../../src/music-split.mjs';
import { HttpError, json } from './http.mjs';

/** @param {import('./http.mjs').Req} req @param {import('./http.mjs').Res} res @param {string[]} parts */
export async function musicSplitSetupRoute(req, res, parts) {
  if (parts.length) throw new HttpError(404, 'No such music setup action.');
  if (req.method === 'POST') {
    if (!musicSplitState().ready) void fetchMusicSplit();
  } else if (req.method === 'DELETE') {
    await removeMusicSplit();
  } else if (req.method !== 'GET') throw new HttpError(404, 'No such music setup action.');
  return json(res, 200, musicSplitState());
}
