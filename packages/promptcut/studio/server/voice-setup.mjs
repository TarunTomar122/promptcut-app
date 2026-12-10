// @ts-check
/**
 * The voice model (src/voice-model.mjs), as Settings → General → Voice-over shows it: downloaded only when the person
 * asks (about 120 MB), its progress asked again while it comes, and thrown away on Remove. Once it is here, Local
 * services speaks voice-overs (`promptcut get tts`) and lists its voices (`get voice`).
 *
 *   GET    /api/voice-setup     where it stands: { name, bytes, ready, received?, error? }
 *   POST   /api/voice-setup     downloaded now
 *   DELETE /api/voice-setup     its download stopped, its files thrown away
 */
import { fetchVoiceModel, removeVoiceModel, voiceModelState } from '../../src/voice-model.mjs';
import { HttpError, json } from './http.mjs';
import { localModelsChanged } from './providers/index.mjs';

/** @param {import('./http.mjs').Req} req @param {import('./http.mjs').Res} res @param {string[]} parts */
export async function voiceSetupRoute(req, res, parts) {
  if (parts.length) throw new HttpError(404, 'No such voice setup action.');
  if (req.method === 'POST') {
    if (!voiceModelState().ready) void fetchVoiceModel(localModelsChanged);
  } else if (req.method === 'DELETE') {
    await removeVoiceModel();
    await localModelsChanged();
  } else if (req.method !== 'GET') throw new HttpError(404, 'No such voice setup action.');
  return json(res, 200, voiceModelState());
}
