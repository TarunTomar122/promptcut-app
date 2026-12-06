// @ts-check
import { call, needed, service, text } from 'promptcut/service';

/** @type {import('promptcut/service').Provider} */
const definition = {
  id: 'klipy', name: 'KLIPY', env: 'KLIPY_API_KEY', verbs: ['gif-search'],
  key: { hosts: ['api.klipy.com'] }, keysUrl: 'https://partner.klipy.com/', billingUrl: 'https://partner.klipy.com/', pricingUrl: 'https://klipy.com/developers',
  async run(_verb, args, ctx) {
    if (args.preview !== true) throw new Error('KLIPY supports GIF discovery with --preview. Use Commons or Openverse to save licensed GIFs.');
    const params = new URLSearchParams({ q: needed(args, 'prompt'), limit: String(args.n ?? 1), key: '{key}', client_key: 'promptcut', contentfilter: 'high', media_filter: 'gif' });
    const data = /** @type {any} */ (await (await call(definition.name, `https://api.klipy.com/v2/search?${params}`, {}, ctx)).json());
    const items = data?.results ?? [];
    const gifs = items.filter((/** @type {any} */ hit) => /^https:\/\//i.test(hit.itemurl ?? '')).map((/** @type {any} */ hit) => ({
      page: hit.itemurl, title: text(hit.content_description) || text(hit.title) || null, author: null, attribution: 'Powered by KLIPY',
    }));
    return { files: [], index: [], receipt: { provider: definition.id, gifs, landed: 0 } };
  },
};

export default service(definition);
