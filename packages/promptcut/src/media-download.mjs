// @ts-check
import { fetchPublic } from './public-network.mjs';

export const MEDIA = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/ogg': 'ogv',
};

/** @param {string} url @param {{ accept?: string, signal?: AbortSignal, request?: import('./public-network.mjs').publicRequest }} [options] */
export async function downloadAsset(url, { accept = '*/*', signal, request } = {}) {
  const got = await fetchPublic(url, { signal, request, accept, limit: 64 << 20,
    check: (type) => Object.hasOwn(MEDIA, type) && (accept === '*/*' || accept === type ||
      (accept.endsWith('/*') && type.startsWith(accept.slice(0, -1)))) });
  const ext = MEDIA[/** @type {keyof typeof MEDIA} */ (got.type)];
  const b = got.bytes;
  const ascii = (/** @type {number} */ from, /** @type {number} */ to) => b.toString('ascii', from, to);
  const matches = {
    png: b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
    jpg: b[0] === 255 && b[1] === 216 && b[2] === 255,
    gif: ['GIF87a', 'GIF89a'].includes(ascii(0, 6)),
    webp: ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP',
    avif: ascii(4, 8) === 'ftyp' && /avi[fs]/.test(ascii(8, 32)),
    mp4: ascii(4, 8) === 'ftyp',
    mov: ['ftyp', 'moov', 'mdat', 'wide'].includes(ascii(4, 8)),
    webm: b.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex')),
    ogv: ascii(0, 4) === 'OggS' && ascii(0, 100).includes('theora'),
  };
  if (!matches[/** @type {keyof typeof matches} */ (ext)]) throw new Error('File bytes do not match the reported media type.');
  return { ...got, ext, dir: got.type.startsWith('video/') ? 'video' : 'image' };
}
