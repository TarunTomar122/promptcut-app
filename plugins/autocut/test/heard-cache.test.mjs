import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/* A stand-in whisper-cli: it logs each run, and its words depend on the audio it is given (one word per piece, named by
   the bytes), so a wrong reuse shows as wrong words. Real speech runs are measured outside the test suite. */
const dir = await mkdtemp(join(tmpdir(), 'pc-heard-cache-'));
const cli = join(dir, 'whisper-cli');
const runs = join(dir, 'runs.log');
const model = join(dir, 'ggml-test.bin');
await writeFile(model, 'model one');
await writeFile(cli, `#!/usr/bin/env node
const fs = require('fs'), crypto = require('crypto');
const a = process.argv.slice(2);
if (a.includes('--help')) process.exit(0);
const wav = a[a.indexOf('-f') + 1], out = a[a.indexOf('-of') + 1];
const pcm = fs.readFileSync(wav).subarray(44);
const sum = crypto.createHash('sha1').update(pcm).update(a.includes('--prompt') ? 'fillers' : 'clean').digest('hex').slice(0, 8);
fs.appendFileSync(${JSON.stringify(runs)}, sum + '\\n');
const ms = Math.round(pcm.length / 32);
fs.writeFileSync(out + '.json', JSON.stringify({ transcription: [{ tokens: [
  { text: ' w' + sum, offsets: { from: 0, to: Math.min(500, ms) } }] }] }));
`);
await chmod(cli, 0o755);
process.env.PROMPTCUT_WHISPER_CLI = cli;
process.env.PROMPTCUT_WHISPER_MODEL = model;
const speech = await import('../speech.mjs');
const { SAMPLE_RATE, transcribe, recoverSkipped } = speech;

const count = async () => (await readFile(runs, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
const tone = (seconds, seed) => Int16Array.from({ length: seconds * SAMPLE_RATE }, (_, i) => Math.round(8000 * Math.sin(i / (7 + seed))));
const scratch = () => mkdtemp(join(dir, 'tmp-'));

test.after(() => rm(dir, { recursive: true, force: true }));

test('the same samples heard the same way are heard once, whatever name the caller gives them', async () => {
  const pcm = tone(150, 1);
  const quiet = [[59.5, 60.5]];
  const before = await count();
  const first = await transcribe(pcm, await scratch(), undefined, { quiet, key: 'autocut-signature' });
  const pieces = (await count()) - before;
  assert.equal(pieces, 2);
  /* captions over the same stretch (another key), and a cut with a new fade (another signature): nothing heard again */
  assert.deepEqual(await transcribe(pcm, await scratch(), undefined, { quiet, key: 'captions:abc:0:150' }), first);
  assert.deepEqual(await transcribe(pcm, await scratch(), undefined, { quiet }), first);
  assert.equal((await count()) - before, pieces);
  /* the words given back are copies: changing them does not change what is kept */
  first[0].text = 'changed';
  assert.notEqual((await transcribe(pcm, await scratch(), undefined, { quiet }))[0].text, 'changed');
});

test('other audio, another mode or another model file is heard again', async () => {
  const pcm = tone(20, 2);
  const before = await count();
  const once = await transcribe(pcm, await scratch());
  assert.equal((await count()) - before, 1);
  /* one sample different */
  const edited = pcm.slice();
  edited[1234] += 1;
  const other = await transcribe(edited, await scratch());
  assert.notDeepEqual(other, once);
  assert.equal((await count()) - before, 2);
  /* clean dialogue and the quick search are other modes */
  await transcribe(pcm, await scratch(), undefined, { preserveFillers: false });
  await transcribe(pcm, await scratch(), undefined, { quick: true });
  assert.equal((await count()) - before, 4);
  /* the model file replaced at the same path */
  await writeFile(model, 'model two, larger');
  await utimes(model, new Date(), new Date(Date.now() + 5000));
  await transcribe(pcm, await scratch());
  assert.equal((await count()) - before, 5);
});

test('a kept folder carries what was heard past a restart; a damaged or foreign file is heard again', async () => {
  const keep = join(dir, 'keep');
  const pcm = tone(30, 3);
  const before = await count();
  const heard = await transcribe(pcm, await scratch(), undefined, { keep });
  assert.equal((await count()) - before, 1);
  await new Promise((r) => setTimeout(r, 50)); // the kept file is written without waiting
  const files = await readdir(keep);
  assert.equal(files.length, 1);
  /* a fresh module: nothing in memory */
  const restarted = await import('../speech.mjs?restart');
  assert.deepEqual(await restarted.transcribe(pcm, await scratch(), undefined, { keep }), heard);
  assert.equal((await count()) - before, 1);
  /* a file whose id does not match its name is not trusted */
  const kept = JSON.parse(await readFile(join(keep, files[0]), 'utf8'));
  await writeFile(join(keep, files[0]), JSON.stringify({ ...kept, id: 'other' }));
  const again = await import('../speech.mjs?again');
  assert.deepEqual(await again.transcribe(pcm, await scratch(), undefined, { keep }), heard);
  assert.equal((await count()) - before, 2);
});

test('a hole listened to again is not heard again on the next run', async () => {
  const pcm = tone(12, 4);
  const quiet = [[0, 2], [5, 6]];
  const words = [{ text: 'hello', start: 2.1, end: 2.6 }];
  const before = await count();
  const first = await recoverSkipped(pcm, words, quiet, await scratch());
  const heard = (await count()) - before;
  assert.ok(heard >= 1);
  assert.deepEqual(await recoverSkipped(pcm, words, quiet, await scratch()), first);
  assert.equal((await count()) - before, heard);
});

test('a kept file cut short, broken, empty or of the wrong shape is heard again, never fails the run', async () => {
  const keep = join(dir, 'keep-broken');
  const pcm = tone(10, 5);
  const before = await count();
  const heard = await transcribe(pcm, await scratch(), undefined, { keep });
  await new Promise((r) => setTimeout(r, 50));
  const [name] = await readdir(keep);
  const full = await readFile(join(keep, name), 'utf8');
  const bad = [full.slice(0, Math.floor(full.length / 2)), '{not json', '', 'null', '7', JSON.stringify({ id: JSON.parse(full).id, words: 'x' })];
  for (const [i, text] of bad.entries()) {
    await writeFile(join(keep, name), text);
    const fresh = await import(`../speech.mjs?broken-${i}`);
    assert.deepEqual(await fresh.transcribe(pcm, await scratch(), undefined, { keep }), heard, `kept file ${JSON.stringify(text.slice(0, 20))}`);
    await new Promise((r) => setTimeout(r, 50)); // its rewrite lands before the next damage
  }
  assert.equal((await count()) - before, 1 + bad.length);
  /* heard again, the file is whole again and the next restart reads it */
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(await readFile(join(keep, name), 'utf8'), full);
});
