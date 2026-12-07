/**
 * The app's license: a Dodo Payments license key, activated on this Mac (an `lki_…` instance), checked every 3 days. A
 * check that cannot reach Dodo keeps the app open for 14 days after the last good one. Reads no Electron module, so
 * `node --test` can use it: licensing.mjs gives it the sealed file and the window.
 *
 *   none → (activate) → ok ⇄ (check) → ok | locked
 *
 * Dodo's public license endpoints need no API key (docs.dodopayments.com/features/license-keys):
 *   POST /licenses/activate   { license_key, name }                       201 { id: 'lki_…', business_id, product: { product_id } } · 403 inactive · 404 unknown · 422 limit
 *   POST /licenses/validate   { license_key, license_key_instance_id }    200 { valid }
 *   POST /licenses/deactivate { license_key, license_key_instance_id }    200 · 403/404 instance or key unknown
 *
 * Only activate says which product a key is for, so with a release server (product.json `desktop.updatesUrl`) the
 * key is activated through it: it refuses a key of another product and signs the instance it allows (`token`), which
 * it asks for with each update check. Dodo's secret API key is never needed, and never in the app.
 *
 * All times are this Mac's clock, so they compare with each other, and the time kept never goes backwards (`seenAt`):
 * the clock set back by more than a few minutes locks the app (kept, through restarts and the clock set right again)
 * until Dodo says the key is good.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';

export const DODO_HOSTS = Object.freeze({ live: 'https://live.dodopayments.com', test: 'https://test.dodopayments.com' });
export const CHECK_EVERY_MS = 3 * 24 * 60 * 60_000;
export const GRACE_MS = 14 * 24 * 60 * 60_000;
/** the clock gone back by more than this (not a small correction): locked until Dodo answers */
export const ROLLBACK_MS = 10 * 60_000;
const TIMEOUT_MS = 10_000;

/** What the license screen says for each reason it is shown. */
export const LICENSE_WORDS = {
  none: 'Enter your license key to start using {name}.',
  unknown: 'That key wasn’t found. Check it and try again.',
  inactive: 'This key has expired or been turned off.',
  limit: 'This key is already used on another Mac. Deactivate it there ({name} → License… → Deactivate this Mac), or contact support.',
  revoked: 'Your license is no longer active.',
  grace: '{name} couldn’t check your license for 14 days. Connect to the internet and try again.',
  clock: 'This Mac’s clock went back, so {name} needs to check your license. Connect to the internet and try again.',
  offline: 'Couldn’t reach the license server. Check your connection and try again.',
  failed: 'Something went wrong checking the key. Try again in a minute.',
  broken: 'This copy of {name} can’t check licenses. Download it again.',
  product: 'This key is for a different product. Use your {name} key.',
};

/** `ABCD-…-WXYZ`: enough to tell keys apart, not enough to use one. */
export const maskKey = (key) => (key.length > 8 ? `${key.slice(0, 4)}••••${key.slice(-4)}` : '••••');

/**
 * Dodo's license endpoints. Each answer is `{ ok: true, … }` or `{ ok: false, reason }`, `reason` one of LICENSE_WORDS'
 * keys; `offline` is any answer that says nothing about the key (no network, a timeout, 429, a 5xx).
 * `productId`, `businessId`: what an activated key must be for (product.json `desktop.dodo`); unset, no key is, and no
 * kept license opens the app (`configured`: a build without them fails closed).
 * `activateUrl`: the release server's /activate, which activates with Dodo and checks the product itself.
 * @param {{ mode?: 'test' | 'live', productId?: string, businessId?: string, activateUrl?: string, fetch?: typeof fetch, host?: string }} options
 */
export function createDodo({ mode = 'live', productId = '', businessId = '', activateUrl = '', fetch: get = fetch, host = DODO_HOSTS[mode] ?? DODO_HOSTS.live } = {}) {
  async function post(url, body) {
    try {
      const res = await get(url, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    } catch {
      return { status: 0, body: null };
    }
  }
  const dodo = (path, body) => post(`${host}/licenses/${path}`, body);
  const failure = (status, byStatus) => ({ ok: false, reason: byStatus[status] ?? (status === 0 || status === 429 || status >= 500 ? 'offline' : 'failed') });
  return {
    configured: Boolean(productId && businessId),
    async activate(key, name) {
      const { status, body } = await (activateUrl ? post(activateUrl, { license_key: key, name }) : dodo('activate', { license_key: key, name }));
      if ((status === 200 || status === 201) && typeof body?.id === 'string') {
        if (!productId || !businessId || body.product?.product_id !== productId || body.business_id !== businessId) {
          /* not ours: the activation it just took is given back */
          await dodo('deactivate', { license_key: key, license_key_instance_id: body.id });
          return { ok: false, reason: 'product' };
        }
        return { ok: true, instance: body.id, token: typeof body.token === 'string' ? body.token : null };
      }
      return failure(status, { 403: body?.error === 'product' ? 'product' : 'inactive', 404: 'unknown', 422: 'limit' });
    },
    async validate(key, instance) {
      const { status, body } = await dodo('validate', { license_key: key, license_key_instance_id: instance });
      if (status === 200 && typeof body?.valid === 'boolean') return body.valid ? { ok: true } : { ok: false, reason: 'revoked' };
      return failure(status, { 403: 'revoked', 404: 'revoked' });
    },
    async deactivate(key, instance) {
      const { status } = await dodo('deactivate', { license_key: key, license_key_instance_id: instance });
      /* already gone on Dodo's side is gone */
      return status === 200 || status === 403 || status === 404 ? { ok: true } : failure(status, {});
    },
  };
}

/**
 * The license kept on this Mac: `{ key, instance, token, okAt, checkedAt, seenAt, locked }`, signed with a key made from
 * this Mac's hardware id (`machineId`) and sealed (Electron's safeStorage, in main.mjs). A file edited, or copied from
 * another Mac, fails the signature and counts as no license. Unreadable is none too.
 */
export function licenseFile({ file, seal, unseal, machineId }) {
  const secret = createHash('sha256').update(`promptcut-license\0${machineId}`).digest();
  const sign = (value) => createHmac('sha256', secret).update(JSON.stringify(value)).digest();
  return {
    read() {
      try {
        const { value, sig } = JSON.parse(unseal(readFileSync(file)));
        const given = Buffer.from(String(sig), 'base64');
        const good = given.length === 32 && timingSafeEqual(given, sign(value));
        return good && typeof value?.key === 'string' && typeof value?.instance === 'string' ? value : null;
      } catch { return null; }
    },
    write(value) { writeFileSync(file, seal(JSON.stringify({ value, sig: sign(value).toString('base64') })), { mode: 0o600 }); },
    clear() { rmSync(file, { force: true }); },
  };
}

/**
 * @param {{ store: { read: () => any, write: (value: any) => void, clear: () => void },
 *           dodo: ReturnType<typeof createDodo>, now?: () => number }} options
 */
export function createLicense({ store, dodo, now = Date.now }) {
  let kept = store.read();
  /** now, never earlier than a time already seen; a clock set back makes a check due */
  const clock = () => Math.max(now(), kept?.seenAt ?? 0);
  const inGrace = () => clock() - (kept?.okAt ?? 0) <= GRACE_MS;
  const rolledBack = () => Boolean(kept) && now() < (kept.seenAt ?? 0) - ROLLBACK_MS;
  const save = (patch) => { kept = { ...kept, ...patch }; kept.seenAt = Math.max(kept.seenAt ?? 0, now()); store.write(kept); };
  /** the clock gone back: locked, and kept so (a restart, or the clock set right again, does not open it) */
  const clockLock = () => { try { save({ locked: 'clock' }); } catch { /* locked for now all the same */ } return 'clock'; };
  /** why the license screen is shown, or null: the app may open. A launch starts as the last check ended. */
  let locked = !kept ? 'none' : !dodo.configured ? 'broken' : kept.locked ?? (rolledBack() ? clockLock() : inGrace() ? null : 'grace');

  return {
    /** `{ locked, key }`: `locked` a reason (LICENSE_WORDS) or null; `key` masked, for the License… dialog */
    state: () => ({ locked, key: kept ? maskKey(kept.key) : null }),
    /** the key, this Mac's instance and the release server's token for it, for update checks */
    credentials: () => (kept && !locked ? { key: kept.key, instance: kept.instance, token: kept.token ?? null } : null),
    /** a check is due: every CHECK_EVERY_MS, and whenever the clock went back */
    due: () => !kept || now() < (kept.seenAt ?? 0) || clock() - (kept.checkedAt ?? 0) >= CHECK_EVERY_MS,
    /** keep the time seen moving (licensing.mjs, hourly) */
    tick() { if (kept && now() > (kept.seenAt ?? 0)) { try { save({}); } catch { /* next tick */ } } },

    /** The key typed on the license screen, activated on this Mac (`device`: its name), and kept only then. */
    async activate(key, device) {
      const typed = String(key ?? '').trim();
      if (!typed) return { ok: false, reason: 'unknown' };
      const result = await dodo.activate(typed, device);
      if (!result.ok) return result;
      const at = now();
      const record = { key: typed, instance: result.instance, token: result.token, okAt: at, checkedAt: at, seenAt: at, locked: null };
      try {
        store.write(record);
      } catch {
        /* not kept here, so not taken there either: the key stays free for this Mac */
        await dodo.deactivate(typed, result.instance);
        return { ok: false, reason: 'failed' };
      }
      kept = record;
      locked = null;
      return { ok: true };
    },

    /**
     * Ask Dodo whether the key is still good. Not reached, the app stays open until GRACE_MS after the last good
     * answer. The key is kept whatever the answer: a subscription paid again makes it good again.
     */
    async check() {
      if (!kept) return { ok: false, reason: (locked = 'none') };
      if (!dodo.configured) return { ok: false, reason: (locked = 'broken') };
      const result = await dodo.validate(kept.key, kept.instance);
      if (result.ok) {
        /* Dodo's answer is the truth: what this Mac's clock said before (set ahead, or back) is forgotten */
        kept.seenAt = now();
        save({ okAt: now(), checkedAt: now(), locked: null });
        locked = null;
        return { ok: true };
      }
      if (result.reason === 'offline') {
        /* a key Dodo turned down stays turned down, and a clock set back stays locked, until Dodo says otherwise */
        if (!kept.locked && !rolledBack() && inGrace()) { locked = null; return { ok: true, offline: true }; }
        locked = kept.locked ?? (rolledBack() ? clockLock() : 'grace');
      } else {
        locked = result.reason;
        save({ checkedAt: clock(), locked });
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
