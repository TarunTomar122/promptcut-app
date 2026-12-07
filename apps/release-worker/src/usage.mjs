/**
 * The spending guard, run once a day (wrangler.toml's cron): this month's R2 use on the account, from Cloudflare's
 * GraphQL Analytics API in one call. At 75% of R2's free allowance on any of storage, Class A or Class B operations,
 * it writes paused.json to the bucket, and the release server answers 503 { paused: true } until it is gone. Below
 * again (operations start over on the 1st of each month), it deletes it. At 95% on any of them it writes killed.json
 * instead, the hard stop: only `release:publish --unkill` (or deleting it by hand) lifts it, and while it is there the
 * cron does nothing more. At most one write a day.
 *
 * CF_ACCOUNT_ID (wrangler.toml), and the secret CF_ANALYTICS_TOKEN (a token with Account Analytics: Read), never logged.
 */
export const FREE = Object.freeze({ storageBytes: 10e9, classA: 1_000_000, classB: 10_000_000 });
export const SHARE = 0.75;
export const KILL_SHARE = 0.95;
export const PAUSED = 'paused.json';
export const KILLED = 'killed.json';

/* developers.cloudflare.com/r2/pricing: what each operation is billed as (deletes are free) */
const CLASS_A = new Set(['ListBuckets', 'PutBucket', 'ListObjects', 'PutObject', 'CopyObject', 'CompleteMultipartUpload', 'CreateMultipartUpload',
  'LifecycleStorageTierTransition', 'ListMultipartUploads', 'UploadPart', 'UploadPartCopy', 'ListParts', 'PutBucketEncryption', 'PutBucketCors',
  'PutBucketLifecycleConfiguration']);
const CLASS_B = new Set(['HeadBucket', 'HeadObject', 'GetObject', 'UsageSummary', 'GetBucketEncryption', 'GetBucketLocation', 'GetBucketCors',
  'GetBucketLifecycleConfiguration']);

const QUERY = `query R2Usage($accountTag: string!, $startDate: Time, $endDate: Time) {
  viewer { accounts(filter: { accountTag: $accountTag }) {
    r2OperationsAdaptiveGroups(limit: 10000, filter: { datetime_geq: $startDate, datetime_leq: $endDate }) { sum { requests } dimensions { actionType } }
    r2StorageAdaptiveGroups(limit: 10000, filter: { datetime_geq: $startDate, datetime_leq: $endDate }, orderBy: [datetime_DESC]) {
      max { payloadSize metadataSize } dimensions { datetime bucketName }
    }
  } }
}`;

/** This month's use: Class A and B operations so far, and storage (each bucket's largest this month, added up). */
export async function readUsage(env, { fetch: get = fetch, now = Date.now } = {}) {
  const at = new Date(now());
  const res = await get('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}` },
    body: JSON.stringify({ query: QUERY, variables: {
      accountTag: env.CF_ACCOUNT_ID, startDate: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)).toISOString(), endDate: at.toISOString(),
    } }),
  });
  const body = await res.json().catch(() => null);
  const account = body?.data?.viewer?.accounts?.[0];
  if (!res.ok || body?.errors?.length || !account) throw new Error(`analytics ${res.status}`);
  const usage = { storageBytes: 0, classA: 0, classB: 0 };
  for (const group of account.r2OperationsAdaptiveGroups ?? []) {
    const type = group.dimensions?.actionType;
    if (CLASS_A.has(type)) usage.classA += group.sum?.requests ?? 0;
    else if (CLASS_B.has(type)) usage.classB += group.sum?.requests ?? 0;
  }
  const buckets = new Map();
  for (const group of account.r2StorageAdaptiveGroups ?? []) {
    const bytes = (group.max?.payloadSize ?? 0) + (group.max?.metadataSize ?? 0);
    const name = group.dimensions?.bucketName ?? '';
    buckets.set(name, Math.max(buckets.get(name) ?? 0, bytes));
  }
  for (const bytes of buckets.values()) usage.storageBytes += bytes;
  return usage;
}

/** Which of storage, classA, classB are at `share` of the free allowance or past it. */
export const overLimits = (usage, share = SHARE) => Object.keys(FREE).filter((what) => usage[what] >= FREE[what] * share);

/** The daily check: stop for good at 95%, else pause or unpause; one write at most. */
export async function guardUsage(env, options = {}) {
  const now = options.now ?? Date.now;
  const usage = await readUsage(env, options);
  if (await env.RELEASES.head(KILLED)) return { usage, over: overLimits(usage), paused: true, killed: true };
  const kill = overLimits(usage, KILL_SHARE);
  if (kill.length) {
    await env.RELEASES.put(KILLED, JSON.stringify({ since: new Date(now()).toISOString(), by: 'cron', over: kill, usage }));
    return { usage, over: overLimits(usage), paused: true, killed: true };
  }
  const over = overLimits(usage);
  const paused = Boolean(await env.RELEASES.head(PAUSED));
  if (over.length && !paused) await env.RELEASES.put(PAUSED, JSON.stringify({ since: new Date(now()).toISOString(), over, usage }));
  else if (!over.length && paused) await env.RELEASES.delete(PAUSED);
  return { usage, over, paused: over.length > 0, killed: false };
}
