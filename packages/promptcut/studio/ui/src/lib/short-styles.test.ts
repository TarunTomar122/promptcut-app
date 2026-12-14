import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SHORT_STYLES, shortStyle, shortStyleRequest, shortUrl, shortPoster } from './short-styles.ts';

const IDS = ['hormozi', 'mayya', 'abdaal', 'abram', 'mkbhd', 'digiovanni', 'king', 'schiffer'];

test('the eight styles, in order, each with its own name and direction', () => {
  assert.deepEqual(SHORT_STYLES.map((style) => style.id), IDS);
  for (const key of ['name', 'line'] as const) {
    assert.equal(new Set(SHORT_STYLES.map((style) => style[key])).size, 8, key);
  }
  assert.equal(shortStyle('abdaal')?.name, 'Ali Abdaal');
  assert.equal(shortStyle('nope'), undefined);
});

test('every brief asks the agent to watch, choose, adapt and check, with one editable vertical film', () => {
  for (const style of SHORT_STYLES) {
    const request = shortStyleRequest(style, { files: ['assets/talk.mp4', 'assets/logo.png'] });
    assert.ok(request.startsWith(`Make one editable vertical short in the ${style.name} style from my material.`), style.id);
    assert.match(request, /My files: "assets\/talk.mp4", "assets\/logo.png"/);
    assert.match(request, /watch all of my footage/);
    assert.match(request, /listen to the audio/);
    assert.match(request, /as the hook/);
    assert.match(request, /Adapt this to my material/);
    assert.match(request, /voice clear/);
    assert.match(request, /timing easy to follow/);
    assert.match(request, /Check rendered frames/);
    assert.match(request, /Vertical 9:16 unless/);
    for (const shot of style.examples) assert.ok(request.includes(shot.observation), style.id);
    assert.doesNotMatch(request, /My notes/);
  }
});

test('no bundled media, fixed time, plan gate or preference override in any brief', () => {
  for (const style of SHORT_STYLES) {
    const request = shortStyleRequest(style, { files: ['assets/a.mov'] });
    assert.doesNotMatch(request, /\.jpg|inspiration|\bOllo\b|Ted\.mp4/i, style.id);
    assert.doesNotMatch(request, /\b\d+(\.\d+)?\s*(s|sec|secs|seconds?|minutes?|fps|bpm)\b/i, style.id);
    assert.doesNotMatch(request.replace('Vertical 9:16', ''), /\d:\d\d/, style.id);
    assert.doesNotMatch(request, /\bplan\b|approv|ask me|confirm|ignore|preferences|settings/i, style.id);
    assert.ok(request.length < 3000, style.id);
  }
});

test('the exact pair of public Shorts on each card reaches the editor, with no reused video', () => {
  const videos = new Set<string>();
  for (const style of SHORT_STYLES) {
    const message = shortStyleRequest(style, { files: ['assets/movie.mp4'] });
    assert.match(message, /reference-video and reference-shots/);
    assert.match(message, /Never insert their footage/);
    assert.equal(message.match(/youtube.com\/shorts\//g)?.length, 2);
    for (const shot of style.examples) {
      assert.match(shot.id, /^[a-zA-Z0-9_-]{11}$/);
      assert.equal(shortPoster(shot), 'https://i.ytimg.com/vi/' + shot.id + '/oar2.jpg');
      assert.ok(message.includes(shortUrl(shot)));
      videos.add(shot.id);
    }
  }
  assert.equal(videos.size, 16);
});

test('notes come last, whole, and win over the style', () => {
  const note = 'Square, not vertical.\nNo music at all.';
  const request = shortStyleRequest(shortStyle('abram')!, { files: ['assets/a.mp4'], note: `  ${note}\n` });
  assert.ok(request.endsWith('My notes. These win over the style direction:\n' + note));
  assert.doesNotMatch(shortStyleRequest(shortStyle('abram')!, { files: ['assets/a.mp4'], note: '  \n' }), /My notes/);
});

test('all creator styles require media and keep any links in the optional notes', () => {
  const note = 'Use the colours from https://example.org/new';
  for (const style of SHORT_STYLES) {
    assert.throws(() => shortStyleRequest(style, { files: [], note }), /Add a video/);
    const request = shortStyleRequest(style, { files: ['assets/demo.mp4'], note });
    assert.ok(request.endsWith(note));
    assert.doesNotMatch(request, /product page|I have not added footage/);
  }
});

test('file names are quoted as imported, and a very long list points at the folder instead of being cut', () => {
  const odd = 'assets/my "best" take\n(2).mp4';
  assert.ok(shortStyleRequest(shortStyle('king')!, { files: [odd] }).includes(JSON.stringify(odd)));
  const many = Array.from({ length: 900 }, (_, i) => `assets/${'clip'.repeat(15)}-${i}.mp4`);
  const request = shortStyleRequest(shortStyle('king')!, { files: many });
  assert.match(request, /My files: all 900 files directly in assets\//);
  assert.ok(request.length < 100000);
});

test('one saved video carries the measured style, with no remote title or name in the instructions', () => {
  const example = { id: 'ig-example', url: 'https://www.instagram.com/reel/example/', title: 'Remote title', observation: '8 cuts per minute.' };
  const request = shortStyleRequest({ id:'saved-demo', saved:true, name:'Remote name', line:'One example', examples:[example] },
    { files:['assets/clip.mov'], note:'Keep it quiet.' });
  assert.ok(request.includes(example.url) && request.includes(example.observation));
  assert.ok(request.endsWith('Keep it quiet.'));
  assert.doesNotMatch(request, /Remote title|Remote name|both originals/);
});
