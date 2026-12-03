// @ts-check
/* Pure (no Node built-ins): the desktop shell's page bundles it through apps/desktop/src/browser-policy.mjs. */
/**
 * Whether a host is this computer or its network: loopback, the private and link-local ranges, carrier-grade NAT, the
 * unspecified address, and the names that only resolve there. `hostname` as a URL gives it (a number written any way
 * is already dotted there: `http://2130706433/` is 127.0.0.1).
 * @param {string} hostname
 */
export function isLocalHost(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || /\.(localhost|local|internal|lan|home|home\.arpa|localdomain|intranet|corp)$/.test(host)) return true;
  /* a single label (`http://printer/`) resolves on the network only */
  if (!host.includes('.') && !host.includes(':') && !host.startsWith('[')) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) return localV4(v4.slice(1).map(Number));
  if (host.startsWith('[') && host.endsWith(']')) return localV6(host.slice(1, -1));
  return false;
}

/** @param {number[]} parts */
function localV4([a, b]) {
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

/** @param {string} address an IPv6 address as a URL writes it (compressed, lowercase) */
function localV6(address) {
  if (address === '::' || address === '::1') return true;
  /* an IPv4 address inside one (`::ffff:7f00:1`, `::ffff:127.0.0.1`, `64:ff9b::…`) */
  const dotted = /:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
  if (dotted) return localV4(dotted.slice(1).map(Number));
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(address);
  if (mapped) { const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16); return localV4([hi >> 8, hi & 255, lo >> 8, lo & 255]); }
  const first = parseInt(address.split(':')[0] || '0', 16);
  /* unique local fc00::/7, link-local fe80::/10 */
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
}
