import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FREE, guardUsage, overLimits, readUsage } from './usage.mjs';

const NOW = Date.UTC(2026, 11, 7, 6, 0, 0);
const GB = 1e9;

/** Cloudflare's GraphQL answer for this month: operations by action, storage by bucket and time */
function analytics({ classA = 0, classB = 0, deletes = 0, storage = [[1 * GB, 0]] } = {}) {
  return {
    data: { viewer: { accounts: [{
      r2OperationsAdaptiveGroups: [
        { sum: { requests: classA }, dimensions: { actionType: 'PutObject' } },
        { sum: { requests: classB }, dimensions: { actionType: 'GetObject' } },
        { sum: { requests: deletes }, dimensions: { actionType: 'DeleteObject' } },
      ],
      r2StorageAdaptiveGroups: storage.flatMap(([a, b], i) => [
        { max: { payloadSize: a, metadataSize: 1000 }, dimensions: { datetime: `2026-12-0${i + 1}T00:00:00Z`, bucketName: 'promptcut-releases' } },
        { max: { payloadSize: b, metadataSize: 0 }, dimensions: { datetime: `2026-12-0${i + 1}T00:00:00Z`, bucketName: 'other' } },
      ]),
    }] } },
    errors: null,
  };
}

/** the bucket's paused.json, and each write */
function fakeBucket(paused = false, killed = false) {
  const writes = [];
  const there = new Set([...(paused ? ['paused.json'] : []), ...(killed ? ['killed.json'] : [])]);
  return {
    writes, there,
    head: async (key) => (there.has(key) ? { key } : null),
    put: async (key, body) => { writes.push(['put', key, JSON.parse(body)]); there.add(key); },
    delete: async (key) => { writes.push(['delete', key]); there.delete(key); },
  };
}

function run(answer, { paused = false, killed = false } = {}) {
  const calls = [];
  const RELEASES = fakeBucket(paused, killed);
  const env = { CF_ACCOUNT_ID: 'acct-1', CF_ANALYTICS_TOKEN: 'tok-secret', RELEASES };
  const fetch = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return Response.json(answer); };
  return { env, calls, RELEASES, fetch, guard: () => guardUsage(env, { fetch, now: () => NOW }) };
}

test('one GraphQL call for this month, with the token as a bearer; Class A, B and storage added up', async () => {
  const r = run(analytics({ classA: 1200, classB: 34000, deletes: 9_999_999, storage: [[2 * GB, 1 * GB], [3 * GB, 0]] }));
  const usage = await readUsage(r.env, { fetch: r.fetch, now: () => NOW });
  assert.deepEqual(usage, { storageBytes: 3 * GB + 1000 + 1 * GB, classA: 1200, classB: 34000 }, 'deletes are free; each bucket at its largest');
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].url, 'https://api.cloudflare.com/client/v4/graphql');
  assert.equal(r.calls[0].init.headers.authorization, 'Bearer tok-secret');
  assert.deepEqual(r.calls[0].body.variables, { accountTag: 'acct-1', startDate: '2026-12-01T00:00:00.000Z', endDate: '2026-12-07T06:00:00.000Z' });
});

test('75% of the free allowance on any of the three pauses: storage 7.5 GB, Class A 750k, Class B 7.5M', () => {
  const under = { storageBytes: 7.5 * GB - 1, classA: 749_999, classB: 7_499_999 };
  assert.deepEqual(overLimits(under), []);
  assert.deepEqual(overLimits({ ...under, storageBytes: 7.5 * GB }), ['storageBytes']);
  assert.deepEqual(overLimits({ ...under, classA: 750_000 }), ['classA']);
  assert.deepEqual(overLimits({ ...under, classB: 7_500_000 }), ['classB']);
  assert.deepEqual(FREE, { storageBytes: 10e9, classA: 1_000_000, classB: 10_000_000 });
});

test('over: paused.json is written once; the next days write nothing more', async () => {
  const r = run(analytics({ classB: 8_000_000 }));
  assert.deepEqual((await r.guard()).over, ['classB']);
  assert.equal(r.RELEASES.writes.length, 1);
  assert.deepEqual(r.RELEASES.writes[0].slice(0, 2), ['put', 'paused.json']);
  assert.deepEqual(r.RELEASES.writes[0][2].over, ['classB']);
  await r.guard();
  assert.equal(r.RELEASES.writes.length, 1);
});

test('back under (a new month), the pause is removed; under and not paused, nothing is written', async () => {
  const r = run(analytics({ classB: 10 }), { paused: true });
  assert.equal((await r.guard()).paused, false);
  assert.deepEqual(r.RELEASES.writes, [['delete', 'paused.json']]);
  const quiet = run(analytics({ classB: 10 }));
  await quiet.guard();
  assert.deepEqual(quiet.RELEASES.writes, []);
});

test('an answer that is not usage (a bad token) changes nothing and fails the run', async () => {
  const r = run({ data: null, errors: [{ message: 'not authorized' }] }, { paused: true });
  await assert.rejects(r.guard(), /analytics/);
  assert.deepEqual(r.RELEASES.writes, []);
});

test('at 95% of any of the three, the cron writes killed.json (one write), and from then on writes nothing', async () => {
  const r = run(analytics({ classA: 950_000 }), { paused: true });
  const result = await r.guard();
  assert.equal(result.killed, true);
  assert.equal(r.RELEASES.writes.length, 1);
  assert.deepEqual(r.RELEASES.writes[0].slice(0, 2), ['put', 'killed.json']);
  assert.deepEqual(r.RELEASES.writes[0][2].over, ['classA']);
  assert.equal(r.RELEASES.writes[0][2].by, 'cron');
  await r.guard();
  assert.equal(r.RELEASES.writes.length, 1);
});

test('killed stays killed: back under, the cron leaves killed.json (only --unkill lifts it)', async () => {
  const r = run(analytics({ classB: 10 }), { paused: true, killed: true });
  assert.equal((await r.guard()).killed, true);
  assert.deepEqual(r.RELEASES.writes, []);
  assert.ok(r.RELEASES.there.has('killed.json'));
});

test('94.9% pauses, it does not kill', async () => {
  const r = run(analytics({ storage: [[0.949 * 10e9, 0]] }));
  const result = await r.guard();
  assert.deepEqual([result.paused, result.killed], [true, false]);
  assert.deepEqual(r.RELEASES.writes.map((w) => w[1]), ['paused.json']);
});
