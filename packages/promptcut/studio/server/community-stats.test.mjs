import { test } from 'node:test';
import assert from 'node:assert/strict';
import { communityStats, countInstall } from './community-stats.mjs';

test('usage counts: read and kept well formed; an install sends the uid alone; off with PROMPTCUT_NO_STATS', async (t) => {
  const url = 'https://community.example.test/v1/community';
  process.env.PROMPTCUT_COMMUNITY_STATS = `${url}/stats`;
  process.env.PROMPTCUT_COMMUNITY_INSTALLS = `${url}/installs`;
  t.after(() => { delete process.env.PROMPTCUT_COMMUNITY_STATS; delete process.env.PROMPTCUT_COMMUNITY_INSTALLS; });
  const sent = [];
  const stats = await communityStats({ fetch: async () => new Response(JSON.stringify({ stats: { 'promptcut/replicate': { installs: 12 }, 'bad uid': { installs: 3 }, 'a/b': { installs: -1 } } })) });
  assert.deepEqual(stats, { 'promptcut/replicate': { installs: 12 } });
  countInstall('promptcut/replicate', { fetch: async (url, init) => { sent.push([String(url), init.body]); return new Response(null, { status: 204 }); } });
  countInstall('../etc', { fetch: async () => { sent.push('no'); return new Response(null); } });
  await new Promise((done) => setTimeout(done, 10));
  assert.deepEqual(sent, [['https://community.example.test/v1/community/installs', '{"uid":"promptcut/replicate"}']]);
  process.env.PROMPTCUT_NO_STATS = '1';
  try { countInstall('a/b', { fetch: async () => { sent.push('off'); return new Response(null); } }); assert.deepEqual(await communityStats(), {}); }
  finally { delete process.env.PROMPTCUT_NO_STATS; }
  assert.equal(sent.length, 1);
});
