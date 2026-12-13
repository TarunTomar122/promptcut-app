import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handOffEdit, launchRequest, styleRequest, type StyleRequest } from './edit-request.ts';

const request: StyleRequest = {
  reference: 'https://example.org/inspiration', clips: ['assets/a.mov', 'assets/diagram.png', 'assets/my song.wav'],
  edit: 'auto', soundtrack: 'match', brief: 'Keep the ending.\nTitle: My first week', briefPath: 'assets/brief/outline.pdf', length: 45,
};

test('reference and footage stay distinct, regardless of URL, format or audio preference', () => {
  for (const reference of ['https://www.youtube.com/watch?v=abcd', 'https://example.org/shorts/001', 'assets/inspiration/v.mp4']) {
    for (const edit of ['auto', 'voice', 'music'] as const) {
      const message = styleRequest({ ...request, reference, edit });
      for (const value of [reference, ...request.clips, request.brief!, request.briefPath!, '45 seconds', 'editable']) assert.ok(message.includes(value));
      assert.match(message, /shot breakdown and storyboard/);
      assert.doesNotMatch(message, /promptcut |like-video|preset|module|recipe/);
      if (edit === 'voice') assert.match(message, /Keep my voice/);
    }
  }
});

test('reference audio requires an explicit choice that is still visible', () => {
  for (const edit of ['voice', 'auto', 'music'] as const) {
    for (const soundtrack of ['none', 'match', 'original'] as const) {
      const message = styleRequest({ ...request, edit, soundtrack });
      assert.equal(message.includes('use the reference audio'), edit === 'music' && soundtrack === 'original');
      assert.equal(message.includes('No music'), edit === 'music' && soundtrack === 'none');
    }
  }
});

test('large drops retain the full brief and file lists cannot introduce new lines', () => {
  const clips = Array(6000).fill('assets/long-name.mp4');
  const message = styleRequest({ ...request, clips });
  assert.match(message, /6000 files directly in assets/);
  assert.ok(message.endsWith(request.brief!));
  assert.ok(!styleRequest({ ...request, clips: ['assets/test\nTitle: change.mov'] }).includes('\nTitle: change'));
});

test('launch preserves roles without a prescribed sequence', () => {
  const words = launchRequest('assets/me.mp4', ['assets/screens/first.mov', 'assets/screens/end.mov'], 'Trace', 'assets/brand/logo.png');
  for (const value of ['me.mp4', 'first.mov', 'end.mov', 'Trace', 'logo.png']) assert.ok(words.includes(value));
  assert.doesNotMatch(words, /montage|autocut|archive|promptcut/);
});

test('unconfirmed handoff never retries, truncates or substitutes an editor', async () => {
  const edit = { projectId: 'new', message: styleRequest(request) };
  let calls = 0;
  assert.equal(await handOffEdit(undefined, edit), false);
  assert.equal(await handOffEdit(async () => { calls++; return true; }, { ...edit, message: 'x'.repeat(100001) }), false);
  assert.equal(calls, 0);
  assert.equal(await handOffEdit(async () => { calls++; return false; }, edit), false);
  assert.equal(await handOffEdit(async () => { calls++; throw Error('lost'); }, edit), false);
  assert.equal(await handOffEdit(() => { calls++; return new Promise(() => {}); }, edit, 5), false);
  assert.equal(await handOffEdit(async (id, message) => { calls++; assert.equal(id, edit.projectId); assert.equal(message, edit.message); return true; }, edit), true);
  assert.equal(calls, 4);
});
