import assert from 'node:assert/strict';
import test from 'node:test';
import { launchVtts, NAME, WORDS, withLaunch } from '../launch/build.mjs';

const times = (vtt) => [...vtt.matchAll(/(\d\d:\d\d:\d\d\.\d{3}) --> (\d\d:\d\d:\d\d\.\d{3})/g)].map((m) => m.slice(1).map((t) => {
  const [h, mm, s] = t.split(':');
  return Number(h) * 3600 + Number(mm) * 60 + Number(s);
}));

test('the name and the words go on two caption tracks, no two lines of one track at once', () => {
  const stage = { w: 1920, h: 1080 };
  const cues = [{ start: 0, end: 2.5, text: 'I built', anchor: 'logo' }, { start: 2, end: 3.5, text: 'a tool', anchor: 'horizon' }];
  const { words, name } = launchVtts({ cues, stage, marks: [{ start: 0, end: 4, text: 'Trace' }], end: { start: 4, end: 7, text: 'Trace', logo: false } });
  assert.ok(name && name.includes('Trace') && !name.includes('I built'));
  assert.ok(!words.includes('Trace'));
  for (const file of [words, name]) {
    const spans = times(file);
    for (let i = 1; i < spans.length; i++) assert.ok(spans[i][0] >= spans[i - 1][1] - 1e-6, `overlap in ${file}`);
  }
  const film = withLaunch({ tracks: [] }, { stage, named: true });
  assert.deepEqual(film.tracks.flatMap((t) => (t.captions ? [t.captions.src] : [])), [NAME, WORDS]);
});
