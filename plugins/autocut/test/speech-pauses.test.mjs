import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactPauses } from '../speech-pauses.mjs';
import { currentSpeech } from '../recordings.mjs';

const pcm = new Int16Array(16000 * 6).map((_, i) => i % 32000);
const energy = Array(600).fill(-70);

test('only measured deep quiet strictly inside the recording can be compacted', () => {
  assert.equal(compactPauses(pcm, [[0,1.5],[2,2.8],[4,6]], energy), null);
  const bins = [...energy];
  bins[180] = -54;
  assert.equal(compactPauses(pcm, [[1,3]], bins), null);
  assert.equal(compactPauses(pcm, [[1,3]], []), null);
});

test('two gaps map PCM, progress and individual timestamps back to the original recording', () => {
  const orig = pcm.slice();
  const plan = compactPauses(pcm, [[1,2.5],[2.6,2.8],[3,5]], energy);
  assert.deepEqual(plan.quiet, [[1,1.44],[1.54,1.74],[1.94,2.38]]);
  assert.equal(plan.input.length, 3.38 * 16000);
  assert.equal(plan.original(3.38), 6);
  assert.equal(plan.original(.99), .99);
  for (let k = 0; k < plan.input.length; k += 16)
    assert.equal(plan.input[k], orig[Math.round(plan.original(k/16000)*16000)]);
  const words = plan.restore([{text:'a',start:0,end:.9},{text:'b',start:1.55,end:1.9},{text:'c',start:2.5,end:3}]);
  assert.deepEqual(words.map(w => [w.start,w.end]), [[0,.9],[2.61,2.96],[5.12,5.62]]);
  assert.deepEqual(pcm, orig);
});

test('a word spanning an ambiguous gap ends on its spoken side, never over the entire silence', () => {
  const plan = compactPauses(pcm, [[1,3]], energy);
  const [a,b] = plan.restore([{text:'week.',start:.88,end:1.5},{text:'It',start:1.5,end:1.6}]);
  assert.equal(a.end,1.22);
  assert.equal(b.start,3.06);
  const [c,d] = plan.restore([{text:'week.',start:.7,end:.98},{text:'It',start:.98,end:1.45}]);
  assert.equal(c.end,.98);
  assert.equal(d.start,2.78);
});

test('both audition and transcription must use the same model and pause clock', () => {
  const old = {voice:[], words:[], model:'local', quiet:[[1,3]]};
  assert.equal(currentSpeech(old,'local'),false);
  assert.equal(currentSpeech({...old, quiet:[]},'local'),true);
  assert.equal(currentSpeech({...old, pauseVersion:2},'local'),true);
  assert.equal(currentSpeech({...old, pauseVersion:2},'other'),false);
});
