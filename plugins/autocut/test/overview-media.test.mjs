import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { rushes } from '../rushes.mjs';

test('one overview covers screenshots, voiceovers and videos without sending a photo to speech recognition', async t => {
  try { execFileSync('ffmpeg', ['-version']); } catch { t.skip('ffmpeg unavailable'); return; }
  const root = await mkdtemp(join(tmpdir(), 'media-overview-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'assets'));
  const files = ['assets/screen.png','assets/voice.wav','assets/silent.mp4'];
  for (const [i, filter] of ['color=red:s=160x90','sine=frequency=550:d=1','color=blue:s=160x90:d=1'].entries()) {
    execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i',filter,...(i === 0 ? ['-frames:v','1'] : []),join(root,files[i])]);
  }
  let heard = 0;
  const options = {listen: async () => { heard++; return [{start:.2,end:.6,text:'Hello.'}]; }};
  const first = await rushes(root, {files, speech:true}, options);
  assert.deepEqual(first.files.map(f=>f.file), files);
  assert.equal(first.files[0].still,true);
  assert.deepEqual(first.files.map(f=>f.speech), [undefined,'ok','no-audio']);
  assert.deepEqual(first.sheets[0].numbers, [1,2,3]);
  assert.equal(first.speech.heard,1);
  assert.match(await readFile(join(root, first.speech.transcript),'utf8'), /voice\.wav[^]*Hello/);
  const second = await rushes(root, {files, speech:true}, options);
  assert.equal(second.sheets[0].cached,true);
  const photos = await rushes(root, {files:files.slice(0,1),speech:true},options);
  assert.equal(photos.speech,undefined);
  assert.equal(heard,1);
});

test('detailed overview finds a brief shot, reuses its sheet and drops invalid or stale scans', async t => {
  try { execFileSync('ffmpeg', ['-version']); } catch { t.skip('ffmpeg unavailable'); return; }
  const root = await mkdtemp(join(tmpdir(), 'shot-overview-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'assets'));
  const files = ['assets/screen.mp4'];
  const source = join(root,files[0]);
  execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','color=blue:s=320x180:r=24:d=10',
    '-vf', "drawbox=color=red:t=fill:enable='between(t,2.5,3.25)'",source]);
  const regular = await rushes(root,{files});
  const brief = s => s.at >= 2.5 && s.at < 3.25;
  assert.ok(!regular.files[0].samples.some(brief));
  const detailed = async () => rushes(root,{files,detailed:true});
  const scan = await detailed();
  assert.ok(scan.files[0].samples.some(brief));
  assert.equal(scan.files[0].analysis.cached,false);
  const next = await detailed();
  assert.equal(next.files[0].analysis.cached,true);
  assert.equal(next.sheets[0].cached,true);
  assert.deepEqual(scan.files[0].samples,next.files[0].samples);
  const {recording} = await import('../recordings.mjs');
  const {dir} = await recording(root,files[0]);
  await writeFile(join(dir,'moments-v1.json'), JSON.stringify({duration:10,samples:[{start:0,at:-1,end:1}]}));
  assert.equal((await detailed()).files[0].analysis.cached,false);
  await appendFile(source,' ');
  assert.equal((await detailed()).files[0].analysis.cached,false);
  assert.equal((await rushes(root,{files})).files[0].analysis,undefined);
});
