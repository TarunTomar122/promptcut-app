// @ts-check
/** Local access to previously saved recordings and previews. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError, json, readJson } from './http.mjs';
import { keepVoice, removeVoice, voiceAssets, voiceFolder, VOICE_UID } from './voice-store.mjs';

const TYPES = { wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', m4a: 'audio/mp4' };
export const SAMPLE_INPUT = 'voice-sample.wav';

/** @param {import('./voice-store.mjs').VoiceAsset} asset */
function shown(asset) {
  return { provider: asset.provider, id: `my:${asset.uid}`, uid: asset.uid, name: asset.name, language: asset.language,
    gender: null, age: null, accent: null, description: null, tags: [], sample: null,
    previewUrl: asset.preview ? `/api/voices/${asset.uid}/audio` : null, mine: true, available: false,
    status: asset.status, models: asset.models, created: asset.created, updated: asset.updated, kind: asset.kind, problem: asset.problem ?? null,
    ...(asset.engine ? { engine: asset.engine } : {}) };
}

/** @param {import('./http.mjs').Req} req @param {import('./http.mjs').Res} res @param {string[]} parts */
export async function voicesRoute(req, res, parts) {
  if (!parts.length && req.method === 'GET') return json(res, 200, { voices: voiceAssets().map(shown), services: [] });
  const asset = voiceAssets().find((v) => v.uid === parts[0]);
  if (!asset || !VOICE_UID.test(parts[0] ?? '')) throw new HttpError(404, 'This voice was not found.');
  if (parts.length === 2 && parts[1] === 'audio' && req.method === 'GET') {
    if (!asset.preview || !/^preview\.(wav|mp3|ogg|m4a)$/.test(asset.preview)) throw new HttpError(404, 'This voice has no preview yet.');
    const bytes = await readFile(join(voiceFolder(asset.uid), asset.preview));
    res.writeHead(200, { 'content-type': TYPES[/** @type {keyof typeof TYPES} */ (asset.preview.split('.').pop() ?? 'mp3')], 'cache-control': 'private, no-store' });
    return res.end(bytes);
  }
  if (parts.length === 1 && req.method === 'PATCH') {
    const body = await readJson(req);
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
    if (!name) throw new HttpError(400, 'Name the voice.');
    asset.name = name;
    await keepVoice(asset);
    return json(res, 200, { voice: shown(asset) });
  }
  if (parts.length === 1 && req.method === 'DELETE') {
    await removeVoice(asset.uid);
    return json(res, 200, {});
  }
  throw new HttpError(404, 'No such voice action.');
}
