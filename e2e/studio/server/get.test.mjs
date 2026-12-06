import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { filmCaptions, translateFilmSubtitles } from '../../../plugins/film/server/captions.mjs';
import { transcriptPath } from '../../../packages/promptcut/studio/server/transcripts.mjs';
import { catalog, runGet, subtitleTranslator } from '../../../packages/promptcut/studio/server/get.mjs';
import { changeSettings } from '../../../packages/promptcut/studio/server/keys.mjs';
import { filmHtml } from '../../../plugins/film/lib/film-doc.mjs';

process.env.PROMPTCUT_API_URL = 'http://127.0.0.1:9';
const scratch = mkdtempSync(join(tmpdir(), 'pc-get-'));
process.env.PROMPTCUT_HOME = join(scratch, 'home');
process.env.PROMPTCUT_LIBRARY = join(scratch, 'library');
const calls = [];
let base, refuse;
const service = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const call = { path: new URL(req.url, 'http://localhost').pathname, headers: req.headers, body: Buffer.concat(chunks) };
  calls.push(call);
  const [status, body] = call.path === '/v1/media/ack' ? [200, { ok: true }] : refuse?.(call) ?? [404, {}];
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
});
before(async () => {
  await new Promise((done) => service.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${service.address().port}`;
});
beforeEach(() => { calls.length = 0; refuse = null; });
after(async () => {
  await new Promise((done) => service.close(done));
  rmSync(scratch, { recursive: true, force: true });
});

let projects = 0;
function project(film = { stage: { w: 1920, h: 1080 }, tracks: [] }) {
  const root = join(scratch, `p${++projects}`);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'film.html'), filmHtml(film));
  return root;
}
const b64 = (text) => Buffer.from(text).toString('base64');
test('keyless media acquisition is listed without a provider account', async () => {
  const { verbs } = await catalog();
  const media = verbs.map(({ verb }) => verb);
  for (const verb of ['gif-search', 'app-icon', 'web-shot', 'post-shot', 'image-search', 'video-search']) assert.ok(media.includes(verb), verb);
});

test('wrong options are refused before anything is sent (exit 2)', async () => {
  const root = project();
  writeFileSync(join(root, 'note.txt'), 'x');
  const refused = async (verb, args, pattern) => {
    await assert.rejects(runGet(root, verb, args), (e) => e.code === 2 && pattern.test(e.message));
  };
  await refused('tts', { out: 'intro', text: 'hi' }, /needs --voice <voiceId>/);
  await refused('tts', { out: 'vo/intro', text: 'hi', voice: 'v' }, /--out is a name/);
  await refused('tts', { out: 'intro.mp3', text: 'hi', voice: 'v' }, /--out is a name/);
  await refused('tts', { out: 'intro', text: 'hi', voice: 'v', speed: '2' }, /tts has no --speed/);
  await refused('sfx', { out: 'ding', prompt: 'a chime', sec: '40' }, /--sec is a number from 0.5 to 22/);
  await refused('image', { out: 'hero', prompt: 'a key', ratio: '5:4' }, /--ratio is one of/);
  await refused('asr', { src: '../elsewhere.wav' }, /not a path inside the project/);
  await refused('asr', { src: 'missing.wav' }, /not in the project/);
  await refused('asr', { src: 'note.txt' }, /wants a sound or video file/);
  await refused('video', { out: 'shot', prompt: 'p', 'last-frame': 'note.txt' }, /wants a picture/);
  await refused('dance', {}, /there is no dance/);
  assert.equal(calls.length, 0);
});

test('in the app, the agent translates subtitles with its own model: the lines asked as JSON, its answer read even with words around it', async () => {
  const root = project({ stage: { w: 1920, h: 1080 }, tracks: [{ clips: [{ id: 'vo', src: 'assets/audio/vo/intro.mp3' }] }] });
  const voice = join(root, 'assets/audio/vo/intro.mp3');
  mkdirSync(join(root, 'assets/audio/vo'), { recursive: true });
  writeFileSync(voice, Buffer.alloc(100));
  writeFileSync(join(root, transcriptPath('assets/audio/vo/intro.mp3')), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello there.\n\n00:00:01.800 --> 00:00:02.600\nHow are you?\n');
  const asked = [];
  const askAgent = async (text) => { asked.push(text); return 'Here they are:\n```json\n{"lines": ["Hallo.", "Wie geht es dir?"]}\n```'; };
  const result = await translateFilmSubtitles(root, 'de', { translate: await subtitleTranslator(root, { askAgent }) });
  assert.deepEqual(result.translated, ['assets/audio/vo/intro.mp3']);
  assert.match(asked[0], /"de"/);
  assert.match(asked[0], /"lines":\["Hello there.","How are you\?"\]/);
  const { cues } = await filmCaptions(root, { duration: async () => 2.8 });
  assert.deepEqual(cues.map((c) => c.alt?.de), ['Hallo.', 'Wie geht es dir?']);

  const none = async () => { throw Object.assign(new Error('No agent is connected.'), { code: 'no-agent' }); };
  await assert.rejects(translateFilmSubtitles(root, 'es', { translate: await subtitleTranslator(root, { askAgent: none }) }), (e) => e.status === 409 && e.code === 'no-translator');
});

test('call: the person\'s own services are listed with what they do, and reached with their key', async () => {
  assert.equal((await catalog()).verbs.some((v) => v.verb === 'call'), false, 'listed only once there is one');
  assert.match((await catalog('call')).note, /added no services of their own/);
  await changeSettings((s) => { s.custom = [{ id: 'whisper', name: 'Whisper', url: `${base}/local`, key: 'local-key-1234', auth: 'Authorization: Bearer {key}', note: 'Transcribes, OpenAI style, word timings' }]; });
  const call = (await catalog()).verbs.find((v) => v.verb === 'call');
  assert.match(call.help, /--service whisper: Whisper at http:\/\/127\.0\.0\.1:\d+\/local\. Transcribes, OpenAI style, word timings/);
  assert.equal(call.help.includes('local-key-1234'), false);
  const root = project();
  mkdirSync(join(root, 'assets'), { recursive: true });
  writeFileSync(join(root, 'assets/vo.wav'), 'RIFF');
  refuse = () => [200, { text: 'hi', words: [{ word: 'hi', start: 0, end: 0.2 }] }];
  const said = await runGet(root, 'call', { service: 'whisper', path: '/v1/audio/transcriptions', file: 'file=assets/vo.wav', form: ['model=whisper-1'] });
  assert.match(said, /^Whisper answered 200 \(application\/json\):/);
  assert.equal(calls.at(-1).path, '/local/v1/audio/transcriptions');
  assert.equal(calls.at(-1).headers.authorization, 'Bearer local-key-1234');
  await assert.rejects(runGet(root, 'call', { service: 'nope' }), (e) => e.code === 2 && /There is no service nope: there is whisper/.test(e.message));
  await assert.rejects(runGet(root, 'call', { service: 'whisper', path: '//evil.com/' }), (e) => e.code === 2);
});

test('invalid output names fail before contacting a paid provider', async () => {
  const root = project();
  for (const out of ['../outside', 'a\\b', '.hidden', 'a:b', 'a?b', 'a*b', 'a"b', 'a<b', 'a>b', 'a|b', 'a\0b', 'a\nb',
    'CON', 'aux', 'nul', 'LPT1', 'COM¹', 'trailing.', 'trailing ', '图'.repeat(81)]) {
    await assert.rejects(runGet(root, 'tts', { out, text: 'hello', voice: 'v-1' }), (e) => e.code === 2, JSON.stringify(out));
  }
  assert.equal(calls.length, 0);
});

test('Promptcut video uploads real first and last frames unchanged and saves a result with special characters', async () => {
  const { default: promptcut } = await import('../../../packages/promptcut/studio/server/providers/promptcut.mjs');
  const original = process.env.PROMPTCUT_API_URL;
  const root = join(project(), '工程 🎬 #1 & 100%');
  mkdirSync(join(root, 'assets'), { recursive: true });
  writeFileSync(join(root, 'film.html'), filmHtml({ stage: { w: 1920, h: 1080 }, tracks: [] }));
  const first = "assets/首帧 Cafe\u0301 #1 + 100% & Bob's [`$].PNG";
  const last = 'assets/尾帧 日本語 한글 👩🏽‍🎨.png';
  const files = { [first]: Buffer.from('first picture'), [last]: Buffer.from('last picture') };
  for (const [path, bytes] of Object.entries(files)) writeFileSync(join(root, path), bytes);
  const out = "春日 🎬 #1 + 100% & Bob's [$]";
  const src = `assets/video/${out}.mp4`;
  const model = 'openrouter/bytedance/seedance-2.5';
  refuse = (call) => {
    if (call.path === '/v1/media/models') return [200, { models: { video: [{ id: model, name: 'Seedance 2.5' }] } }];
    /* a service from before uploads: the frames go with the run, as they are */
    if (call.path === '/v1/media/uploads') return [404, {}];
    assert.equal(call.path, '/v1/media/run');
    const body = JSON.parse(call.body.toString('utf8'));
    assert.equal(body.args['first-frame'], first);
    assert.equal(body.args['last-frame'], last);
    assert.deepEqual(body.inputs, Object.entries(files).map(([path, bytes]) => ({ path, base64: bytes.toString('base64') })));
    return [200, { files: [{ path: src, base64: b64('generated mp4') }], index: [{ src, kind: 'video', dur: 5 }], receipt: { src, dur: 5 } }];
  };
  try {
    process.env.PROMPTCUT_API_URL = base;
    await promptcut.refresh({ force: true });
    await changeSettings((s) => { s.keys.promptcut = 'ofk_test0123456789'; });
    const receipt = JSON.parse(await runGet(root, 'video', { out, prompt: '两人在长椅上相视而笑', 'first-frame': first, 'last-frame': last }, { via: 'promptcut', model, yes: true }));
    assert.equal(receipt.src, src);
    assert.equal(readFileSync(join(root, src), 'utf8'), 'generated mp4');
    assert.equal(calls.filter((call) => call.path === '/v1/media/run').length, 1);
  } finally {
    if (original === undefined) delete process.env.PROMPTCUT_API_URL;
    else process.env.PROMPTCUT_API_URL = original;
  }
});
