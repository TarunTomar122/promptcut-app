import assert from 'node:assert/strict';
import { LEGACY_BRAND } from 'promptcut/kernel/brand-compat';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { library, PROMPTCUT_BIN } from 'promptcut/plugin-server';
import { changeBroll, planShots } from '../broll.mjs';
import { applyModules } from '../edit.mjs';
import { autoBroll } from '../broll-auto.mjs';
import { wordsForRange } from '../broll-words.mjs';
import { findSpots } from '../spots.mjs';

const film = await library('film');
const offline = { preview: async (_root, _film, times) => ({ sampleTimes: times }) };
const filmText = '<!doctype html><meta name="viewport" content="width=1080,height=1920"><section><video id="host" src="assets/source.mp4#t=0,8"></video></section>';

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'promptcut-kit-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30',
    '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=48000', '-t', '8', '-c:v', 'libx264', '-c:a', 'aac', join(root, 'assets/source.mp4')]);
  await writeFile(join(root, 'film.html'), filmText);
  await writeFile(join(root, 'assets/source.vtt'), `WEBVTT

00:00:01.000 --> 00:00:04.000
<00:00:01.000>Display <00:00:01.500>the <00:00:01.750>Spotify <00:00:02.000>icon. <00:00:02.900>Done.
`);
  return root;
}

test('B-roll cues use exact word starts and keep the hold for templates and emphasis', () => {
  const words = [{ text: 'Show', start: 1, clipId: 'host' }, { text: 'App.', start: 1.25, clipId: 'host-second', anchorId: 'host' },
    { text: 'Here', start: 3 }, { text: 'Late', start: 4 }];
  const [a, b] = planShots([{ cue: 'show app' }, { cue: 'here' }], 0, 5, words);
  assert.equal(b.start, 3);
  assert.equal(a.length, 2);
  assert.throws(() => planShots([{ cue: 'show app', emphasis: 'late' }], 0, 5, words), /two seconds to hold/);
  assert.throws(() => planShots([{ cue: 'late', template: 'stat' }], 0, 5, words), /two seconds within/);
  assert.throws(() => planShots([{ cue: 'unspoken' }], 0, 5, words), /word timings/);
});

test('word marks map trimmed, sped-up footage to film time and the MCP verb reads the same range', async (t) => {
  const root = await project(t);
  const changed = filmText.replace('id="host"', 'id="host" at="4" speed="2"').replace('#t=0,8', '#t=1,7');
  await writeFile(join(root, 'film.html'), changed);
  const expected = await wordsForRange(root, { from: 4, to: 5, transcribe: false });
  assert.deepEqual(expected.words.map(({ text, start }) => [text, start]), [['Display', 4], ['the', 4.25], ['Spotify', 4.375], ['icon.', 4.5], ['Done.', 4.95]]);
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'autocut_broll-words', arguments: { from: 4, to: 5, transcribe: false } } },
  ];
  const help = execFileSync(process.execPath, [PROMPTCUT_BIN, 'broll-words', '--help'], { cwd: root, encoding: 'utf8' });
  assert.match(help, /promptcut broll-words/);
  assert.doesNotMatch(help, new RegExp(LEGACY_BRAND, 'i'));
  const stdout = execFileSync(process.execPath, [PROMPTCUT_BIN, 'mcp'], { cwd: root, encoding: 'utf8', input: requests.map(JSON.stringify).join('\n') });
  const replies = stdout.trim().split('\n').map(JSON.parse);
  assert.deepEqual(JSON.parse(replies.find(({ id }) => id === 2).result.content[0].text), expected);
  assert.deepEqual(replies.find(({ id }) => id === 1).result.tools.filter(({ name }) => name.startsWith('autocut_broll-'))
    .map(({ name }) => name).sort(), ['autocut_broll-add', 'autocut_broll-remove', 'autocut_broll-replace', 'autocut_broll-scene', 'autocut_broll-words']);
});

test('acquire, compose, dedupe, replace and remove keep the video and source provenance', async (t) => {
  const root = await project(t);
  const { value: original } = await film.readProjectFilm(root);
  const art = 'assets/reference.svg';
  const sidecar = { provider: 'openverse', kind: 'image', source_url: 'https://example.com/a.svg', license: 'CC0' };
  const get = async (staged, verb, args) => {
    assert.equal(verb, 'image-search');
    assert.equal(args.prompt, 'App screenshot');
    await mkdir(join(staged, 'assets'));
    await writeFile(join(staged, art), '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"><rect width="800" height="500" fill="white"/></svg>');
    await writeFile(join(staged, art + '.source.json'), JSON.stringify(sidecar));
    return JSON.stringify({ images: [{ src: art }] });
  };
  const request = { from: 0, to: 4, shots: [{ template: 'screenshot-zoom', cue: 'Display', emphasis: 'Spotify', placement: 'pip',
    corner: 'bottom-left', pipScale: .5, label: 'App', region: { x: 14, y: 21, w: 20, h: 13 }, fetch: [{ verb: 'image-search', term: 'App screenshot' }] }] };
  const result = await changeBroll(root, request, 'add', { ...offline, get });
  assert.equal(result.added[0].from, 1);
  assert.equal(result.assets[0].source.license, 'CC0');
  assert.equal(result.sampleTimes.length, 3);
  const { value } = await film.readProjectFilm(root);
  assert.deepEqual(value.tracks[1], original.tracks[0]);
  const clip = value.tracks[0].clips[0];
  assert.deepEqual(clip.box, { w: 540, h: 960, x: 65, y: 768 });
  const props = JSON.parse(clip.attrs['data-props']);
  assert.ok(props.some(({ kind, at }) => kind === 'bg' && at === '#media1'));
  assert.equal(clip.overrides.find(({ style }) => style?.['--accent-at']).style['--accent-at'], '0.75s');

  assert.equal(clip.overrides.find(({ style }) => style?.['--zoom']).style['--zoom'], '1');
  assert.equal(clip.overrides.find(({ at }) => at === '.arrow').style.display, 'none');
  await copyFile(join(root, art), join(root, 'assets/copied.svg'));
  await assert.rejects(changeBroll(root, { from: 4, to: 7, shots: [{ template: 'meme-cut', assets: ['assets/copied.svg'] }] }, 'add', offline), /already appears/);
  await assert.rejects(changeBroll(root, { from: 2, to: 4 }, 'remove', offline), /whole B-roll clip/);
  await assert.rejects(changeBroll(root, { from: 0, to: 4, shots: [{ template: 'tweet-highlight', assets: [art], region: { x: 90, y: 0, w: 20, h: 10 } }] }, 'replace', offline), /inside the original image/);
  assert.equal((await film.readProjectFilm(root)).rev, result.revision);
  const replacement = await changeBroll(root, { from: 0, to: 4, shots: [{ template: 'sticker-title', label: 'Here it is' }] }, 'replace', offline);
  assert.deepEqual(replacement.removed, [clip.id]);
  await changeBroll(root, { from: 0, to: 4 }, 'remove', offline);
  assert.deepEqual((await film.readProjectFilm(root)).value.tracks, original.tracks);
  assert.deepEqual(JSON.parse(await readFile(join(root, art + '.source.json'), 'utf8')), sidecar);
});

test('new recipes leave stickers off and never use a brief attachment as a cutaway', async (t) => {
  const { DEFAULT_MODULES } = await import('../edit.mjs');
  const { RECIPES } = await import('../recipes.mjs');
  for (const modules of [DEFAULT_MODULES, ...Object.values(RECIPES).map(r => r.modules)]) {
    assert.ok(!modules.broll?.sources?.includes('generated'));
  }
  const root = await project(t);
  const { value } = await film.readProjectFilm(root);
  await mkdir(join(root, 'assets/brief'));
  await writeFile(join(root, 'assets/brief/umbrella.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"/>');
  const prepared = { analysis: { words: [{ text: 'umbrella', start: 1, end: 1.4 }] }, plan: { kept: [{ start: 0, end: 8 }] } };
  const made = await autoBroll(root, value, { at: 0 }, prepared, { amount: 'few', sources: ['folder'] });
  assert.deepEqual(made.clips, []);
});

test('an explicit legacy sticker request still follows the kept words for both densities', async (t) => {
  const root = await project(t);
  const { value } = await film.readProjectFilm(root);
  const original = { at: 2 };
  const prepared = {
    analysis: { words: [{ text: 'Umbrella', start: 1, end: 1.4 }, { text: 'Removed', start: 5, end: 5.5 },
      { text: 'Raincoat', start: 13, end: 13.4 }, { text: 'Weather', start: 21, end: 21.3 }] },
    plan: { kept: [{ start: 0, end: 4 }, { start: 8, end: 30 }] },
  };
  const lots = await autoBroll(root, value, original, prepared, { amount: 'lots', sources: ['generated'] });
  const few = await autoBroll(root, value, original, prepared, { amount: 'few', sources: ['generated'] });
  assert.deepEqual(lots.clips.map(({ at }) => at), [3, 11, 19]);
  assert.deepEqual(few.clips.map(({ at }) => at), [3]);
  assert.deepEqual((await autoBroll(root, value, original, prepared, { amount: 'lots', sources: ['folder'] })).clips, []);
  assert.ok(lots.clips.every(({ src }) => src.includes('sticker-title')));
  // A library page dragged into Studio may not carry the agent tool's metadata.
  const { attrs: _attrs, ...libraryPage } = lots.clips[0];
  value.tracks.unshift({ clips: [libraryPage] });
  const free = await autoBroll(root, value, original, prepared, { amount: 'lots', sources: ['generated'] });
  assert.deepEqual(free.clips.map(({ at }) => at), [11, 19]);
});

test('Auto Cut stock searches run ahead together, yet one asset is placed once and each word used once', async (t) => {
  const root = await project(t);
  const { value } = await film.readProjectFilm(root);
  const staged = await mkdtemp(join(tmpdir(), 'promptcut-staged-test-'));
  t.after(() => rm(staged, { recursive: true, force: true }));
  const prepared = {
    analysis: { words: [{ text: 'Umbrella', start: 1, end: 1.4 }, { text: 'Raincoat', start: 9, end: 9.4 },
      { text: 'Weather', start: 17, end: 17.3 }, { text: 'Thunder', start: 25, end: 25.3 }] },
    plan: { kept: [{ start: 0, end: 30 }] },
  };
  const searched = [];
  let running = 0, most = 0;
  /* every search finds the same picture: only the first slot may place it */
  const get = async (folder, verb, args) => {
    searched.push(args.prompt);
    most = Math.max(most, ++running);
    await new Promise((resolve) => setTimeout(resolve, 60));
    running--;
    const art = 'assets/found.svg';
    await mkdir(join(folder, 'assets'));
    await writeFile(join(folder, art), '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"><rect width="800" height="500" fill="white"/></svg>');
    await writeFile(join(folder, art + '.source.json'), JSON.stringify({ provider: 'openverse', kind: 'image', title: args.prompt,
      source_url: `https://example.com/${args.prompt}.svg`, license: 'CC0' }));
    return JSON.stringify({ images: [{ src: art }] });
  };
  const reasons = [];
  const result = await autoBroll(root, value, { at: 0 }, prepared, { amount: 'lots', sources: ['web'] },
    { get, staged, report: (message) => reasons.push(message) });
  assert.deepEqual(result.clips.map(({ at }) => at), [1]);
  assert.ok(most > 1);
  assert.deepEqual([...new Set(searched)].sort(), ['raincoat', 'thunder', 'umbrella', 'weather']);
  assert.ok(reasons.length >= 3 && reasons.every((reason) => /already appears/.test(reason)));
  /* the searches begun ahead leave no folders behind but the one placed */
  assert.equal(result.pending.length, 1);
});

test('an eight-second reaction keeps looping past library-preview length and seeks both directions', async (t) => {
  const root = await project(t);
  const installed = join(root, 'saved/promptcut/broll-gif-reaction');
  await mkdir(installed, { recursive: true });
  const legacyPage = join(installed, 'gif-reaction.html');
  await writeFile(legacyPage, '<script>window.film = {duration: 4, frame() {}}</script>');
  const loop = 'assets/reaction.mp4';
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=red:size=320x180:rate=30:duration=0.5',
    '-f', 'lavfi', '-i', 'color=blue:size=320x180:rate=30:duration=0.5', '-filter_complex', 'concat=n=2:v=1:a=0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(root, loop)]);
  const transcript = join(root, 'assets/source.vtt');
  await writeFile(transcript, (await readFile(transcript, 'utf8')) + '\n00:00:05.500 --> 00:00:06.000\nReveal\n');
  await changeBroll(root, { from: 0, to: 8, shots: [{ template: 'gif-reaction', assets: [loop], label: 'Whoa', emphasis: 'Reveal' }] }, 'add', offline);
  assert.match(await readFile(legacyPage, 'utf8'), /duration: 4/);
  const { open } = await film.drawing();
  const drawing = await open(root, { root });
  t.after(() => drawing.close());
  const frame = async (time) => {
    await drawing.film.seek(time);
    const page = drawing.film.page.frames().find((page) => page.url().includes('gif-reaction'));
    const actual = await page.locator('video').evaluate((video) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(video, 0, 0, 1, 1);
      const [red, , blue] = ctx.getImageData(0, 0, 1, 1).data;
      return { color: red > blue ? 'red' : 'blue', sticker: Number(document.querySelector('#label').style.opacity) > 0 };
    });
    return actual;
  };
  assert.deepEqual(await frame(.25), { color: 'red', sticker: false });
  assert.deepEqual(await frame(5.75), { color: 'blue', sticker: true });
  assert.deepEqual(await frame(7.25), { color: 'red', sticker: true });
  assert.deepEqual(await frame(6.75), { color: 'blue', sticker: true });
  assert.deepEqual(await frame(5.25), { color: 'red', sticker: false });
  assert.deepEqual(await frame(.25), { color: 'red', sticker: false });
});

test('Studio MCP applies a B-roll write and returns frames from the scratch timeline', async (t) => {
  const root = await project(t);
  for (const name of ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS']) {
    const key = `PROMPTCUT_${name}`;
    const previous = process.env[key];
    process.env[key] = join(root, `.${name.toLowerCase()}`);
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const [{ openProject }, { startStudio }] = await Promise.all([import('promptcut/plugin-server'), import('promptcut/server')]);
  const opened = await openProject(root);
  const studio = await startStudio({ port: 0, openBrowser: () => {} });
  t.after(() => studio.close());
  const ws = new WebSocket(studio.origin.replace(/^http/, 'ws') + `/api/projects/${encodeURIComponent(opened.id)}/events`,
    { headers: { 'x-studio-key': studio.key } });
  t.after(() => ws.close());
  const events = [];
  ws.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data);
    if (event.type === 'plugin' && event.plugin === 'autocut') events.push(event.data);
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const original = await film.readProjectFilm(root);
  const auth = await fetch(`${studio.origin}/api/mcp/door?project=${encodeURIComponent(opened.id)}`, { headers: { 'x-studio-key': studio.key } });
  assert.equal(auth.status, 200);
  const door = await auth.json();
  const call = await fetch(door.url, {
    method: 'POST', headers: { ...door.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: {
      name: 'autocut_broll-add', arguments: { from: 0, to: 4, shots: [{ template: 'sticker-title', label: 'Look here', cue: 'Display' }] },
    } }),
  });
  assert.equal(call.status, 200);
  const { result } = await call.json();
  assert.equal(result.isError, false, result.content[0].text);
  const receipt = JSON.parse(result.content[0].text);
  assert.equal(receipt.added[0].from, 1);
  assert.equal(receipt.sampleTimes.length, 3);
  assert.ok((await readFile(receipt.contactSheet)).byteLength > 0);
  assert.equal((await film.readProjectFilm(root)).value.tracks[0].clips[0].id, receipt.added[0].id);
  const activity = await fetch(`${studio.origin}/api/plugins/autocut/projects/${encodeURIComponent(opened.id)}/activity`, { headers: { 'x-studio-key': studio.key } });
  assert.deepEqual(await activity.json(), { running: null, reviews: [] });
  const step = events.find(e => e.type === 'edit-step');
  assert.equal(step?.label, 'Add B-roll');
  assert.ok(events.some(e => e.type === 'broll-review' && e.active));
  const history = async (token, direction) => {
    const res = await fetch(`${studio.origin}/api/plugins/autocut/projects/${encodeURIComponent(opened.id)}/history-step`, {
      method: 'POST', headers: { 'x-studio-key': studio.key, 'content-type': 'application/json' },
      body: JSON.stringify({ token, direction }),
    });
    assert.equal(res.status, 200);
    return (await res.json()).revision;
  };
  assert.equal(await history(step.token, 'undo'), original.rev);
  assert.equal(await history(step.token, 'redo'), receipt.revision);
  const removed = await fetch(`${studio.origin}/api/actions/autocut/broll-remove?project=${encodeURIComponent(opened.id)}`, {
    method: 'POST', headers: { 'x-studio-key': studio.key, 'content-type': 'application/json' },
    body: JSON.stringify({ input: { from: 0, to: 4 } }),
  });
  assert.equal((await removed.json()).ok, true);
  assert.deepEqual((await film.readProjectFilm(root)).value, original.value);
  const remove = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Missing remove history event')), 3000);
    function check() {
      const event = events.find(e => e.type === 'edit-step' && e.token !== step.token);
      if (!event) return;
      clearTimeout(timer);
      ws.removeEventListener('message', check);
      resolve(event);
    }
    ws.addEventListener('message', check);
    check();
  });
  assert.equal(remove.label, 'Remove B-roll');
  assert.equal(await history(remove.token, 'undo'), receipt.revision);
});

test('word timings use audible Auto Cut audio and ignore muted pictures and sounds', async (t) => {
  const root = await project(t);
  const view = `<!doctype html><section muted><video id="mute-track" src="assets/source.mp4#t=1,4"></video></section>
<section><video id="silent" src="assets/source.mp4#t=1,4" muted></video>
<video id="host" src="assets/source.mp4#t=1,4" at="4" muted></video></section>
<section data-promptcut-owner="host"><audio id="autocut-host-a1" src="assets/source.mp4#t=1.75,4" at="4.75"></audio></section>`;
  await writeFile(join(root, 'film.html'), view);
  const audible = await wordsForRange(root, { from: 0, to: 7, transcribe: false });
  assert.deepEqual(audible.words.map(({ clipId, text, start }) => [clipId, text, start]), [
    ['host', 'Spotify', 4.75], ['host', 'icon.', 5], ['host', 'Done.', 5.9],
  ]);
  await writeFile(join(root, 'film.html'), view.replace('data-promptcut-owner="host"', 'muted data-promptcut-owner="host"'));
  assert.deepEqual((await wordsForRange(root, { from: 0, to: 7, transcribe: false })).words, []);
});

test('disabling Auto Cut B-roll keeps a user clip and its row alongside legacy generated clips', async (t) => {
  const root = await project(t);
  const first = await changeBroll(root, { from: 0, to: 4, shots: [{ template: 'sticker-title', label: 'Owned' }] }, 'add', offline);
  await film.changeProjectFilm(root, (value) => {
    const row = value.tracks[0];
    row.attrs = { 'data-promptcut-broll-owner': 'host', 'data-promptcut-owner': 'host', title: 'Custom overlay row' };
    row.clips.push({ id: 'user', src: 'assets/source.mp4', at: 4, time: [0, 2] });
    return { value };
  });
  const result = await applyModules(root, { clipId: 'host', modules: { cuts: { on: false }, captions: { on: false }, broll: { on: false } } });
  assert.deepEqual(result.broll, []);
  const { value } = await film.readProjectFilm(root);
  const kept = value.tracks.find((track) => track.attrs?.title === 'Custom overlay row');
  assert.deepEqual(kept.clips.map(({ id }) => id), ['user']);
  assert.ok(!value.tracks.some((track) => track.clips.some(({ id }) => id === first.added[0].id)));
});

test('animated WebP cannot enter the still-image rendering path', async (t) => {
  const root = await project(t);
  const animated = Buffer.from('UklGRoQAAABXRUJQVlA4WAoAAAACAAAADwAADwAAQU5JTQYAAAD/////AABBTk1GKAAAAAAAAAAAAA8AAA8AAGQAAAJWUDhMDwAAAC8PwAMABxD1j/4HIqL/AQBBTk1GKAAAAAAAAAAAAA8AAA8AAGQAAABWUDhMDwAAAC8PwAMABxDR//4HIqL/AQA=', 'base64');
  await writeFile(join(root, 'assets/animated.webp'), animated);
  const input = { from: 0, to: 4, shots: [{ template: 'screenshot-zoom', assets: ['assets/animated.webp'] }] };
  await assert.rejects(changeBroll(root, input, 'add', offline), /Animated B-roll images/);
  assert.equal((await film.readProjectFilm(root)).text, filmText);
  await writeFile(join(root, 'assets/still.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
  await changeBroll(root, { from: 0, to: 4, shots: [{ template: 'screenshot-zoom', assets: ['assets/still.svg'] }] }, 'add', offline);
  await film.changeProjectFilm(root, (value) => {
    // Exercise inspector edits, which go directly to the page override.
    const image = value.tracks[0].clips[0].overrides.find(({ at }) => at === '#media1');
    image.style.backgroundImage = image.style.backgroundImage.replace('still.svg', 'animated.webp');
    return { value };
  });
  const { open } = await film.drawing();
  const drawing = await open(root, { root });
  t.after(() => drawing.close());
  await assert.rejects(drawing.film.seek(1), /Animated B-roll images/);
});

test('the whole plan is validated before acquisition and a stale commit cleans up fetched files for retry', async (t) => {
  const root = await project(t);
  const path = 'assets/image/icon.png';
  const reply = { images: [{ src: path }], warning: 'Apple promotional use — check terms before publishing.' };
  let calls = 0;
  let race = true;
  const get = async (staged) => {
    calls++;
    await mkdir(join(staged, 'assets/image'), { recursive: true });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ1sAAAAASUVORK5CYII=', 'base64');
    await writeFile(join(staged, path), png);
    await writeFile(join(staged, path + '.source.json'), JSON.stringify({
      provider: 'itunes', kind: 'app-icon', source_url: 'https://example.com/app.png', license: 'Apple promotional use — check terms', warning: reply.warning,
    }));
    if (race) await film.changeProjectFilm(root, (value) => { value.stage.w = 1000; return { value }; });
    return JSON.stringify(reply);
  };
  const shot = { fetch: [{ verb: 'app-icon', term: '1' }], start: 0 };
  await assert.rejects(changeBroll(root, { from: 0, to: 8, shots: [
    shot, { template: 'stat', label: 'Invalid', start: 4 },
  ] }, 'add', { ...offline, get }), /stat needs/);
  assert.equal(calls, 0);
  const input = { from: 0, to: 4, shots: [shot] };
  await assert.rejects(changeBroll(root, input, 'add', { ...offline, get }), /film changed/);
  await assert.rejects(readFile(join(root, path)), { code: 'ENOENT' });
  await assert.rejects(readFile(join(root, path + '.source.json')), { code: 'ENOENT' });
  race = false;
  const result = await changeBroll(root, input, 'add', { ...offline, get });
  assert.equal(calls, 2);
  assert.deepEqual(result.warnings, [reply.warning]);
  assert.ok(result.review.includes(reply.warning));
  assert.equal(JSON.parse(await readFile(join(root, path + '.source.json'), 'utf8')).warning, reply.warning);
});

test('authored pages keep their viewport and fit the stage or the requested inset', async (t) => {
  const root = await project(t);
  await mkdir(join(root, 'broll'));
  const head = '<!-- <meta name="viewport" content="width=1,height=1"> -->' +
    '<meta content="height=720, width=1280" name="viewport"><canvas width="1280" height="720"></canvas>';
  assert.equal(film.pageViewport('<meta name="viewport" content="width=device-width,initial-scale=1">'), null);
  assert.equal(film.pageViewport('<meta name="viewport" content="width=9000,height=100">'), null);
  for (const name of ['a', 'b']) await writeFile(join(root, 'broll', name + '.html'), head);
  await changeBroll(root, { from: 0, to: 4, shots: [
    { page: 'broll/a.html', start: 0 }, { page: 'broll/b.html', start: 2, placement: 'pip' },
  ] }, 'add', offline);
  const { value } = await film.readProjectFilm(root);
  const [whole, inset] = value.tracks[0].clips;
  assert.deepEqual(whole.size, { w: 1280, h: 720 });
  assert.deepEqual(inset.size, whole.size);
  assert.deepEqual(whole.box, { x: 0, y: 0, ...value.stage });
  assert.ok(inset.box.w < value.stage.w && inset.box.h < value.stage.h);
  const rect = film.pictureRect('page', whole.size, value.stage, whole.box);
  assert.equal(rect.w, value.stage.w);
  assert.ok(rect.y > 0 && rect.y + rect.h < value.stage.h);
});

test('a page of the agent\'s own goes in as a B-roll shot, timed to its cue, once; replace and remove take it like any other', async (t) => {
  const root = await project(t);
  const { value: original } = await film.readProjectFilm(root);
  await mkdir(join(root, 'broll'));
  await writeFile(join(root, 'broll/loop.html'), '<!doctype html><style>body{margin:0;background:#fbf8f1}</style><h1>Loop</h1><script>window.film={frame(){}}</script>');
  await assert.rejects(changeBroll(root, { from: 0, to: 4, shots: [{ page: 'broll/missing.html' }] }, 'add', offline), /no page/);
  await assert.rejects(changeBroll(root, { from: 0, to: 4, shots: [{ page: 'film.html' }] }, 'add', offline), /other than film.html/);
  await assert.rejects(changeBroll(root, { from: 0, to: 4, shots: [{ page: 'broll/loop.html', template: 'sticker-title' }] }, 'add', offline), /no template/);
  const result = await changeBroll(root, { from: 0, to: 4, shots: [{ page: 'broll/loop.html', cue: 'Spotify' }] }, 'add', offline);
  assert.deepEqual(result.added.map(({ id, from, to }) => [id, from, to]), [['broll-loop', 1.75, 4]]);
  const clip = (await film.readProjectFilm(root)).value.tracks[0].clips[0];
  assert.equal(clip.src, 'broll/loop.html');
  assert.deepEqual(clip.time, [0, 2.25]);
  await assert.rejects(changeBroll(root, { from: 5, to: 8, shots: [{ page: 'broll/loop.html' }] }, 'add', offline), /already appears/);
  await changeBroll(root, { from: 0, to: 4 }, 'remove', offline);
  assert.deepEqual((await film.readProjectFilm(root)).value.tracks, original.tracks);
});

test('a preview finishing after Undo reports an outdated snapshot and leaves the edit alone', async (t) => {
  const root = await project(t);
  const original = await film.readProjectFilm(root);
  await writeFile(join(root, 'assets/photo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"/>');
  const receipt = await changeBroll(root, { from: 0, to: 3, shots: [{ assets: ['assets/photo.svg'] }] }, 'add', {
    preview: async () => {
      await film.changeProjectFilm(root, () => ({ value: original.value }));
      return { review: ['Frames ready'] };
    },
  });
  assert.equal(receipt.stale, true);
  assert.equal(receipt.review[0], 'Frames ready');
  assert.match(receipt.warnings[0], /respect any undo/);
  assert.deepEqual((await film.readProjectFilm(root)).value, original.value);
});

test('unthemed stills and trimmed video use editable media clips, preserve speech and remove cleanly', async (t) => {
  const root = await project(t);
  const original = (await film.readProjectFilm(root)).value;
  const still = 'assets/still.svg', movie = 'assets/cutaway.mp4';
  await writeFile(join(root, still), '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"><rect width="800" height="500" fill="white"/></svg>');
  await copyFile(join(root, 'assets/source.mp4'), join(root, movie));
  const input = { from: 0, to: 6, shots: [{ start: 0, assets: [still] },
    { start: 3, assets: [movie], sourceStart: 2, fit: 'cover', placement: 'pip' }] };
  await assert.rejects(changeBroll(root, { ...input, shots: [{ assets: [movie], sourceStart: 5 }] }, 'add', offline), /source ends/);
  await assert.rejects(changeBroll(root, { ...input, shots: [{ assets: [still, movie] }] }, 'add', offline), /one asset/);
  await changeBroll(root, input, 'add', offline);
  const { value } = await film.readProjectFilm(root);
  const [image, video] = value.tracks[0].clips;
  assert.equal(image.src, still);
  assert.match(image.style, /object-fit: contain/);
  assert.equal(video.src, movie);
  assert.equal(video.volume, 0);
  assert.match(video.style, /object-fit: cover/);
  assert.ok(video.box.w < value.stage.w);
  assert.deepEqual(video.time, [2, 5]);
  assert.deepEqual(value.tracks[1], original.tracks[0]);
  await changeBroll(root, { from: 0, to: 6 }, 'remove', offline);
  assert.deepEqual((await film.readProjectFilm(root)).value.tracks, original.tracks);
});

test('naming a search result keeps the actual image, framing and credit', async (t) => {
  const root = await project(t);
  const src = 'assets/crater.svg';
  const get = async (folder) => {
    await mkdir(join(folder, 'assets'));
    await writeFile(join(folder, src), '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><circle r="90"/></svg>');
    await writeFile(join(folder, src + '.source.json'), JSON.stringify({ provider: 'openverse', kind: 'image', source_url: 'https://example.org/crater', license: 'CC0' }));
    return JSON.stringify({ images: [{ src }] });
  };
  const result = await changeBroll(root, { from: 0, to: 4, shots: [{
    label: 'Lunar crater', fit: 'contain', fetch: [{ verb: 'image-search', term: 'lunar crater' }],
  }] }, 'add', { ...offline, get });
  const [clip] = (await film.readProjectFilm(root)).value.tracks[0].clips;
  assert.equal(clip.src, src);
  assert.equal(clip.attrs.title, 'Lunar crater');
  assert.match(clip.style, /object-fit: contain/);
  assert.equal(result.assets[0].source.license, 'CC0');
});

test('distinct silent excerpts of one take can be brief, adjacent and independently replaceable', async (t) => {
  const root = await project(t);
  const movie = 'assets/cutaway.mov';
  execFileSync('ffmpeg', ['-loglevel', 'error', '-i', join(root, 'assets/source.mp4'), '-c', 'copy', join(root, movie)]);
  const add = (from, to, sourceStart) => changeBroll(root, { from, to, shots: [{ assets: [movie], sourceStart }] }, 'add', offline);
  const a = await changeBroll(root, { from: 0, to: .9, shots: [
    { assets: [movie], sourceStart: 3, end: .4 }, { assets: [movie], sourceStart: 1 },
  ] }, 'add', offline);
  assert.deepEqual(a.added.map(c => [c.src, c.from, c.to, c.sourceStart, c.sourceEnd]), [[movie, 0, .4, 3, 3.4], [movie, .4, .9, 1, 1.5]]);
  assert.ok(a.added.every(c => !c.template));
  assert.ok(a.sampleTimes.every(t => t >= 0 && t < .9));
  await assert.rejects(add(1, 2, 1.2), /already appears/);
  assert.equal((await film.readProjectFilm(root)).rev, a.revision);
  const b = await add(1, 1.12, 1.5);
  assert.ok(b.sampleTimes.every(t => t >= 1 && t < 1.12));
  const replaced = await changeBroll(root, { from: .4, to: .9, shots: [{ assets: [movie], sourceStart: 4 }] }, 'replace', offline);
  assert.deepEqual(replaced.removed, [a.added[1].id]);
  const now = (await film.readProjectFilm(root)).value.tracks[0].clips;
  assert.ok(now.every(c => c.volume === 0));
  assert.ok(now.some(c => c.id === a.added[0].id));
  assert.ok(now.some(c => c.id === b.added[0].id));
});

test('remove and cancel leave a user copy and the original film alone', async (t) => {
  const root = await project(t);
  const input = { from: .5, to: 1.1, shots: [{ assets: ['assets/source.mp4'], sourceStart: 3 }] };
  const a = await changeBroll(root, input, 'add', offline);
  await assert.rejects(changeBroll(root, input, 'remove', { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal((await film.readProjectFilm(root)).rev, a.revision);
  await film.changeProjectFilm(root, value => {
    const clips = value.tracks[0].clips;
    clips.push({ ...clips[0], id: 'copy', at: 3 });
    return { value };
  });
  const removed = await changeBroll(root, { from: 0, to: 5 }, 'remove', offline);
  assert.deepEqual(removed.removed, [a.added[0].id]);
  assert.deepEqual((await film.readProjectFilm(root)).value.tracks[0].clips.map(c => c.id), ['copy']);
});

test('a longer sequence shows every shot, including quick inserts', async (t) => {
  const root = await project(t);
  const shots = Array.from({ length: 8 }, (_, i) => ({ start: i / 4, assets: ['assets/source.mp4'], sourceStart: i }));
  const receipt = await changeBroll(root, { from: 0, to: 2, shots }, 'add', offline);
  assert.deepEqual(receipt.sampleTimes, shots.map(s => s.start + .125));
});

test('the real planner honours consecutive short ideas and drops late responses after manual changes', async (t) => {
  const root = await project(t);
  await writeFile(join(root, 'assets/source.vtt'), `WEBVTT

00:00:00.000 --> 00:00:07.500
<00:00:00.100>Look <00:00:00.400>up <00:00:00.900>now. <00:00:01.000>There <00:00:01.500>is <00:00:02.000>Earth. <00:00:02.600>Find <00:00:03.000>colour <00:00:03.500>film. <00:00:04.000>Here <00:00:05.000>it <00:00:06.000>is.
`);
  const own = { id: 'spot1', t: 7.7, color: 'red', name: 'Retake' };
  await film.writeMarkers(root, [own]);
  const ask = async (prompt, parse) => {
    assert.match(prompt, /Frame 1080×1920/);
    return { by: 'fixture', value: parse(JSON.stringify([0, 1, 2].map(from => ({ from, idea: 'Visual ' + from })))) };
  };
  const receipt = await findSpots(root, { ask });
  assert.equal(receipt.spots.length, 3);
  assert.equal(receipt.spots[0].id, 'spot2');
  assert.equal(receipt.spots[0].t, .1);
  assert.ok(receipt.spots[0].end <= 1);
  assert.deepEqual((await film.readMarkers(root))[0], own);
  const later = [{ ...own, name: 'Keep this' }];
  await assert.rejects(findSpots(root, { ask: async (...args) => {
    await film.writeMarkers(root, later);
    return ask(...args);
  } }), /timeline or markers changed/);
  assert.deepEqual(await film.readMarkers(root), later);
  const controller = new AbortController();
  await assert.rejects(findSpots(root, { signal: controller.signal, ask: async (...args) => {
    controller.abort();
    return ask(...args);
  } }), { name: 'AbortError' });
  assert.deepEqual(await film.readMarkers(root), later);
});

test('arrangement rejects a late proposal without updating the film or reuse cache', async (t) => {
  const { arrangeBroll } = await import('../arrange.mjs');
  const root = await project(t);
  await copyFile(join(root, 'assets/source.mp4'), join(root, 'assets/insert.mp4'));
  await mkdir(join(root, 'assets/inspiration'));
  await copyFile(join(root, 'assets/source.mp4'), join(root, 'assets/inspiration/old.mp4'));
  const initial = await film.readProjectFilm(root);
  const ask = async (prompt, parse, { images }) => {
    assert.equal(images.length, 1);
    assert.match(prompt, /Frame (1080|800)×1920/);
    return { by: 'fixture', value: parse('[{"clip":"C1","line":0,"word":"Spotify","from":1,"length":0.8}]') };
  };
  const controller = new AbortController();
  await assert.rejects(arrangeBroll(root, { signal: controller.signal, ask: (...args) => {
    controller.abort();
    return ask(...args);
  } }), { name: 'AbortError' });
  assert.equal((await film.readProjectFilm(root)).rev, initial.rev);
  await assert.rejects(arrangeBroll(root, { ask: async (...args) => {
    await film.changeProjectFilm(root, value => { value.stage.w = 800; return { value }; });
    return ask(...args);
  } }), /timeline changed/);
  await assert.rejects(readFile(join(root, '.autocut/arrange.json')), { code: 'ENOENT' });
  const done = await arrangeBroll(root, { ask });
  const result = await film.readProjectFilm(root);
  assert.equal(result.value.stage.w, 800);
  assert.equal(result.value.tracks[0].clips[0].volume, 0);
  assert.equal(done.placed[0].at, 1.75);
  assert.equal(done.placed[0].length, .8);
  await arrangeBroll(root, { ask: () => assert.fail('should reuse the plan') });
  assert.equal((await film.readProjectFilm(root)).rev, result.rev);
});
