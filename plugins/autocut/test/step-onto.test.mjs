import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stepOnto } from '../step-onto.mjs';

const film = (clips, title) => ({ tracks: [{ clips }, { clips: title ? [title] : [] }] });
const voice = (volume) => ({ id: 'v1', src: 'a.mp4', at: 0, time: [0, 5], ...(volume ? { volume } : {}) });
const music = (volume) => ({ id: 'm1', src: 'm.mp3', at: 0, time: [0, 5], ...(volume ? { volume } : {}) });
const title = { id: 't1', src: 'title.html', at: 1, time: [0, 2] };

test('an Auto step is undone on a film changed since: only its clips turned back, the later change kept', () => {
  const before = film([voice(), music()]);
  const after = film([voice(0.6), music(0.1)]);
  const now = film([voice(0.6), music(0.1)], title);
  const undone = stepOnto(after, before, now);
  assert.deepEqual(undone, film([voice(), music()], title));
});

test('a later change to the same clip leaves the step as it is (null)', () => {
  const before = film([voice(), music()]);
  const after = film([voice(0.6), music(0.1)]);
  const now = film([voice(0.6), music(0.3)]);
  assert.equal(stepOnto(after, before, now), null);
});

test('a clip the step added is taken away, one it took away comes back where it stood', () => {
  const before = film([voice(), music()]);
  const after = film([voice()]);
  const now = film([voice()], title);
  assert.deepEqual(stepOnto(after, before, now), film([voice(), music()], title));
  assert.deepEqual(stepOnto(before, after, film([voice(), music()], title)), film([voice()], title));
});
