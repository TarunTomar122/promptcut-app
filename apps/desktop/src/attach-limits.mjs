// @ts-check
/**
 * What Studio may hand to the message being written (lib/host.ts `attach`: a frame marked on the viewer): a few
 * pictures, each a PNG, JPEG or WebP no bigger than ATTACH_MAX_BYTES, whose bytes are what their type says. Checked in
 * the window before anything is copied (shell/bridge.ts) and again as each is kept in the project (chat-store.mjs
 * saveAttachment with `picture`). Any plugin's page code can call `attach`, so a request that breaks a rule is refused
 * whole. Pure, for the window, the app and `node --test` alike.
 */

export const ATTACH_MAX_FILES = 4;
export const ATTACH_MAX_BYTES = 25 * 1024 * 1024;
/** the words after the pills, at most */
export const ATTACH_MAX_TEXT = 500;
export const ATTACH_TYPES = /** @type {const} */ (['image/png', 'image/jpeg', 'image/webp']);

/**
 * The picture type the bytes are, by their first bytes; null when they are none of ATTACH_TYPES.
 * @param {Uint8Array} b @returns {typeof ATTACH_TYPES[number] | null}
 */
export function pictureType(b) {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

/** @param {unknown} bytes @returns {Uint8Array | null} */
export const bytesOf = (bytes) => (bytes instanceof Uint8Array ? bytes : bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : null);

/**
 * Why a picture may not be kept (null: it may): empty, too big, or not a picture of the types taken.
 * @param {unknown} bytes @param {string} [type] the type it says it is, when it says one
 * @returns {string | null}
 */
export function pictureProblem(bytes, type) {
  const b = bytesOf(bytes);
  if (!b || !b.length) return 'the file is empty';
  if (b.length > ATTACH_MAX_BYTES) return `a picture handed to the chat is at most ${ATTACH_MAX_BYTES / 1024 / 1024} MB`;
  const found = pictureType(b);
  if (!found) return 'only a PNG, JPEG or WebP picture can be handed to the chat';
  if (type !== undefined && type !== found) return `the file says it is ${String(type).slice(0, 40)} but is ${found}`;
  return null;
}

/**
 * A request to `attach` as it may be passed on (its files' bytes not copied), or why it is refused.
 * @param {unknown} request
 * @returns {{ files: Array<{ name: string, type: string, bytes: ArrayBuffer }>, text?: string } | { error: string }}
 */
export function readAttach(request) {
  if (!request || typeof request !== 'object') return { error: 'attach takes { files, text }' };
  const { files, text } = /** @type {{ files?: unknown, text?: unknown }} */ (request);
  if (!Array.isArray(files) || !files.length) return { error: 'attach needs at least one file' };
  if (files.length > ATTACH_MAX_FILES) return { error: `attach takes at most ${ATTACH_MAX_FILES} files` };
  /** @type {Array<{ name: string, type: string, bytes: ArrayBuffer }>} */
  const out = [];
  for (const file of files) {
    const f = /** @type {{ name?: unknown, type?: unknown, bytes?: unknown } | null} */ (file && typeof file === 'object' ? file : null);
    if (!f || typeof f.name !== 'string' || !f.name.trim() || f.name.length > 200) return { error: 'each file needs a name' };
    if (typeof f.type !== 'string' || !(/** @type {readonly string[]} */ (ATTACH_TYPES)).includes(f.type)) return { error: 'only PNG, JPEG or WebP pictures can be attached' };
    if (!(f.bytes instanceof ArrayBuffer)) return { error: 'each file\'s bytes are an ArrayBuffer' };
    const problem = pictureProblem(f.bytes, f.type);
    if (problem) return { error: problem };
    out.push({ name: f.name, type: f.type, bytes: f.bytes });
  }
  if (text !== undefined && typeof text !== 'string') return { error: 'the words are text' };
  return { files: out, ...(typeof text === 'string' && text ? { text: text.slice(0, ATTACH_MAX_TEXT) } : {}) };
}
