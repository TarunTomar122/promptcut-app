// @ts-check
import { call, needed, service, text } from 'promptcut/service';

/** @type {import('promptcut/service').Provider} */
const definition = {
  id: 'giphy', name: 'GIPHY', env: 'GIPHY_API_KEY', verbs: ['gif-search'],
  key: { hosts: ['api.giphy.com'] }, keysUrl: 'https://developers.giphy.com/dashboard/', billingUrl: 'https://developers.giphy.com/dashboard/', pricingUrl: 'https://developers.giphy.com/docs/api/',
  async run(_verb, args, ctx) {
    if (args.preview !== true) throw new Error('GIPHY supports GIF discovery with --preview. Use Commons or Openverse to save licensed GIFs.');
    const params = new URLSearchParams({ q: needed(args, 'prompt'), limit: String(args.n ?? 1), api_key: '{key}', rating: 'g' });
    const data = /** @type {any} */ (await (await call(definition.name, `https://api.giphy.com/v1/gifs/search?${params}`, {}, ctx)).json());
    const items = data?.data ?? [];
    const gifs = items.filter((/** @type {any} */ hit) => /^https:\/\//i.test(hit.url ?? '')).map((/** @type {any} */ hit) => ({
      page: hit.url, title: text(hit.title) || null, author: text(hit.user?.display_name) || text(hit.username) || null, attribution: 'Powered by GIPHY',
    }));
    return { files: [], index: [], receipt: { provider: definition.id, gifs, landed: 0 } };
  },
};

export default service(definition);
