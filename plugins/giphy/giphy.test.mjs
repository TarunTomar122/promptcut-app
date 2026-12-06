import assert from 'node:assert/strict';
import { test } from 'node:test';
import provider from './giphy.mjs';

test('GIPHY discovers GIFs through its keyed API and returns attribution without exporting files', async () => {
  const page = 'https://example.com/reaction';
  const signal = new AbortController().signal;
  const result = await provider.run('gif-search', { prompt: 'mind blown', preview: true }, {
    signal, say: () => {}, door: { fetch: async (address) => {
      const url = new URL(address);
      assert.equal(url.hostname, 'api.giphy.com');
      assert.equal(url.pathname, '/v1/gifs/search');
      assert.equal(url.searchParams.get('api_key'), '{key}');
      assert.equal(url.searchParams.get('q'), 'mind blown');
      return Response.json({ data: [{ url: page, title: 'Surprised' }] });
    } },
  });
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.receipt.gifs, [{ page, title: 'Surprised', author: null, attribution: 'Powered by GIPHY' }]);
});
