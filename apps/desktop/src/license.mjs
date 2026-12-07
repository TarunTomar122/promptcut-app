/**
 * The app's license: a Dodo Payments license key, activated on this Mac (an `lki_…` instance), checked on start and
 * every 3 days. A check that cannot reach Dodo keeps the app open for 14 days after the last good one. Reads no
 * Electron module, so `node --test` can use it: licensing.mjs gives it the sealed file and the window.
 *
 *   none → (activate) → ok ⇄ (check) → ok | locked
 *
 * Dodo's public license endpoints need no API key (docs.dodopayments.com/features/license-keys):
 *   POST /licenses/activate   { license_key, name }                       201 { id: 'lki_…', business_id, product: { product_id } } · 403 inactive · 404 unknown · 422 limit
 *   POST /licenses/validate   { license_key, license_key_instance_id }    200 { valid }
 *   POST /licenses/deactivate { license_key, license_key_instance_id }    200 · 403/404 instance or key unknown
 *
 * Only activate says which product a key is for: a key of another product (of the same business) is refused there,
 * and its new activation given back. Validate answers only `valid`; the instance it checks is one activated for this
 * product. Dodo's secret API key is never needed, and never in the app.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';

export const DODO_HOSTS = Object.freeze({ live: 'https://live.dodopayments.com', test: 'https://test.dodopayments.com' });
export const CHECK_EVERY_MS = 3 * 24 * 60 * 60_000;
export const GRACE_MS = 14 * 24 * 60 * 60_000;
const TIMEOUT_MS = 10_000;

/** What the license screen says for each reason it is shown. */
export const LICENSE_WORDS = {
  none: 'Enter your license key to start using {name}.',
  unknown: 'That key wasn’t found. Check it and try again.',
  inactive: 'This key has expired or been turned off.',
  limit: 'This key is already used on another Mac. Deactivate it there ({name} → License… → Deactivate this Mac), or contact support.',
  revoked: 'Your license is no longer active.',
  grace: '{name} couldn’t check your license for 14 days. Connect to the internet and try again.',
  offline: 'Couldn’t reach the license server. Check your connection and try again.',
  failed: 'Something went wrong checking the key. Try again in a minute.',
  product: 'This key is for a different product. Use your {name} key.',
};

/** `ABCD-…-WXYZ`: enough to tell keys apart, not enough to use one. */
export const maskKey = (key) => (key.length > 8 ? `${key.slice(0, 4)}••••${key.slice(-4)}` : '••••');

/**
 * Dodo's license endpoints. Each answer is `{ ok: true, … }` or `{ ok: false, reason }`, `reason` one of LICENSE_WORDS'
 * keys; `offline` is any answer that says nothing about the key (no network, a timeout, Dodo's own 5xx).
 * `productId`, `businessId`: what an activated key must be for (product.json `desktop.dodo`); unset, any.
 * @param {{ mode?: 'test' | 'live', productId?: string, businessId?: string, fetch?: typeof fetch, host?: string }} options
 */
export function createDodo({ mode = 'live', productId = '', businessId = '', fetch: get = fetch, host = DODO_HOSTS[mode] ?? DODO_HOSTS.live } = {}) {
  async function post(path, body) {
    try {
      const res = await get(`${host}/licenses/${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    } catch {
      return { status: 0, body: null };
    }
  }
  const failure = (status, byStatus) => ({ ok: false, reason: byStatus[status] ?? (status === 0 || status >= 500 ? 'offline' : 'failed') });
  return {
    async activate(key, name) {
      const { status, body } = await post('activate', { license_key: key, name });
      if ((status === 200 || status === 201) && typeof body?.id === 'string') {
        if ((productId && body.product?.product_id !== productId) || (businessId && body.business_id !== businessId)) {
          /* not ours: the activation it just took is given back */
          await post('deactivate', { license_key: key, license_key_instance_id: body.id });
          return { ok: false, reason: 'product' };
        }
        return { ok: true, instance: body.id };
      }
      return failure(status, { 403: 'inactive', 404: 'unknown', 422: 'limit' });
    },
    async validate(key, instance) {
      const { status, body } = await post('validate', { license_key: key, license_key_instance_id: instance });
      if (status === 200 && typeof body?.valid === 'boolean') return body.valid ? { ok: true } : { ok: false, reason: 'revoked' };
      return failure(status, { 403: 'revoked', 404: 'revoked' });
    },
    async deactivate(key, instance) {
      const { status } = await post('deactivate', { license_key: key, license_key_instance_id: instance });
      /* already gone on Dodo's side is gone */
      return status === 200 || status === 403 || status === 404 ? { ok: true } : failure(status, {});
    },
  };
}

/**
 * The license kept on this Mac: `{ key, instance, okAt, checkedAt, locked }`, sealed (Electron's safeStorage, in main.mjs) in
 * one file of the app's data folder. Unreadable is none.
 */
export function licenseFile({ file, seal, unseal }) {
  return {
    read() {
      try {
        const kept = JSON.parse(unseal(readFileSync(file)));
        return typeof kept?.key === 'string' && typeof kept?.instance === 'string' ? kept : null;
      } catch { return null; }
    },
    write(value) { writeFileSync(file, seal(JSON.stringify(value)), { mode: 0o600 }); },
    clear() { rmSync(file, { force: true }); },
  };
}

/**
 * @param {{ store: { read: () => any, write: (value: any) => void, clear: () => void },
 *           dodo: ReturnType<typeof createDodo>, now?: () => number }} options
 */
export function createLicense({ store, dodo, now = Date.now }) {
  let kept = store.read();
  /** why the license screen is shown, or null: the app may open. A launch starts as the last check ended. */
  let locked = !kept ? 'none' : kept.locked ?? (now() - (kept.okAt ?? 0) > GRACE_MS ? 'grace' : null);
  const save = (patch) => { kept = { ...kept, ...patch }; store.write(kept); };

  return {
    /** `{ locked, key }`: `locked` a reason (LICENSE_WORDS) or null; `key` masked, for the License… dialog */
    state: () => ({ locked, key: kept ? maskKey(kept.key) : null }),
    /** the key and this Mac's instance, for the update server */
    credentials: () => (kept && !locked ? { key: kept.key, instance: kept.instance } : null),
    /** a check is due (start, then every CHECK_EVERY_MS) */
    due: () => !kept || now() - (kept.checkedAt ?? 0) >= CHECK_EVERY_MS,

    /** The key typed on the license screen, activated on this Mac (`device`: its name). */
    async activate(key, device) {
      const typed = String(key ?? '').trim();
      if (!typed) return { ok: false, reason: 'unknown' };
      const result = await dodo.activate(typed, device);
      if (!result.ok) return result;
      kept = null;
      save({ key: typed, instance: result.instance, okAt: now(), checkedAt: now() });
      locked = null;
      return { ok: true };
    },

    /**
     * Ask Dodo whether the key is still good. Not reached, the app stays open until GRACE_MS after the last good
     * answer. The key is kept whatever the answer: a subscription paid again makes it good again.
     */
    async check() {
      if (!kept) return { ok: false, reason: (locked = 'none') };
      const result = await dodo.validate(kept.key, kept.instance);
      if (result.ok) { save({ okAt: now(), checkedAt: now(), locked: null }); locked = null; return { ok: true }; }
      if (result.reason === 'offline') {
        if (now() - (kept.okAt ?? 0) <= GRACE_MS) { locked = null; return { ok: true, offline: true }; }
        locked = 'grace';
      } else {
        locked = result.reason;
        save({ checkedAt: now(), locked });
      }
      return { ok: false, reason: locked };
    },

    /** "Deactivate this Mac": frees the activation on Dodo, then forgets the key here. */
    async deactivate() {
      if (!kept) return { ok: true };
      const result = await dodo.deactivate(kept.key, kept.instance);
      if (!result.ok) return result;
      store.clear();
      kept = null;
      locked = 'none';
      return { ok: true };
    },
  };
}
