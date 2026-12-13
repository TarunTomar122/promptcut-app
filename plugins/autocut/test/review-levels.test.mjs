import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { reviewLevels } from '../review-levels.mjs';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

test('review only offers editable voices, never writes the film and invalidates after source or edit changes',
  { skip: !hasFfmpeg }, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'levels-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, 'speech.wav');
    const page = join(root, 'film.html');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i',
      'aevalsrc=if(lt(t\\,2)\\,0.03\\,0.5)*sin(2*PI*440*t):s=16000:d=4', file]);
    const html = `<!doctype html>
<html><head><meta name="viewport" content="width=640, height=360"></head><body>
<section data-sound-role="voice">
  <audio id="quiet" src="speech.wav#t=0,2"></audio>
  <audio id="loud" src="speech.wav#t=2,4" at="2"></audio>
  <audio id="manual" src="speech.wav#t=0,2" at="4" volume="0.5" data-sound-manual="true"></audio>
</section>
<section locked data-sound-role="voice"><audio id="fixed" src="speech.wav#t=0,2" at="6"></audio></section>
<section muted data-sound-role="voice"><audio id="muted" src="speech.wav#t=0,2"></audio></section>
<section data-sound-role="music"><audio id="bed" src="speech.wav#t=0,4"></audio></section>
</body></html>`;
    await writeFile(page, html);
    const review = await reviewLevels(root);
    assert.deepEqual(review.rows.map(r => r.id), ['quiet', 'loud', 'manual', 'fixed']);
    assert.ok(review.rows.some(r => r.change));
    for (const r of review.rows.slice(2)) {
      assert.equal(r.fixed, true);
      assert.equal(r.change, null);
    }
    assert.deepEqual(await reviewLevels(root), review);
    assert.equal(await readFile(page, 'utf8'), html);
    const changed = new Date(Date.now() + 5000);
    await utimes(file, changed, changed);
    const next = await reviewLevels(root);
    assert.equal(next.rev, review.rev);
    assert.notEqual(next.identity, review.identity);
    await writeFile(page, html.replace('at="6"', 'at="7"'));
    const edited = await reviewLevels(root);
    assert.notEqual(edited.rev, review.rev);
    assert.notEqual(edited.identity, next.identity);
  });
