import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ffmpeg } from '../launch/sheet.mjs';
import { recording } from '../recordings.mjs';
import { cleanWords, compareKey, rushesSpeech, rushTakes, shortCorrection } from '../rushes-speech.mjs';

const hasFfmpeg = (() => {
  try { execFileSync('ffmpeg', ['-version']); return true; }
  catch { return false; }
})();

/** Words of one or more lines, evenly timed from `start`. */
function said(start, ...lines) {
  const words = [];
  let at = start;
  for (const line of lines) {
    for (const word of line.split(' ')) { words.push({ word, start: at, end: at + 0.3 }); at += 0.35; }
    at += 1; // a pause between lines
  }
  return words;
}
const file = (name, words, voice) => ({ file: name, words, ...(voice ? { voice } : {}) });
const texts = (take) => take.alternatives.map((a) => `${a.file}@${a.start}: ${a.text}`);

test('the same line in two recordings is one likely take, linked to its exact words', () => {
  const a = said(0, 'Welcome back to the studio.', 'Today we build a small wooden chair from scratch.');
  const b = said(2, 'Today we build a small wooden chair from scratch.', 'First cut the legs.');
  const [take, ...rest] = rushTakes([file('a.mp4', a), file('b.mp4', b)]);
  assert.equal(rest.length, 0);
  assert.equal(take.confidence, 'likely');
  assert.equal(take.spread, 'across-files');
  assert.deepEqual(take.alternatives.map((x) => x.file), ['a.mp4', 'b.mp4']);
  const [x, y] = take.alternatives;
  assert.deepEqual(x.words, [5, 13]);
  assert.equal(a[x.words[0]].start, x.start);
  assert.equal(a[x.words[1]].end, x.end);
  assert.equal(x.text, 'Today we build a small wooden chair from scratch.');
  assert.deepEqual(y.words, [0, 8]);
  assert.equal(y.start, 2);
  assert.equal(x.similarity, 1);
  assert.equal(y.similarity, 1);
  assert.ok(!('keep' in take) && !('cut' in take), 'nothing is chosen');
});

test('a reworded take or one with other numbers is unsure, and shows the difference', () => {
  const a = said(0, 'The battery lasts about ten hours on a single charge.');
  const b = said(0, 'The battery lasts about 12 hours on a single charge.');
  const c = said(0, 'The battery usually lasts about ten hours on one charge.');
  const d = said(0, 'Shipping is free for every order over fifty dollars.');
  const takes = rushTakes([file('a.mp4', a), file('b.mp4', b), file('c.mp4', c), file('d.mp4', d)]);
  assert.equal(takes.length, 1);
  const [take] = takes;
  assert.equal(take.confidence, 'unsure');
  assert.ok(take.reasons.includes('numbers or negation differ'));
  assert.ok(take.reasons.includes('worded differently'));
  assert.ok(!take.alternatives.some((alt) => alt.file === 'd.mp4'), 'an unrelated line is no take');
  const twelve = take.alternatives.find((alt) => alt.file === 'b.mp4');
  const ref = take.alternatives[take.reference];
  assert.notEqual(ref.file, 'b.mp4');
  assert.ok(twelve.differs.extra.includes('12') && twelve.differs.missing.includes('10'), JSON.stringify(twelve));
  assert.equal(twelve.confidence, 'unsure');
});

test('deliberate repeats are never likely: lists, emphasis, build-ups and late recaps', () => {
  const list = said(0, 'It could ask the gripper to rotate the cup.', 'It could ask the gripper to open the cup.');
  const emphasis = said(0, 'Never give up now.', 'Never give up now.');
  const build = said(0, 'We made the app faster this week.', 'We made the app faster this week for every single user.');
  const recap = [...said(0, 'Good tools make small teams feel much bigger.'), ...said(200, 'Good tools make small teams feel much bigger.')];
  for (const [name, words] of [['list', list], ['emphasis', emphasis], ['build', build], ['recap', recap]]) {
    const takes = rushTakes([file(`${name}.mp4`, words)]);
    assert.ok(takes.every((take) => take.confidence === 'unsure'), `${name}: ${JSON.stringify(takes)}`);
  }
  const [listTake] = rushTakes([file('l.mp4', list)]);
  assert.ok(listTake.reasons.some((r) => /list or contrast/.test(r)));
  assert.ok(rushTakes([file('r.mp4', recap)])[0].reasons.some((r) => /recap/.test(r)));
  assert.ok(rushTakes([file('b.mp4', build)])[0].reasons.some((r) => /build-up/.test(r)));
  assert.equal(rushTakes([file('e.mp4', emphasis)])[0].reasons[0], 'short line');
});

test('an abandoned take and a spoken cue in one recording are a likely take with the cue noted', () => {
  const words = said(0, 'So the reason we moved our whole office to', 'Let me redo that.',
    'So the reason we moved our whole office to Lisbon was the weather.');
  const [take] = rushTakes([file('one.mp4', words)]);
  assert.equal(take.confidence, 'likely');
  assert.equal(take.spread, 'one-file');
  assert.deepEqual(take.alternatives.map((a) => a.complete), [false, true]);
  assert.equal(take.reference, 1);
  assert.deepEqual(take.cues.map((c) => c.text), ['Let me redo that.']);
  const other = said(1, 'The reason we moved our whole office to Lisbon was the weather.');
  const [both] = rushTakes([file('one.mp4', words), file('two.mp4', other)]);
  assert.equal(both.confidence, 'likely', 'a dropped opening word is still the same line');
  assert.equal(both.spread, 'mixed');
  assert.deepEqual(both.alternatives.at(-1).differs, { missing: ['so'], extra: [] });
});

test('two lines said together in two recordings are one passage take', () => {
  const a = said(0, 'Coffee is a ritual for most people.', 'It wakes you up before the day begins.', 'Unrelated closing words here today.');
  const b = said(30, 'Coffee is a ritual for most people.', 'It wakes you up before the day begins.');
  const takes = rushTakes([file('a.mp4', a), file('b.mp4', b)]);
  assert.equal(takes.length, 1, JSON.stringify(takes.map(texts)));
  assert.deepEqual(takes[0].alternatives.map((x) => x.lines), [2, 2]);
  assert.equal(takes[0].alternatives[1].text, 'Coffee is a ritual for most people. It wakes you up before the day begins.');
  assert.equal(takes[0].alternatives[1].start, 30);
});

test('real transcript words are decoded safely: tags, glued tags, bad times, number words', () => {
  const { words, tags } = cleanWords([
    { text: ' Hello[BLANK_AUDIO]', start: -0.2, end: 0.4 },
    { text: '[BLANK_AUDIO]', start: 0.5, end: 3 },
    { text: '(laughs)', start: 3, end: 3.4 },
    { text: 'world.', start: 9, end: 12 },
    { text: 'bad', start: NaN, end: 1 },
    { text: '...', start: 1, end: 1.1 },
    { text: 'early', start: 0.45, end: 0.3 },
  ], 10);
  assert.deepEqual(words, [
    { word: 'Hello', start: 0, end: 0.4 },
    { word: 'early', start: 0.45, end: 0.45 },
    { word: 'world.', start: 9, end: 10 },
  ]);
  assert.deepEqual(tags.map((t) => t.text), ['[BLANK_AUDIO]', '(laughs)']);
  assert.equal(compareKey('Three,'), '3');
  assert.equal(compareKey('1,000'), '1000');
  assert.equal(compareKey('1'), 'one', '"one" is often not a number, so it is never a fact');
  assert.equal(compareKey('Don’t'), "don't");
  const a = said(0, 'We sold three thousand copies in the first week.');
  const b = said(0, 'We sold 3 thousand copies in the first week.');
  assert.equal(rushTakes([file('a.mp4', a), file('b.mp4', b)])[0].confidence, 'likely');
});

test('words over silence or in a transcription loop are unclear and never matched', () => {
  const line = 'Thank you so much for watching this video today.';
  const a = said(0, line);
  const b = said(0, line);
  const quiet = Array.from({ length: 6 }, () => ({ loudness: null, pitch: [] }));
  const loop = said(0, 'you you you you you you you');
  const takes = rushTakes([file('a.mp4', a), file('b.mp4', b, quiet), file('c.mp4', loop)]);
  assert.equal(takes.length, 0);
  const files = [file('b.mp4', b, quiet)];
  assert.equal(rushTakes(files).length, 0);
});

test('long rushes stay bounded', () => {
  const lines = Array.from({ length: 1500 }, (_, i) => `Line number ${i} talks about topic ${i % 37} with some extra words.`);
  const t0 = performance.now();
  const takes = rushTakes([file('long.mp4', said(0, ...lines))]);
  assert.ok(performance.now() - t0 < 5000);
  assert.ok(takes.every((take) => take.confidence === 'unsure'), 'different numbers are never likely');
});

test('bad input is refused before any work', async () => {
  await assert.rejects(rushesSpeech('/nowhere', []), /one or more/);
  await assert.rejects(rushesSpeech('/nowhere', ['a.mp4', 'a.mp4']), /listed twice/);
  await assert.rejects(rushesSpeech('/nowhere', [3]), /relative/);
});

/* real tiny clips: tone stands in for speech, injected words stand in for the model */
async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'pc-rushes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  const clip = (name, seconds, audio) => ffmpeg(['-f', 'lavfi', '-i', `color=gray:size=64x36:rate=10:duration=${seconds}`,
    ...(audio ? ['-f', 'lavfi', '-i', `${audio}:duration=${seconds}`, '-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-ac', '1', '-ar', '16000'] : []),
    '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', join(root, 'assets', name)]);
  await clip('a.mp4', 3, 'sine=frequency=220');
  await clip('b.mp4', 4, 'sine=frequency=330');
  await clip('quiet.mp4', 2, 'anullsrc=r=16000:cl=mono');
  await clip('mute.mp4', 2, null);
  await writeFile(join(root, 'assets', 'notes.txt'), 'not media');
  return root;
}

const spoken = {
  3: said(0.1, 'Hi, I am Sam and this is how we bake bread.'),
  4: said(0.2, 'Hi, I am Sam and this is how we bake bread.', 'Mix the flour.'),
};
const listener = (calls, hold) => async (pcm, tmp, signal) => {
  const seconds = Math.round(pcm.length / 16_000);
  calls.push(seconds);
  if (hold) await hold(signal);
  return (spoken[seconds] ?? []).map(({ word, start, end }) => ({ text: word, start, end }));
};

test('real clips: one result per input, statuses, cross-file takes, cache and no project changes', { skip: !hasFfmpeg }, async (t) => {
  const root = await project(t);
  const before = await readdir(join(root, 'assets'));
  const paths = ['assets/a.mp4', 'assets/b.mp4', 'assets/quiet.mp4', 'assets/mute.mp4', 'assets/notes.txt', '../outside.mp4', 'assets/gone.mp4'];
  const calls = [], steps = [];
  const result = await rushesSpeech(root, paths, { listen: listener(calls), progress: (p) => steps.push(p) });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result, 'JSON safe');
  assert.deepEqual(result.files.map((f) => [f.file, f.status]), [
    ['assets/a.mp4', 'ok'], ['assets/b.mp4', 'ok'], ['assets/quiet.mp4', 'silent'], ['assets/mute.mp4', 'no-audio'],
    ['assets/notes.txt', 'unavailable'], ['../outside.mp4', 'unavailable'], ['assets/gone.mp4', 'unavailable'],
  ]);
  assert.deepEqual(calls.sort(), [3, 4], 'silent and mute files are not heard');
  const [a, b] = result.files;
  assert.ok(Math.abs(a.duration - 3) < 0.1 && Math.abs(b.duration - 4) < 0.1);
  assert.deepEqual(a.words[0], { word: 'Hi,', start: 0.1, end: 0.4 });
  assert.equal(a.cached, false);
  assert.ok(result.files[5].error);
  assert.deepEqual(Object.keys(result.files[5]).sort(), Object.keys(a).concat('error').sort(), 'every file has the same shape');
  assert.equal(result.takes.length, 1);
  assert.deepEqual(result.takes[0].alternatives.map((x) => [x.file, x.start, x.words]),
    [['assets/a.mp4', 0.1, [0, 10]], ['assets/b.mp4', 0.2, [0, 10]]]);
  assert.equal(result.takes[0].confidence, 'likely');
  assert.deepEqual(result.summary, { files: 7, heard: 2, words: 25, duration: result.summary.duration, takes: 1, likely: 1, unsure: 0 });
  assert.ok(steps.some((s) => s.step === 'rushes' && s.status === 'assets/b.mp4'));
  assert.deepEqual(await readdir(join(root, 'assets')), before);
  assert.deepEqual((await readdir(root)).sort(), ['.promptcut', 'assets'], 'only the shared recording cache is written');

  const again = await rushesSpeech(root, paths.slice(0, 2), { listen: listener(calls) });
  assert.deepEqual(calls.sort(), [3, 4], 'the cache is heard from, not the model');
  assert.ok(again.files.every((f) => f.cached));
  assert.deepEqual(again.takes, result.takes);
});

test('real clips: a stop while hearing ends the run, leaves no transcript, and the next run hears again', { skip: !hasFfmpeg }, async (t) => {
  const root = await project(t);
  const controller = new AbortController();
  const calls = [];
  const hold = (signal) => new Promise((resolve, reject) => {
    controller.abort();
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  await assert.rejects(rushesSpeech(root, ['assets/a.mp4', 'assets/b.mp4'], { signal: controller.signal, listen: listener(calls, hold) }),
    (error) => error.name === 'AbortError');
  assert.deepEqual(calls, [3]);
  const media = await recording(root, 'assets/a.mp4');
  await assert.rejects(access(join(media.dir, 'speech.json')));
  assert.deepEqual(await readdir(media.dir), [], 'the lock is released');
  const result = await rushesSpeech(root, ['assets/a.mp4'], { listen: listener(calls) });
  assert.deepEqual(calls, [3, 3]);
  assert.equal(result.files[0].status, 'ok');
  await assert.rejects(rushesSpeech(root, ['assets/a.mp4'], { signal: AbortSignal.abort() }), (e) => e.name === 'AbortError');
});

test('a comma between a unique thought and a restart keeps the unique words out of the take', () => {
  const commaGap = (text) => {
    const words = said(0, text);
    const comma = words.findIndex(w => w.word.endsWith(','));
    for (const w of words.slice(comma + 1)) { w.start += .16; w.end += .16; }
    return words;
  };
  const [across] = rushTakes([
    file('one.mp4', commaGap('We threw the design away, then we rebuilt the entire app in one weekend.')),
    file('two.mp4', said(0, 'Then we rebuilt the entire app in one weekend.')),
  ]);
  assert.equal(across.alternatives[0].text, 'then we rebuilt the entire app in one weekend.');
  const [restarts] = rushTakes([file('three.mp4', commaGap(
    'This was the hardest part, and it was nothing like anything you have. And it was like nothing I had ever. It was nothing like anything I had experienced before.'))]);
  assert.equal(restarts.confidence, 'unsure');
  assert.equal(restarts.alternatives.length, 3);
  assert.ok(restarts.alternatives.every(a => !a.text.includes('hardest')));
});

test('a short line corrected by its neighbour, a number or a negation changed, is an unsure take with reasons', () => {
  const words = said(0, 'I thought this would take a week.', 'It took six months.', 'It took three months.', 'Here is what happened.');
  const takes = rushTakes([file('one.mp4', words)]);
  assert.equal(takes.length, 1, JSON.stringify(takes.map(texts)));
  const [take] = takes;
  assert.equal(take.confidence, 'unsure');
  assert.deepEqual(take.alternatives.map((a) => a.text), ['It took six months.', 'It took three months.']);
  assert.ok(take.reasons.includes('numbers or negation differ') && take.reasons.includes('short line'));
  assert.ok(take.alternatives.every((a) => a.confidence === 'unsure' || a.similarity === 1));
  const other = take.alternatives[1 - take.reference];
  assert.equal(other.differs.missing.length + other.differs.extra.length, 2);

  const negation = rushTakes([file('n.mp4', said(0, 'The app is ready.', 'The app is not ready.'))]);
  assert.equal(negation.length, 1);
  assert.equal(negation[0].confidence, 'unsure');
  assert.ok(negation[0].reasons.includes('numbers or negation differ'));
  const cant = rushTakes([file('c.mp4', said(0, 'We can ship it.', "We can't ship it."))]);
  assert.equal(cant[0]?.confidence, 'unsure');
  const cued = rushTakes([file('q.mp4', said(0, 'It costs 9 dollars.', 'Wait.', 'It costs 19 dollars.'))]);
  assert.equal(cued[0]?.confidence, 'unsure', 'a spoken cue between does not hide the correction');
});

test('short exact duplicates said back to back are unsure, never likely', () => {
  const [take, ...rest] = rushTakes([file('d.mp4', said(0, 'Let us begin.', 'Let us begin.', 'The first step is easy enough.'))]);
  assert.equal(rest.length, 0);
  assert.equal(take.confidence, 'unsure');
  assert.equal(take.alternatives.length, 2);
  assert.ok(take.reasons.includes('short line'));
});

test('short neighbours that are lists, contrasts, far apart, other scripts or too short are left alone', () => {
  const none = (name, words) => assert.deepEqual(rushTakes([file(`${name}.mp4`, words)]), [], name);
  none('list', said(0, 'We sold red shirts.', 'We sold blue shirts.', 'We sold green shirts.'));
  none('contrast', said(0, 'Cats like milk.', 'Dogs like milk.'));
  none('two words changed', said(0, 'It took six months.', 'It cost three dollars.'));
  none('a line between', said(0, 'It took six months.', 'Everyone was tired by then.', 'It took three months.'));
  none('far apart', [...said(0, 'It took six months.'), ...said(40, 'It took three months.')]);
  none('too short', said(0, 'Took six.', 'Took three.'));
  none('other script digits', said(0, 'It took 6 months.', 'It took ٣ months.'));
  none('mixed scripts', said(0, 'It took six months.', 'Это took three months.'));
  assert.deepEqual(rushTakes([file('a.mp4', said(0, 'It took six months.')), file('b.mp4', said(0, 'It took three months.'))]), [],
    'a short correction is only read inside one recording');

  // any script works word for word when both lines share it
  const ru = rushTakes([file('ru.mp4', said(0, 'Это заняло 6 месяцев.', 'Это заняло 3 месяца.'))]);
  assert.deepEqual(ru, [], 'two words changed in Russian too');
  const ru2 = rushTakes([file('ru2.mp4', said(0, 'Это заняло 6 месяцев.', 'Это заняло 3 месяцев.'))]);
  assert.equal(ru2[0]?.confidence, 'unsure');
  const line = (keys, index, start = index * 2, extra = {}) => ({ keys, file: 0, index, start, ...extra });
  assert.equal(shortCorrection(line(['这', '花', '了', '6'], 0), line(['这', '花', '了', '3'], 1))?.level, 'unsure');
  assert.equal(shortCorrection(line(['it', 'took', '6', 'months'], 0), line(['it', 'took', '3', 'months', 'and', 'then', 'some', 'more'], 1)), null);
});
