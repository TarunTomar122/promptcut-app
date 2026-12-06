import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changeSettings, cleanKey, modelFor, providerKey, providersFile, readSettings } from './keys.mjs';
import { listProviders } from './providers/index.mjs';

import { runGet } from './get.mjs';
import { agentKeyOf } from './projects.mjs';
import { personsSay, startStudio } from './server.mjs';

const KEY = 'xi-secret-key-abcdef1234';
let studio, scratch;
before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'pc-keys-'));
  process.env.PROMPTCUT_HOME = join(scratch, 'home');
  process.env.PROMPTCUT_LIBRARY = join(scratch, 'library');
  process.env.PROMPTCUT_SHARED_HOME = join(scratch, 'shared');
  const providers = [
    { id: 'render', env: 'RENDER_TEST_KEY', verbs: ['image'], models: { image: [{ id: 'first', name: 'First' }] } },
    { id: 'still', env: 'STILL_TEST_KEY', verbs: ['image'] },
    { id: 'media', env: 'MEDIA_TEST_KEY', verbs: ['image', 'video'] },
    { id: 'narrator', env: 'NARRATOR_TEST_KEY', verbs: ['tts'], models: { tts: [{ id: 'first', name: 'First' }, { id: 'second', name: 'Second' }] } },
    { id: 'public-search', env: 'PUBLIC_TEST_KEY', verbs: ['web-search'], keyless: true },
    { id: 'private-search', env: 'PRIVATE_TEST_KEY', verbs: ['web-search'] },
    { id: 'regional', env: 'REGIONAL_TEST_KEY', verbs: ['asr'] },
  ];
  for (const provider of providers) {
    delete process.env[provider.env];
    const dir = join(process.env.PROMPTCUT_SHARED_HOME, 'providers', provider.id);
    mkdirSync(dir, { recursive: true });
    const check = provider.id === 'regional'
      ? "checkKey(key) { if (!key.startsWith('test-region:')) throw new Error('Missing test region'); }," : '';
    writeFileSync(join(dir, 'provider.mjs'), `export default {
      ...${JSON.stringify({ ...provider, name: provider.id })}, ${check}
      async run(_verb, args) { throw new Error(args.voice === 'Delegate voice' ? 'Test service received the voice name.' : 'Unexpected mock request.'); },
    };`);
  }
  studio = await startStudio({ port: 0, openBrowser: () => {} });
});
after(async () => {
  await studio.close();
  rmSync(scratch, { recursive: true, force: true });
});

const api = (path, { method = 'GET', body } = {}) => fetch(`${studio.origin}${path}`, {
  method, headers: { 'x-studio-key': studio.key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
});
const narrator = { id: 'narrator', env: 'NARRATOR_TEST_KEY' };
const still = { id: 'still', env: 'STILL_TEST_KEY' };

test('keys are kept in a file only this user can read, in a folder only this user can open; loosened, it is repaired', async () => {
  await changeSettings((s) => { s.keys.narrator = KEY; });
  /* Windows has no file modes: the profile's own permissions keep it */
  if (process.platform !== 'win32') assert.equal(statSync(providersFile()).mode & 0o777, 0o600);
  if (process.platform !== 'win32') assert.equal(statSync(process.env.PROMPTCUT_HOME).mode & 0o777, 0o700);
  chmodSync(providersFile(), 0o644);
  assert.equal((await readSettings()).keys.narrator, KEY);
  /* Windows has no file modes: the profile's own permissions keep it */
  if (process.platform !== 'win32') assert.equal(statSync(providersFile()).mode & 0o777, 0o600);
  /* changes made together all land */
  await Promise.all([changeSettings((s) => { s.use.tts = 'narrator'; }), changeSettings((s) => { s.use.sfx = 'narrator'; })]);
  assert.deepEqual((await readSettings()).use, { tts: 'narrator', sfx: 'narrator' });
});

test('a key pasted in Studio wins over the environment\'s, which counts unless disconnected', () => {
  const kept = { keys: { narrator: 'kept-key-12345678' }, use: {}, model: {}, off: [] };
  assert.deepEqual(providerKey(narrator, kept, {}), { key: 'kept-key-12345678', source: 'file', env: 'NARRATOR_TEST_KEY' });
  assert.deepEqual(providerKey(narrator, kept, { NARRATOR_TEST_KEY: ' env-key-123456 ' }), { key: 'kept-key-12345678', source: 'file', env: 'NARRATOR_TEST_KEY' });
  assert.deepEqual(providerKey(still, kept, { STILL_TEST_KEY: 'env-still-1234' }), { key: 'env-still-1234', source: 'env', env: 'STILL_TEST_KEY' });
  assert.equal(providerKey(still, { ...kept, off: ['still'] }, { STILL_TEST_KEY: 'env-still-1234' }), null);
  assert.equal(providerKey(still, { keys: {}, use: {}, model: {}, off: [] }, {}), null);
});

test('a keyless provider connected without a key has the key \'\'; the environment\'s still lifts its limits; others need one', () => {
  const publicSearch = { id: 'public-search', env: 'PUBLIC_TEST_KEY', keyless: true };
  const connected = { keys: { 'public-search': '' }, use: {}, model: {}, off: [] };
  assert.deepEqual(providerKey(publicSearch, connected, {}), { key: '', source: 'file', env: 'PUBLIC_TEST_KEY' });
  assert.deepEqual(providerKey(publicSearch, connected, { PUBLIC_TEST_KEY: 'kn-env-0123456789' }), { key: 'kn-env-0123456789', source: 'env', env: 'PUBLIC_TEST_KEY' });
  assert.equal(providerKey(publicSearch, { keys: {}, use: {}, model: {}, off: [] }, {}), null, 'not connected');
  assert.equal(providerKey(publicSearch, { ...connected, off: ['public-search'] }, {}), null);
  assert.equal(providerKey(narrator, { keys: { narrator: '' }, use: {}, model: {}, off: [] }, {}), null);
});

test('a pasted key is trimmed, and refused when it is not one key', () => {
  assert.equal(cleanKey('  sk-0123456789 \n'), 'sk-0123456789');
  for (const bad of ['', 'short', 'two keys-0123456789', 42, null]) assert.throws(() => cleanKey(bad));
});

test('the providers API: keys go in and never come back out; choices for each kind of media', async () => {
  let res = await api('/api/providers/render/key', { method: 'PUT', body: { key: ' sk-test-ABCDEFGH9876 ' } });
  let text = await res.text();
  assert.equal(res.status, 200);
  assert.ok(!text.includes('sk-test-ABCDEFGH9876') && !text.includes(KEY));
  let state = JSON.parse(text);
  const render = state.providers.find((p) => p.id === 'render');
  assert.deepEqual(render, { id: 'render', name: 'render', verbs: ['image'], models: { image: [{ id: 'first', name: 'First' }] },
    keysUrl: '', env: 'RENDER_TEST_KEY', envKey: false, source: 'file', last4: '9876', added: true });
  /* a new key takes the kinds nothing serves yet, and only those it can do */
  assert.equal(state.use.image, 'render');
  assert.equal(state.use['image-search'], null);
  assert.equal(JSON.parse(readFileSync(providersFile(), 'utf8')).keys.render, 'sk-test-ABCDEFGH9876');

  /* a key in the environment connects its provider; disconnecting it there means it is not used, until connected again */
  process.env.MEDIA_TEST_KEY = 'media-env-key-00001111';
  try {
    text = await (await api('/api/providers')).text();
    assert.ok(!text.includes('media-env-key-00001111'));
    const connected = JSON.parse(text).providers.find((p) => p.id === 'media');
    assert.deepEqual([connected.source, connected.last4], ['env', '1111']);
    let media = (await (await api('/api/providers/media/key', { method: 'DELETE' })).json()).providers.find((p) => p.id === 'media');
    assert.deepEqual([media.source, media.envKey], [null, true]);
    media = (await (await api('/api/providers/media/key', { method: 'PUT', body: { env: true } })).json()).providers.find((p) => p.id === 'media');
    assert.equal(media.source, 'env');
  } finally {
    delete process.env.MEDIA_TEST_KEY;
  }
  assert.equal((await api('/api/providers/media/key', { method: 'PUT', body: { env: true } })).status, 400);

  assert.equal((await api('/api/providers/use', { method: 'PUT', body: { verb: 'image', provider: 'media' } })).status, 200);
  assert.equal((await api('/api/providers/use', { method: 'PUT', body: { verb: 'video', provider: 'render' } })).status, 400);
  assert.equal((await api('/api/providers/use', { method: 'PUT', body: { verb: 'voice', provider: 'render' } })).status, 400);
  state = await (await api('/api/providers/use', { method: 'PUT', body: { verb: 'image', provider: 'render' } })).json();
  assert.equal(state.use.image, 'render');

  /* the key removed: what it served is served by nothing */
  state = await (await api('/api/providers/render/key', { method: 'DELETE' })).json();
  assert.equal(state.providers.find((p) => p.id === 'render').source, null);
  assert.equal(state.use.image, null);
  assert.equal(JSON.parse(readFileSync(providersFile(), 'utf8')).keys.render, undefined);

  assert.equal((await api('/api/providers/acme/key', { method: 'PUT', body: { key: 'k-0123456789' } })).status, 404);
  assert.equal((await api('/api/providers/render/key', { method: 'PUT', body: { key: 'no' } })).status, 400);
  assert.equal((await fetch(`${studio.origin}/api/providers`)).status, 401);
});

test('a keyless provider connects with one click, no key, and takes a key later; the others still need one', async () => {
  let state = await (await api('/api/providers/public-search/key', { method: 'PUT', body: { key: '' } })).json();
  let publicSearch = state.providers.find((p) => p.id === 'public-search');
  assert.deepEqual([publicSearch.keyless, publicSearch.source, publicSearch.last4], [true, 'file', null]);
  assert.equal(state.use['web-search'], 'public-search', 'connecting fills web search, which nothing served');
  assert.equal(JSON.parse(readFileSync(providersFile(), 'utf8')).keys['public-search'], '');
  state = await (await api('/api/providers/public-search/key', { method: 'PUT', body: { key: 'kn-test-12345678' } })).json();
  publicSearch = state.providers.find((p) => p.id === 'public-search');
  assert.deepEqual([publicSearch.source, publicSearch.last4], ['file', '5678']);
  state = await (await api('/api/providers/public-search/key', { method: 'DELETE' })).json();
  assert.equal(state.providers.find((p) => p.id === 'public-search').source, null);
  assert.equal(state.use['web-search'], null);
  assert.equal((await api('/api/providers/private-search/key', { method: 'PUT', body: { key: '' } })).status, 400);
  assert.equal(state.providers.find((p) => p.id === 'private-search').keyless, undefined);
});

test('a provider that checks its pasted key refuses one that cannot work, where it is pasted', async () => {
  const bare = await api('/api/providers/regional/key', { method: 'PUT', body: { key: 'test-key-0123456789abcdef' } });
  assert.equal(bare.status, 400);
  assert.match((await bare.json()).error, /region/);
  const placed = await api('/api/providers/regional/key', { method: 'PUT', body: { key: 'test-region:test-key-0123456789abcdef' } });
  assert.equal(placed.status, 200);
  assert.equal((await placed.json()).providers.find((p) => p.id === 'regional').last4, 'cdef');
  await api('/api/providers/regional/key', { method: 'DELETE' });
});

test('a key removed: the model chosen with it stays chosen, never swapped for another; with no choice, what can run', async () => {
  await api('/api/providers/render/key', { method: 'PUT', body: { key: 'sk-test-OPENAI00001' } });
  await api('/api/providers/still/key', { method: 'PUT', body: { key: 'AIza-test-GOOGLE0001' } });
  let state = await (await api('/api/providers/use', { method: 'PUT', body: { verb: 'image', provider: 'render' } })).json();
  assert.equal(state.use.image, 'render');
  const chosen = state.defaults.image.key;
  assert.match(chosen, /^render\//);
  state = await (await api('/api/providers/render/key', { method: 'DELETE' })).json();
  assert.equal(state.use.image, null, 'it cannot run now');
  assert.deepEqual({ key: state.defaults.image.key, via: state.defaults.image.via, chosen: state.defaults.image.chosen }, { key: chosen, via: null, chosen: true }, 'the model stays selected while its provider is disconnected');
  state = await (await api('/api/providers/use', { method: 'PUT', body: { verb: 'image', provider: null } })).json();
  assert.equal(state.use.image, 'still', 'with no choice, the first model that can run');
  assert.equal(state.defaults.image.chosen, false);
  state = await (await api('/api/providers/still/key', { method: 'DELETE' })).json();
  assert.equal(state.use.image, null);
});

test('an own key comes with its model: the provider\'s first unless chosen, kept only when it is not; voices go with voice-over', async () => {
  const provider = listProviders().find((p) => p.id === 'narrator');
  const [first, second] = provider.models.tts;
  assert.ok(second, 'the test provider has two voice-over models');
  await changeSettings((s) => { s.keys.narrator = KEY; });
  let state = await (await api('/api/providers/use', { method: 'PUT', body: { verb: 'tts', provider: 'narrator' } })).json();
  assert.equal(state.model.tts, first.id);
  assert.deepEqual(state.providers.find((p) => p.id === 'narrator').models.tts, provider.models.tts);
  state = await (await api('/api/providers/use', { method: 'PUT', body: { verb: 'tts', provider: 'narrator', model: second.id } })).json();
  assert.equal(state.model.tts, second.id);
  assert.equal(JSON.parse(readFileSync(providersFile(), 'utf8')).model.tts, second.id);
  assert.equal(modelFor(await readSettings(), provider, 'voice'), second.id);
  await assert.rejects(runGet(scratch, 'tts', { out: 'intro', text: 'hello', voice: 'Delegate voice' }),
    /Test service received the voice name/);
  assert.equal((await api('/api/providers/use', { method: 'PUT', body: { verb: 'tts', provider: 'narrator', model: 'unknown-model' } })).status, 400);
  /* back to the first, or another provider: nothing kept */
  await api('/api/providers/use', { method: 'PUT', body: { verb: 'tts', provider: 'narrator', model: first.id } });
  assert.equal(JSON.parse(readFileSync(providersFile(), 'utf8')).model.tts, undefined);
  /* a model the provider no longer has is its first */
  assert.equal(modelFor({ keys: {}, use: {}, model: { tts: 'gone' } }, provider, 'tts'), first.id);
});

test('what a newer Promptcut keeps in providers.json stays when this one writes it', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'pc-keys-newer-')), 'providers.json');
  writeFileSync(file, JSON.stringify({
    keys: { narrator: 'xi-kept-0123456789' }, use: {}, model: {}, off: [], spending: { ask: 'video' },
    custom: [{ id: 'whisper', name: 'Whisper', url: 'http://localhost:8000', auth: 'Authorization: Bearer {key}', note: '', askFirst: true }],
  }));
  await changeSettings((s) => { s.keys.render = 'sk-new-0123456789'; s.custom[0].note = 'Transcribes'; }, file);
  const written = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(written.spending, { ask: 'video' });
  assert.equal(written.custom[0].askFirst, true);
  assert.equal(written.custom[0].note, 'Transcribes');
  assert.equal(written.keys.render, 'sk-new-0123456789');
});

test("an agent's key reads the services but does not change them, Settings, or what is on", async () => {
  const as = (path, method = 'GET', body) => fetch(`${studio.origin}${path}`, {
    method, headers: { 'x-studio-key': agentKeyOf(studio.key), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal((await as('/api/providers')).status, 200);
  const refused = await as('/api/providers/render/key', 'PUT', { key: 'sk-test-agent' });
  assert.equal(refused.status, 403);
  assert.match((await refused.json()).error, /only the person/);
  assert.equal((await as('/api/prefs', 'PATCH', {})).status, 403);
  assert.equal((await as('/api/providers/use', 'PUT', { verb: 'image', provider: null })).status, 403);
  /* a key it was not given is no key */
  const wrong = await fetch(`${studio.origin}/api/providers`, { headers: { 'x-studio-key': agentKeyOf('nope') } });
  assert.equal(wrong.status, 401);
});

test("what is the person's own say", () => {
  assert.equal(personsSay(['providers', 'render', 'key'], 'PUT'), true);
  assert.equal(personsSay(['providers'], 'GET'), false);
  assert.equal(personsSay(['prefs'], 'PATCH'), true);
  assert.equal(personsSay(['plugins', 'sound'], 'PUT'), true);
  assert.equal(personsSay(['plugins', 'canvas', 'boards'], 'POST'), false);
  assert.equal(personsSay(['skills', 'catalog'], 'POST'), false);
  assert.equal(personsSay(['skills', 'x', 'writes'], 'PUT'), true);
  assert.equal(personsSay(['get'], 'POST'), false);
  assert.equal(personsSay(['canvas'], 'POST'), false);
});

test('strict: a settings file that is there but cannot be read throws instead of reading as no keys; none yet is none', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'pc-keys-strict-'));
  /* a folder where the file should be: reading it fails as a held file would */
  const held = join(folder, 'held.json');
  mkdirSync(held);
  assert.deepEqual((await readSettings(held)).keys, {});
  await assert.rejects(readSettings(held, { strict: true }), { code: 'EISDIR' });
  assert.deepEqual((await readSettings(join(folder, 'none.json'), { strict: true })).keys, {});
});

test('every service is the person\'s, as Settings › Services lists them: none is installed or uninstalled', async () => {
  const state = await (await api('/api/providers')).json();
  const ids = state.providers.map((p) => p.id);
  assert.deepEqual(ids.sort(), ['local', 'media', 'narrator', 'private-search', 'public-search', 'regional', 'render', 'still']);
  assert.equal(state.installed, undefined, 'no list of the ones installed');
  assert.equal((await api('/api/providers/media/install', { method: 'PUT' })).status, 404, 'nothing to install');
});
