import assert from 'node:assert/strict';
import { test } from 'node:test';
import provider from './klipy.mjs';

test('KLIPY discovers GIFs through its keyed API and returns attribution without exporting files', async () => {
  const page = 'https://example.com/reaction';
  const signal = new AbortController().signal;
  const result = await provider.run('gif-search', { prompt: 'mind blown', preview: true }, {
    signal, say: () => {}, door: { fetch: async (address) => {
      const url = new URL(address);
      assert.equal(url.hostname, 'api.klipy.com');
      assert.equal(url.pathname, '/v2/search');
      assert.equal(url.searchParams.get('key'), '{key}');
      assert.equal(url.searchParams.get('q'), 'mind blown');
      return Response.json({ results: [{ itemurl: page, content_description: 'Surprised' }] });
    } },
  });
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.receipt.gifs, [{ page, title: 'Surprised', author: null, attribution: 'Powered by KLIPY' }]);
});
