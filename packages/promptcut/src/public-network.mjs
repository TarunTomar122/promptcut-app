// @ts-check
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request as http } from 'node:http';
import { request as https } from 'node:https';

import { isLocalHost } from './local-host.mjs';

export { isLocalHost };

/** @param {string | URL} address */
export function publicUrl(address) {
  const url = new URL(address);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || isLocalHost(url.hostname)) {
    throw new Error('Only public HTTP(S) URLs without credentials are allowed.');
  }
  return url;
}

/** Resolve once and pass the checked address directly to the connection.
 * @param {string} hostname @param {typeof lookup} resolve @param {AbortSignal} [signal]
 */
export async function resolvePublic(hostname, resolve = lookup, signal) {
  signal?.throwIfAborted();
  if (isLocalHost(hostname)) throw new Error('Private network addresses are blocked.');
  const host = hostname.replace(/^\[|\]$/g, '');
  const family = isIP(host);
  let addresses;
  if (family) addresses = [{ address: host, family }];
  else {
    const pending = resolve(host, { all: true });
    const abort = () => rejectLookup(signal?.reason);
    let rejectLookup = (/** @type {unknown} */ _reason) => {};
    const stopped = new Promise((_, reject) => { rejectLookup = reject; });
    signal?.addEventListener('abort', abort, { once: true });
    try { addresses = /** @type {import('node:dns').LookupAddress[]} */ (await Promise.race([pending, stopped])); }
    finally { signal?.removeEventListener('abort', abort); }
    signal?.throwIfAborted();
  }
  if (!addresses.length || addresses.some(({ address, family }) => {
    if (family === 4) return isLocalHost(address) || /^(192\.0\.|192\.88\.99\.|198\.(18|19)\.|198\.51\.100\.|203\.0\.113\.)/.test(address);
    // Global unicast only. Exclude transition and special-purpose prefixes.
    return !/^[23][0-9a-f]{3}:/i.test(address) || /^(2001:(?:[0-9a-f]{1,2}|db8):|2002:)/i.test(address);
  })) throw new Error('Private or reserved network addresses are blocked.');
  return addresses.find((a) => a.family === 4) ?? addresses[0];
}

/** @param {URL} url @param {{ signal?: AbortSignal, method?: string, headers?: import('node:http').OutgoingHttpHeaders }} options */
export async function publicRequest(url, { signal, method = 'GET', headers } = {}) {
  const { address, family } = await resolvePublic(url.hostname, lookup, signal);
  signal?.throwIfAborted();
  return new Promise((/** @type {(r: import('node:http').IncomingMessage) => void} */ done, fail) => {
    const request = (url.protocol === 'https:' ? https : http)(url, {
      method, signal, headers, agent: false, family,
      lookup: (_host, options, callback) => {
        if (options.all) callback(null, [{ address, family }]);
        else callback(null, address, family);
      },
    }, done);
    request.on('error', fail);
    request.end();
  });
}

/** @param {string | URL} address @param {{ signal?: AbortSignal, accept?: string, limit: number, check?: (type: string) => boolean, request?: typeof publicRequest }} options */
export async function fetchPublic(address, { signal, accept = '*/*', limit, check, request = publicRequest }) {
  let url = publicUrl(address);
  const timeout = AbortSignal.timeout(25_000);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  for (let hops = 0; hops < 6; hops++) {
    const response = await request(url, { signal: stop, headers: { accept, 'user-agent': 'Promptcut/0.5.1 (https://promptcut.pro)' } });
    try {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        url = publicUrl(new URL(response.headers.location, url));
        continue;
      }
      if (status !== 200) throw Object.assign(new Error(`${url.hostname} returned HTTP ${status}.`), { status });
      const type = (response.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (check && !check(type)) throw new Error(`Unsupported content type: ${type || 'missing'}.`);
      if (Number(response.headers['content-length']) > limit) throw new Error(`Response exceeds ${limit} bytes.`);
      const chunks = [];
      let size = 0;
      for await (const chunk of response) {
        size += chunk.length;
        if (size > limit) throw new Error(`Response exceeds ${limit} bytes.`);
        chunks.push(chunk);
      }
      return { bytes: Buffer.concat(chunks), type, url: url.href };
    } finally {
      response.destroy();
    }
  }
  throw new Error('Too many redirects.');
}
