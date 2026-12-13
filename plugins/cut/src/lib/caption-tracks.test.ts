import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readVtt } from '@promptcut/film/page';
import { captionTrackNow, followCaptionEdits, loadCaptionTrack, writeCaptionTracksWith } from './caption-tracks.ts';

const words = (line: string) => 'WEBVTT\n\nc1\n00:00:00.000 --> 00:00:01.000\n' + line + '\n';

for (const changedAgain of [false, true]) {
  test('a failed linked trim rolls back only its own writes' + (changedAgain ? ', even after a second editor saves' : ''), async t => {
    const id = 'linked-' + changedAgain;
    const files = new Map(['a', 'b', 'c'].map(key => [key, words(key)]));
    const writes: string[] = [];
    t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
      if (init.method !== 'PUT') {
        const src = new URL(path, 'http://localhost').searchParams.get('src')!;
        return Response.json({ text: files.get(src) });
      }
      const { src, text, expect } = JSON.parse(String(init.body));
      writes.push(src);
      if (src === 'b' && changedAgain) files.set('a', words('edited again'));
      if (files.get(src) !== expect) return Response.json({}, { status: 409 });
      files.set(src, text);
      return Response.json({ ok: true });
    });
    for (const src of files.keys()) await loadCaptionTrack(id, src);
    files.set('b', words('elsewhere'));
    files.set('c', words('untouched'));
    const why = await writeCaptionTracksWith(id, [...files.keys()].map(src => ({ src, next: readVtt(words('trimmed')) })));
    assert.match(String(why), /captions changed/);
    assert.equal(String(why).includes('could not be restored'), changedAgain);
    assert.deepEqual(writes, ['a', 'b', 'a']);
    assert.deepEqual([...files.values()], [words(changedAgain ? 'edited again' : 'a'), words('elsewhere'), words('untouched')]);
    assert.equal(captionTrackNow(id, 'b')?.cues[0]?.text, 'elsewhere');
  });
}

test('an older read or failed refresh does not empty the last readable captions', async t => {
  const old = Promise.withResolvers<Response>();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) return old.promise;
    if (calls === 2) return Response.json({ text: words('new') });
    return Response.json({}, { status: 503 });
  });
  const earlier = loadCaptionTrack('out-of-order', 'words');
  await loadCaptionTrack('out-of-order', 'words');
  old.resolve(Response.json({ text: words('old') }));
  await earlier;
  await loadCaptionTrack('out-of-order', 'words');
  assert.equal(captionTrackNow('out-of-order', 'words')?.cues[0]?.text, 'new');
});

test('the caption preview is read-only and becomes one checked save with undo and redo', async t => {
  let disk = words('initial');
  const writes: string[] = [];
  const id = 'preview', src = 'auto.vtt';
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (!init.method) return Response.json({ text: disk });
    const { text, expect } = JSON.parse(String(init.body));
    if (init.method === 'POST') {
      assert.match(path, /captions-now$/);
      assert.match(text, /trimmed/);
      return Response.json({ text: words('aligned') });
    }
    assert.equal(expect, disk);
    writes.push(text);
    disk = text;
    return Response.json({ ok: true });
  });
  await loadCaptionTrack(id, src);
  const edit = { ops: [], files: [{ src, next: readVtt(words('trimmed')) }], follow: [{ src, clips: [{ time: [1, 2] }] }] };
  assert.equal(await followCaptionEdits(id, edit), null);
  assert.equal(writes.length, 0);
  const step = await writeCaptionTracksWith(id, edit.files);
  assert.ok(step && typeof step !== 'string');
  assert.equal(await step.undo(), null);
  assert.equal(await step.redo(), null);
  assert.deepEqual(writes, [words('aligned'), words('initial'), words('aligned')]);
});

test('a preview which failed or raced a correction cannot overwrite it', async t => {
  const id = 'raced-preview', src = 'auto.vtt';
  let disk = words('initial'), fail = true;
  t.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    if (!init.method) return Response.json({ text: disk });
    assert.equal(init.method, 'POST');
    if (fail) return Response.json({}, { status: 503 });
    disk = words('outside correction');
    await loadCaptionTrack(id, src);
    return Response.json({ text: words('late') });
  });
  await loadCaptionTrack(id, src);
  const preview = () => followCaptionEdits(id, { ops: [], files: [], follow: [{ src, clips: [{ time: [1, 2] }] }] });
  assert.match(String(await preview()), /check the timed captions/);
  fail = false;
  assert.match(String(await preview()), /changed/);
  assert.equal(captionTrackNow(id, src)?.cues[0]!.text, 'outside correction');
});
