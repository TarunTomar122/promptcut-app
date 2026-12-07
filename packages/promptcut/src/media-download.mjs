// @ts-check
import { fetchPublic } from './public-network.mjs';

export const MEDIA = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/ogg': 'ogv',
};

/** What a file's first bytes must be for each kind it may be. */
const MAGIC = /** @type {Record<string, (b: Buffer) => boolean>} */ ({
  png: (b) => b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
  jpg: (b) => b[0] === 255 && b[1] === 216 && b[2] === 255,
  gif: (b) => ['GIF87a', 'GIF89a'].includes(b.toString('ascii', 0, 6)),
  webp: (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
  avif: (b) => b.toString('ascii', 4, 8) === 'ftyp' && /avi[fs]/.test(b.toString('ascii', 8, 32)),
  mp4: (b) => b.toString('ascii', 4, 8) === 'ftyp',
  mov: (b) => ['ftyp', 'moov', 'mdat', 'wide'].includes(b.toString('ascii', 4, 8)),
  webm: (b) => b.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex')),
  ogv: (b) => b.toString('ascii', 0, 4) === 'OggS' && b.toString('ascii', 0, 100).includes('theora'),
  wav: (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE',
  flac: (b) => b.toString('ascii', 0, 4) === 'fLaC',
  ogg: (b) => b.toString('ascii', 0, 4) === 'OggS',
  m4a: (b) => b.toString('ascii', 4, 8) === 'ftyp',
  mp3: (b) => b.toString('ascii', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0),
});

/** @param {string} url @param {{ accept?: string, signal?: AbortSignal, request?: import('./public-network.mjs').publicRequest }} [options] */
export async function downloadAsset(url, { accept = '*/*', signal, request } = {}) {
  const got = await fetchPublic(url, { signal, request, accept, limit: 64 << 20,
    check: (type) => Object.hasOwn(MEDIA, type) && (accept === '*/*' || accept === type ||
      (accept.endsWith('/*') && type.startsWith(accept.slice(0, -1)))) });
  const ext = MEDIA[/** @type {keyof typeof MEDIA} */ (got.type)];
  if (!MAGIC[ext](got.bytes)) throw new Error('File bytes do not match the reported media type.');
  return { ...got, ext, dir: got.type.startsWith('video/') ? 'video' : 'image' };
}

/** Sound files a public search may hand back, by their reported type. */
export const AUDIO = {
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/ogg': 'ogg', 'application/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'audio/wave': 'wav', 'audio/vnd.wave': 'wav', 'audio/flac': 'flac', 'audio/x-flac': 'flac', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a',
};

/** A public sound file, its kind read from its bytes (an mp3 sent as audio/ogg is taken as mp3). @param {string} url @param {{ signal?: AbortSignal, request?: import('./public-network.mjs').publicRequest, limit?: number }} [options] */
export async function downloadAudio(url, { signal, request, limit = 16 << 20 } = {}) {
  const got = await fetchPublic(url, { signal, request, accept: 'audio/*', limit,
    check: (type) => Object.hasOwn(AUDIO, type) || type === 'application/octet-stream' });
  const ext = ['wav', 'flac', 'ogg', 'm4a', 'mp3'].find((kind) => MAGIC[kind](got.bytes));
  if (!ext) throw new Error('File bytes are not a sound file.');
  return { ...got, ext };
}
