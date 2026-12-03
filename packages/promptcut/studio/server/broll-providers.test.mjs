import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPublicProviders, onTopic } from './broll-providers.mjs';
import { readPost } from './broll-capture.mjs';

const url = 'https://example.com/media';
const signal = new AbortController().signal;
const context = { signal, say: () => {} };
const icon = Buffer.from('89504e470d0a1a0a0000000d4948445200000200000002000806000000', 'hex');

test('Openverse selects the image endpoint, constrains GIF format, and preserves the source licence', async () => {
  const requests = [];
  const { openverse } = createPublicProviders({
    json: async (endpoint) => {
      requests.push(new URL(endpoint));
      return { results: [{ url, foreign_landing_url: url + '/page', creator: 'Jess', title: 'Rails',
        license: 'by', license_version: '4.0', license_url: 'https://creativecommons.org/licenses/by/4.0/', attribution: 'Rails by Jess' }] };
    },
    download: async (src, { accept }) => { assert.equal(src, url); assert.equal(accept, 'image/*'); return { bytes: icon, ext: 'png' }; },
  });
  const { files } = await openverse.run('image-search', { prompt: 'path', out: 'rail' }, context);
  assert.equal(files[0].path, 'assets/image/rail.png');
  assert.equal(files[0].source.license, 'CC BY 4.0');
  assert.equal(files[0].source.author, 'Jess');
  await openverse.run('gif-search', { prompt: 'rails', preview: true }, context);
  assert.equal(requests[0].hostname, 'api.openverse.org');
  assert.equal(requests[0].searchParams.get('q'), 'path');
  assert.equal(requests[1].searchParams.get('extension'), 'gif');
});

test('Commons video searches use File namespace and honor orientation and licence metadata', async () => {
  const { commons } = createPublicProviders({
    json: async (endpoint) => {
      const params = new URL(endpoint).searchParams;
      assert.equal(params.get('gsrnamespace'), '6');
      assert.equal(params.get('gsrsearch'), 'rails filetype:video');
      const info = { url, descriptionurl: url + '/page', mime: 'video/webm', width: 320, height: 180,
        extmetadata: { Artist: { value: '<a href="/wiki/User:Lee">Lee</a>' }, LicenseShortName: { value: 'CC BY-SA 4.0' } } };
      return { query: { pages: { '1': { title: 'File:Wrong.webm', index: 1, imageinfo: [{ ...info, width: 100 }] },
        '2': { title: 'File:Rails.webm', index: 2, imageinfo: [info] } } } };
    },
    download: async (src, { accept }) => { assert.equal(src, url); assert.equal(accept, 'video/*'); return { bytes: Buffer.from('mock'), ext: 'webm' }; },
  });
  const { files } = await commons.run('video-search', { prompt: 'rails', orientation: 'landscape', out: 'train' }, context);
  assert.equal(files[0].source.title, 'Rails');
  assert.equal(files[0].source.author, 'Lee');
  assert.equal(files[0].source.license, 'CC BY-SA 4.0');
});

test('Apple software search identifies the publisher and warns about promotional terms', async () => {
  const { appStore } = createPublicProviders({
    json: async (endpoint) => {
      const address = new URL(endpoint);
      if (address.pathname === '/lookup') assert.equal(address.searchParams.get('id'), '123456');
      else {
        assert.equal(address.pathname, '/search');
        assert.equal(address.searchParams.get('entity'), 'software');
      }
      return { results: [...(address.pathname === '/search' ? [{ trackName: 'Unrelated', artworkUrl512: url + '/wrong' }] : []),
        { trackName: 'Notion: Notes', artworkUrl512: url, trackViewUrl: url + '/page', sellerName: 'Notion Labs' }] };
    },
    download: async (src) => { assert.equal(src, url); return { bytes: icon, ext: 'png' }; },
  });
  const { files, receipt } = await appStore.run('app-icon', { prompt: 'Notion', out: 'app' }, context);
  assert.equal(files[0].path, 'assets/image/app.png');
  assert.equal(files[0].source.publisher, 'Notion Labs');
  assert.equal(files[0].source.author, undefined);
  assert.equal(files[0].source.license, 'Apple promotional use — check terms');
  assert.match(receipt.warning, /check terms/);
  assert.equal(files[0].source.warning, receipt.warning);
  const exact = await appStore.run('app-icon', { prompt: '123456' }, context);
  assert.equal(exact.files[0].source.publisher, 'Notion Labs');
});

test('X oEmbed restricts the input to status URLs and requests the official script-free response', async () => {
  const post = await readPost('https://x.com/jack/status/20?test=1', signal, async (address) => {
    const u = new URL(address);
    assert.equal(u.origin, 'https://publish.twitter.com');
    assert.equal(u.searchParams.get('url'), 'https://twitter.com/jack/status/20');
    assert.equal(u.searchParams.get('omit_script'), 'true');
    return { html: '<blockquote><p>Post</p></blockquote>' };
  });
  assert.match(post.html, /Post/);
  await assert.rejects(readPost('https://example.com/jack/status/20', signal, () => assert.fail()), /public X/);
  await assert.rejects(readPost('https://x.com/jack/status/20', signal, async () => ({})), /no embeddable post/);
});

test('NC and ND require separate opt-ins, and GIF export excludes ND', async () => {
  const fetched = [];
  const { openverse } = createPublicProviders({
    json: async () => ({ results: [
      { title: 'Rail NC', url: url + '/nc', license: 'by-nc' },
      { title: 'Rail ND', url: url + '/nd', license: 'by', license_url: 'https://creativecommons.org/licenses/by-nd/4.0/' },
      { title: 'Rail SA', url: url + '/sa', license: 'by-sa', attribution: 'Keep this notice' },
    ] }),
    download: async (src) => { fetched.push(src); return { bytes: icon, ext: 'png' }; },
  });
  const result = await openverse.run('image-search', { prompt: 'rail', n: 3 }, context);
  assert.deepEqual(fetched, [url + '/sa']);
  assert.equal(result.files[0].source.attribution, 'Keep this notice');
  fetched.length = 0;
  await openverse.run('image-search', { prompt: 'rail', n: 3, 'allow-nc': true, 'allow-nd': true }, context);
  assert.deepEqual(fetched, [url + '/nc', url + '/nd', url + '/sa']);
  const preview = await openverse.run('gif-search', { prompt: 'rail', n: 3, preview: true, 'allow-nc': true, 'allow-nd': true }, context);
  assert.deepEqual(preview.receipt.hits.map(({ title }) => title), ['Rail NC', 'Rail SA']);
  assert.equal(preview.receipt.hits[1].share_alike, true);
});

test('a keyless GIF search takes only an animation whose title says what was asked for', () => {
  assert.equal(onTopic('NOAA Satellite Tracking Dust and Sand Being Blown', 'mind blown'), false);
  assert.equal(onTopic('Mind blown reaction', 'mind blown'), true);
  assert.equal(onTopic('Two cats playing', 'cat'), true);
});
