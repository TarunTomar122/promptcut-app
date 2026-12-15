import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { filmHtml, readFilmFile } from '../lib/film-doc.mjs';
import { soundChoices, previewEffect, placeEffect, sfx, inspect } from './sound-actions.mjs';

test('every included effect previews and can replace another at the same cue without stacking', {
  timeout: 120000, skip: spawnSync('ffmpeg', ['-version'], {stdio:'ignore'}).status !== 0,
}, async t => {
  const root = await mkdtemp(join(tmpdir(),'pc-drawer-'));
  t.after(() => rm(root, {recursive:true,force:true}));
  const file = join(root, 'film.html');
  await writeFile(file, filmHtml({ tracks: [{ clips: [{id:'screen', src:'still.png', at:0, time:[0,8]}] }] }));
  const catalog = (await soundChoices(root)).items.filter(i => i.id.startsWith('sfx/'));
  assert.ok(catalog.length >= 33);
  const ids = catalog.map(i=>i.id);
  for (const id of ['mouse-click','typing','bubble','airy-whoosh','paper-rip','camera-shutter-snap','mechanical-latch-light','impact-medium-soft','foley-paper-slide']) assert.ok(ids.includes('sfx/'+id));
  const placed = await sfx(root, {id:'sfx/airy-whoosh', at:3});
  const peak = (await inspect(root,{track:2})).peak;
  assert.ok(Math.abs(peak + 16) < 0.6, String(peak));
  let replace = placed.clips[0].id;
  const steps = [];
  for (const {id} of catalog) {
    const wav = await previewEffect(root, id);
    assert.equal(wav.toString('ascii',0,4),'RIFF');
    assert.ok(wav.length > 2000, id);
    const decoded = spawnSync('ffmpeg',['-v','error','-i','pipe:0','-ac','1','-f','s16le','pipe:1'],{input:wav,maxBuffer:4e6});
    assert.equal(decoded.status,0);
    const pcm = decoded.stdout;
    let max = 0;
    for (let i=0;i<pcm.length;i+=2) max = Math.max(max, Math.abs(pcm.readInt16LE(i)));
    assert.ok(max > 500 && max < 32000, id + ' peak ' + max);
    const saved = await placeEffect(root,{ id, at:3, peak:-14, replace },undefined,step=>steps.push(step));
    replace = saved.clips[0].id;
    const clips = readFilmFile(await readFile(file,'utf8')).value.tracks.flatMap(track=>track.clips);
    assert.equal(clips.length,2);
    assert.equal(clips[1].attrs['data-sfx-id'],id);
    assert.equal(clips[1].attrs['data-sfx-at'],'3');
    assert.equal(clips[1].attrs['data-sfx-peak'],'-14');
  }
  assert.equal(steps.length,catalog.length);
  const before = await readFile(file,'utf8');
  await assert.rejects(placeEffect(root,{id:ids[0],at:1,peak:-16,replace}),/moved or is locked/);
  assert.equal(await readFile(file,'utf8'),before);
  t.diagnostic(catalog.length+' effects, default whoosh at '+peak+' dBFS');
});
