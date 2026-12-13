import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { library } from 'promptcut/plugin-server';
import { readVtt, cueNodes } from 'promptcut/kernel/webvtt';
import { ffmpeg } from '../launch/sheet.mjs';
import { assemble } from '../assemble.mjs';
import { firstCut } from '../first-cut.mjs';
import { suggestCuts, reviewedDialogue, resolveReview } from '../dialogue-review.mjs';
import { writeFileSync, appendFileSync } from 'node:fs';
import { rushesSpeech } from '../rushes-speech.mjs';

const hasFfmpeg = (() => {
  try { execFileSync('ffmpeg', ['-version']); return true; }
  catch { return false; }
})();

test('bad selections are refused before any work, saying what is wrong', async () => {
  const no = (input, re) => assert.rejects(assemble('/nowhere', input), (e) => e.status === 400 && re.test(e.message), JSON.stringify(input));
  await no({}, /one or more selections/);
  await no({ selections: [] }, /one or more selections/);
  await no({ selections: [{ file: 'a.mp4' }] }, /either words/);
  await no({ selections: [{ file: 'a.mp4', words: [0, 1], start: 0, end: 1 }] }, /either words/);
  await no({ selections: [{ file: 'a.mp4', words: [2, 1] }] }, /first <= last/);
  await no({ selections: [{ file: 'a.mp4', words: [0.5, 1] }] }, /whole numbers/);
  await no({ selections: [{ file: 'a.mp4', start: 2, end: 1 }] }, /end at least/);
  await no({ selections: [{ file: 'a.mp4', start: -1, end: 1 }] }, /0 <= start/);
  await no({ selections: [{ file: '../a.mp4', start: 0, end: 1 }] }, /relative to the project/);
  await no({ selections: [{ file: '/etc/a.mp4', start: 0, end: 1 }] }, /relative to the project/);
  await no({ selections: [{ file: 'notes.txt', start: 0, end: 1 }] }, /not a video or audio/);
  await no({ selections: [{ file: 'a.mp4', start: 0, end: 1, style: 'x' }] }, /unknown fields: style/);
  await no({ selections: [{ file: 'a.mp4', start: 0, end: 1 }], width: 640 }, /both width and height/);
  await no({ selections: [{ file: 'a.mp4', start: 0, end: 1 }], width: 640.5, height: 360 }, /whole number/);
  await no({ selections: [{ file: 'a.mp4', start: 0, end: 1 }], fps: 0 }, /frame rate/);
  await no({ selections: [{ file: 'a.mp4', start: 0, end: 1 }], captions: 'yes' }, /true or false/);
});

/* real tiny clips: gated tone stands in for speech, so the recording has real pauses; injected words stand in for the model */
const TONE = 'sin(2*PI*220*t)*between(mod(t\\,1)\\,0.1\\,0.7)';
async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'pc-assemble-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  const clip = (name, size, seconds, audio) => ffmpeg([
    ...(size ? ['-f', 'lavfi', '-i', `color=gray:size=${size}:rate=25:duration=${seconds}`] : []),
    ...(audio ? ['-f', 'lavfi', '-i', `${audio}`] : []),
    ...(size && audio ? ['-map', '0:v', '-map', '1:a'] : []),
    ...(audio ? ['-c:a', 'aac', '-ac', '1', '-ar', '16000'] : []),
    ...(size ? ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'] : []),
    '-t', String(seconds), join(root, 'assets', name)]);
  await clip('a.mp4', '64x36', 4, `aevalsrc=${TONE}:s=16000:d=4`); // landscape, speech with pauses
  await clip('p.mp4', '36x64', 3, 'sine=frequency=330:duration=3'); // portrait, steady tone
  await clip('mute.mp4', '64x36', 2, null); // no sound stream
  await clip('v.m4a', null, 2, 'sine=frequency=440:duration=2'); // sound only
  await writeFile(join(root, 'film.html'), '<!doctype html><html><head><meta name="viewport" content="width=10, height=10"></head><body><section></section></body></html>\n');
  return root;
}

const words = (...list) => list.map(([text, start, end]) => ({ text, start, end }));
const spoken = {
  4: words(['One.', 0.15, 0.65], ['two', 1.15, 1.4], ['three.', 1.45, 1.65], ['four', 2.15, 2.65], ['five.', 3.15, 3.65]),
  3: words(['Portrait', 0.2, 0.7], ['words', 0.8, 1.2], ['here.', 1.3, 1.8], ['After.', 2.2, 2.6]),
  2: words(['Voice', 0.2, 0.6], ['only.', 0.7, 1.2]),
};
const listener = (calls) => async (pcm) => {
  const seconds = Math.round(pcm.length / 16_000);
  calls.push(seconds);
  return spoken[seconds] ?? [];
};
const snapshot = async (root) => {
  const list = async (dir) => (await readdir(join(root, dir), { withFileTypes: true }))
    .filter((d) => d.name !== '.promptcut').map((d) => `${dir}/${d.name}${d.isDirectory() ? '/' : ''}`).sort();
  return { top: await list('.'), assets: await list('assets'), film: await readFile(join(root, 'film.html'), 'utf8') };
};

test('real clips: any order, repeats, exact originals, measured edges, fresh timeline, captions, no project writes', { skip: !hasFfmpeg }, async (t) => {
  const root = await project(t);
  const before = await snapshot(root);
  const calls = [], steps = [];
  const listen = listener(calls);
  const report = await rushesSpeech(root, ['assets/a.mp4', 'assets/p.mp4'], { listen });
  const source = new Map(report.files.map((f) => [f.file, f.words]));
  const a = source.get('assets/a.mp4');
  assert.equal(a[0].word, 'One.');
  assert.ok(Number.isFinite(a[0].cutAfter) && Number.isFinite(a[1].cutBefore), 'the tone gaps gave measured edit points');
  assert.ok(!Number.isFinite(a[1].cutAfter), 'no quiet between "two" and "three."');

  const selections = [
    { file: 'assets/a.mp4', words: [3, 4] }, // later lines first
    { file: 'assets/p.mp4', start: 0.5, end: 1.75 }, // through "Portrait" and "here."
    { file: 'assets/a.mp4', words: [0, 0] },
    { file: 'assets/mute.mp4', start: 0.2, end: 1.2 },
    { file: 'assets/a.mp4', words: [1, 1] }, // "two": its neighbour is 50 ms away
    { file: 'assets/v.m4a', start: 0, end: 1.5 },
    { file: 'assets/a.mp4', words: [0, 0] }, // the same excerpt again, not adjacent
  ];
  const out = await assemble(root, { selections, captions: true }, { listen, progress: (p) => steps.push(p) });
  assert.deepEqual(calls.sort(), [2, 3, 4], 'each file heard once; the cached transcripts reused');
  assert.ok(steps.some((s) => s.step === 'assemble' && s.status === 'done'));
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out, 'JSON safe');

  /* a fresh timeline from 0, one clip per selection, no gaps, repeats with their own ids */
  assert.equal(out.clips.length, selections.length);
  assert.equal(new Set(out.clips.map((c) => c.id)).size, selections.length);
  let at = 0;
  for (const [i, c] of out.clips.entries()) {
    assert.equal(c.selection, i);
    assert.equal(c.file, selections[i].file);
    assert.equal(c.start, at);
    assert.equal(Math.round((c.end - c.start) * 1000), Math.round((c.out - c.in) * 1000));
    at = c.end;
  }
  assert.equal(out.duration, at);
  const [late, portrait, one, mute, two, voice, again] = out.clips;
  assert.deepEqual([one.in, one.out], [again.in, again.out], 'a repeat plays the same source range');
  assert.notEqual(one.id, again.id);

  /* word excerpts: measured edges where the recording has them, handles otherwise, never a neighbour's word */
  assert.deepEqual(one.edges, { in: 'handle', out: 'measured' });
  assert.equal(one.out, a[0].cutAfter);
  assert.equal(late.in, a[3].cutBefore);
  assert.deepEqual(late.edges, { in: 'measured', out: 'handle' });
  assert.equal(late.out, 3.83, 'last word: its end plus a handle, inside the file');
  assert.deepEqual(two.edges, { in: 'measured', out: 'handle' });
  assert.ok(two.out <= (a[1].end + a[2].start) / 2 + 0.001 && two.out >= a[1].end);
  assert.ok(out.warnings.some((w) => w.code === 'tight-edge' && /selections\[4\]/.test(w.message)));
  for (const c of out.clips.filter((x) => x.words)) {
    const ws = source.get(c.file);
    const inside = ws.map((w, i) => [w, i]).filter(([w]) => (w.start + w.end) / 2 >= c.in && (w.start + w.end) / 2 < c.out).map(([, i]) => i);
    assert.deepEqual([inside[0], inside.at(-1)], c.words, `${c.id} holds exactly its words`);
    assert.ok(c.in <= ws[c.words[0]].start && c.out >= ws[c.words[1]].end, `${c.id} keeps every selected word whole`);
  }
  assert.equal(one.text, 'One.');
  assert.deepEqual([portrait.in, portrait.out, portrait.edges.in], [0.5, 1.75, 'given']);
  assert.ok(out.warnings.some((w) => w.code === 'cuts-word' && /"Portrait", "here\."/.test(w.message)), 'a time edge through a word is reported');

  /* the draft as film.html reads it: plain clips of the originals, unstyled, the sound-only one on its own track */
  const film = await library('film');
  const read = film.readFilmFile(out.html);
  assert.deepEqual(read.problems, []);
  assert.deepEqual(read.doc.stage, { w: 64, h: 36 }, 'the first picture decides the size');
  const [captionTrack, pictures, sounds, ...none] = read.doc.tracks;
  assert.equal(none.length, 0);
  assert.equal(captionTrack.captions.src, out.caption.path);
  assert.deepEqual(pictures.clips.map((c) => c.id), out.clips.filter((c) => c.picture).map((c) => c.id));
  assert.deepEqual(sounds.clips.map((c) => [c.id, c.src, c.at ?? 0, c.time]), [[voice.id, 'assets/v.m4a', voice.start, [voice.in, voice.out]]]);
  for (const clip of [...pictures.clips, ...sounds.clips]) {
    const made = out.clips.find((c) => c.id === clip.id);
    assert.deepEqual(Object.keys(clip).sort(), clip.at === undefined ? ['id', 'src', 'time'] : ['at', 'id', 'src', 'time'], 'nothing but the trim and place');
    assert.deepEqual([clip.src, clip.at ?? 0, clip.time], [made.file, made.start, [made.in, made.out]]);
  }
  assert.ok(!/style=|class=|volume=|speed=/.test(out.html), 'no styling written');
  assert.deepEqual(mute.audio, false);
  assert.ok(out.warnings.some((w) => w.code === 'no-sound' && w.clip === mute.id));
  assert.ok(out.warnings.some((w) => w.code === 'fitted' && w.clip === portrait.id), 'a portrait shot is fitted whole, not cropped');
  assert.equal(voice.track, 'sound');

  /* captions: the selected words where the draft plays them, each word timed, none from outside the excerpts */
  assert.match(out.caption.path, /^captions\/assemble-[0-9a-f]{10}\.vtt$/);
  const vtt = readVtt(out.caption.text);
  const said = vtt.cues.flatMap((c) => cueNodes(c.text).map((n) => n.text.trim()).filter(Boolean));
  assert.deepEqual(said, ['four', 'five.', 'words', 'here.', 'One.', 'two', 'Voice', 'only.', 'One.']);
  assert.equal(vtt.styles.length + vtt.regions.length, 0);
  for (const cue of vtt.cues) {
    const clip = out.clips.find((c) => cue.start >= c.start - 1e-9 && cue.end <= c.end + 1e-9);
    assert.ok(clip, `cue ${cue.id} stays inside one clip`);
    const times = cueNodes(cue.text).map((n) => n.t).filter((x) => x != null);
    for (const [i, x] of times.entries()) assert.ok(x > cue.start && x < cue.end && (!i || x > times[i - 1]), cue.text);
  }
  const lastOne = vtt.cues.at(-1);
  assert.ok(Math.abs(lastOne.start - (again.start + a[0].start - again.in)) < 0.002, 'a repeat is captioned at its own place');

  /* nothing in the project was written: film.html as it was, no captions file (the caller writes it) */
  assert.deepEqual(await snapshot(root), before);

  /* the same draft again: cache only, same text; a taken captions path gets a new one */
  await mkdir(join(root, 'captions'));
  await writeFile(join(root, out.caption.path), 'taken');
  const second = await assemble(root, { selections, captions: true }, { listen });
  assert.deepEqual(calls.sort(), [2, 3, 4], 'nothing heard again');
  assert.equal(second.html.replace(second.caption.path, out.caption.path), out.html);
  assert.equal(second.caption.path, out.caption.path.replace(/\.vtt$/, '-2.vtt'));
  assert.equal(await readFile(join(root, out.caption.path), 'utf8'), 'taken');
});

test('real clips: frame grid, size as asked, sound-only drafts, and clear refusals', { skip: !hasFfmpeg }, async (t) => {
  const root = await project(t);
  const calls = [];
  const listen = listener(calls);
  const framed = await assemble(root, { selections: [{ file: 'assets/a.mp4', words: [1, 2] }, { file: 'assets/p.mp4', start: 0.11, end: 1.13 }],
    fps: 25, width: 1080, height: 1920 }, { listen });
  for (const c of framed.clips) for (const x of [c.in, c.out, c.start, c.end]) assert.ok(Math.abs(x * 25 - Math.round(x * 25)) < 0.03, `${x} on a 25 fps frame`);
  assert.deepEqual((await library('film')).readFilmFile(framed.html).doc.stage, { w: 1080, h: 1920 });
  assert.ok(framed.warnings.some((w) => w.code === 'fitted' && w.clip === framed.clips[0].id), 'landscape in a portrait frame: fitted whole');
  assert.ok(!framed.caption && !/<track/.test(framed.html), 'no captions unless asked');

  const sound = await assemble(root, { selections: [{ file: 'assets/v.m4a', words: [0, 1] }] }, { listen });
  assert.ok(sound.warnings.some((w) => w.code === 'no-picture'));
  assert.equal(sound.clips[0].track, 'sound');

  const silent = await assemble(root, { selections: [{ file: 'assets/mute.mp4', start: 0, end: 2 }], captions: true }, { listen });
  assert.equal(silent.clips[0].out, 2, 'a whole silent file');
  assert.ok(silent.warnings.some((w) => w.code === 'no-captions'));

  const no = (selections, status, re) => assert.rejects(assemble(root, { selections }, { listen }),
    (e) => e.status === status && re.test(e.message), JSON.stringify(selections));
  await no([{ file: 'assets/gone.mp4', start: 0, end: 1 }], 404, /not in the project/);
  await no([{ file: 'assets/a.mp4', words: [3, 5] }], 400, /words 0 to 4/);
  await no([{ file: 'assets/a.mp4', start: 1, end: 4.5 }], 400, /past the end/);
  await no([{ file: 'assets/a.mp4', start: 4, end: 5 }], 400, /starts at 4/);
  await no([{ file: 'assets/mute.mp4', words: [0, 0] }], 400, /no transcribed words/);
  await no([{ file: '.promptcut/x.mp4', start: 0, end: 1 }], 400, /not a path inside the project/);
  const outside = await mkdtemp(join(tmpdir(), 'pc-assemble-out-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await symlink(outside, join(root, 'assets', 'away'));
  await no([{ file: 'assets/away/a.mp4', start: 0, end: 1 }], 400, /not a path inside|not in the project/);
  await assert.rejects(assemble(root, { selections: [{ file: 'assets/a.mp4', start: 0, end: 1 }] }, { signal: AbortSignal.abort() }),
    (e) => e.name === 'AbortError');
});

test('first cut and transcript proposals only act on the checked words and the current edit', { skip: !hasFfmpeg }, async t => {
  const root = await project(t);
  const file = 'assets/a.mp4';
  const film = join(root, 'film.html');
  await rm(film);
  const history = [];
  const opts = { listen: listener([]), onHistory: change => history.push(change) };
  const selections = [{ file, words: [0,4], expect: 'One. two three. four five.' }];
  const input = { selections, captions: true };
  await assert.rejects(firstCut(root, { ...input, apply: 'false' }), /true or false/);
  await assert.rejects(firstCut(root, { apply: true }), /selections/);
  await assert.rejects(firstCut(root, { ...input, selections:[{...selections[0],expect:'Unexpected'}], apply:true },opts), /quote/);
  const result = await firstCut(root, input, opts);
  assert.equal(result.applied, false);
  assert.equal('review' in result, false);
  const oldProposal = join(root, '.promptcut/cache/recordings/assembly-review/latest.json');
  await assert.rejects(readFile(oldProposal), {code:'ENOENT'});
  assert.match(await readFile(join(root,result.draft),'utf8'),/captions/);
  await assert.rejects(readFile(film), {code:'ENOENT'});
  assert.equal(history.length,0);
  const applied = await firstCut(root, { ...input, apply:true }, opts);
  assert.equal(applied.applied, true);
  assert.equal('review' in applied, false);
  await assert.rejects(readFile(oldProposal), {code:'ENOENT'});
  assert.equal(history.length,1);
  const before = await snapshot(root);
  assert.equal(history[0].after.text, before.film);
  assert.match(await readFile(join(root,applied.captions),'utf8'), /three/);
  await assert.rejects(firstCut(root, {...input, apply:true}, opts), /already has tracks/);
  const report = await reviewedDialogue(root, opts);
  const words = report.lines.flatMap(l => l.words);
  assert.equal(words.length,5);
  const cut = { from: words[1].id, through:words[2].id, text:'two three.', reason:'Restart' };
  const request = { revision:report.rev, cuts:[cut] };
  await assert.rejects(suggestCuts(root, {...request, revision:'stale'},opts), /changed/);
  for (const invalid of [[],[null],[cut,cut],[{...cut,text:'other words'}],[{...cut,reason:' '}],[{...cut,from:'gone'}]]) {
    assert.throws(() => resolveReview(report,invalid), {status:409});
  }
  assert.equal((await suggestCuts(root,request,opts)).applied,false);
  assert.deepEqual((await reviewedDialogue(root,opts)).suggestions,[{first:1,last:2,reason:'Restart'}]);
  assert.deepEqual(await snapshot(root),before);
  assert.equal(history.length,1);
  await writeFile(film,before.film.replace('#t=0,','#t=0.5,').replace('<body>', '<body>\n'));
  assert.equal((await reviewedDialogue(root,opts)).suggestions,undefined);
});

test('assembly never overwrites a concurrent timeline change or commits from changed sources', {skip: !hasFfmpeg}, async t => {
  const root = await project(t);
  const path = join(root,'film.html');
  const file = 'assets/a.mp4';
  const next = await readFile(path,'utf8');
  await rm(path);
  const input = {apply:true, captions:true, selections:[{file,words:[0,1]}]};
  let committed = false;
  const change = fn => ({ listen: listener([]), onCommit: () => { committed = true; },
    progress: event => { if (event.step === 'assemble' && event.status === 'done') fn(); } });
  await assert.rejects(firstCut(root,input,change(()=>writeFileSync(path,next))),/film changed/);
  assert.equal(await readFile(path,'utf8'),next);
  assert.deepEqual(await readdir(join(root,'captions')),[]);
  await rm(path);
  await assert.rejects(firstCut(root,input,change(()=>appendFileSync(join(root,file),' '))),/media changed/);
  await assert.rejects(readFile(path), {code:'ENOENT'});
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(firstCut(root,input,{signal:abort.signal}),{name:'AbortError'});
  assert.equal(committed,false);
});

test('a point word closing a phrase stays in the original caption when another shot separates the trims',
  { skip: !hasFfmpeg }, async t => {
    const root = await project(t);
    const file = 'assets/a.mp4';
    const listen = async () => words(['working', 1.2, 1.63], ['demo.', 2, 2], ['We', 2, 2], ['shipped.', 2.2, 2.7]);
    const { caption } = await assemble(root, { captions: true, selections: [
      { file, start: 0, end: 2 },
      { file: 'assets/mute.mp4', start: 0, end: 2 },
      { file, start: 2, end: 4 },
    ] }, { listen });
    const { cues } = readVtt(caption.text);
    assert.deepEqual(cues.map(c => c.text.replace(/<[^>]*>/g, '')), ['working demo.', 'We shipped.']);
    assert.equal(cues[0].end, 2);
    assert.equal(cues[1].start, 4);
    assert.match(cues[0].text, /<00:00:01\.999>demo\./);
  });


test('time-only excerpts refuse a transcript expectation before reading files', async () => {
  await assert.rejects(firstCut('/nowhere', { selections: [{ file: 'a.mp4', start: 0, end: 1, expect: 'hi' }] }),
    (e) => e.status === 400 && /words: \[first, last\]/.test(e.message));
});
