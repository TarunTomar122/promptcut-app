import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { destockd } from '../destockd.mjs';
import { ffmpeg } from '../launch/sheet.mjs';
import { readAssetSource } from 'promptcut/kernel/server/asset-sources';

const shot = {film:'River #2',shot:'shot_062',clip:'https://example.org/evil.mp4',keyframe:'//example.org/key.jpg'};
async function project(t) {
  const root = await mkdtemp(join(tmpdir(),'pc-stock-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'film.html'),'untouched');
  return root;
}
test('search gives a sheet and stable IDs, then only the selected shot is imported with credits',async t=>{
  const root=await project(t);
  const frame=['-f','lavfi','-i','color=red:size=128x72:duration=1'];
  const jpg=await ffmpeg([...frame,'-frames:v','1','-f','mjpeg','pipe:1']);
  const mp4=await ffmpeg([...frame,'-c:v','libx264','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
  const got=[];
  const fetch=async(url,opts)=>{
    assert.equal(opts.redirect,'error');
    got.push(url);
    if(url.endsWith('/api/search?q=rushing%20river')) return Response.json({results:[null,shot,shot,{...shot,film:'../escape'}]});
    if(url==='https://www.destockd.com/keyframes/River%20%232/shot_062.jpg')return new Response(jpg);
    if(url==='https://www.destockd.com/api/shot/River%20%232/shot_062')return Response.json({...shot,archive_url:'https://archive.org/details/abc-12'});
    assert.equal(url,'https://clips.destockd.com/clips/River%20%232/shot_062.mp4');
    return new Response(mp4);
  };
  const found=await destockd(root,{query:'rushing river'},{fetch});
  assert.deepEqual(found.results,[{number:1,id:'River #2/shot_062',preview:true}]);
  assert.ok((await readFile(join(root,found.contactSheet))).length);
  assert.equal(got.length,2);
  assert.ok(!(await readdir(root)).includes('assets'));
  const result=await destockd(root,{query:found.results[0].id,save:true},{fetch});
  assert.equal(result.duration,1);
  assert.deepEqual(await readFile(join(root,result.file)),mp4);
  const credit=await readAssetSource(join(root,result.file+'.source.json'));
  assert.equal(credit.provider,'Destockd');
  assert.equal(credit.license,'unknown');
  assert.equal(credit.page_url,'https://archive.org/details/abc-12');
  assert.equal(await readFile(join(root,'film.html'),'utf8'),'untouched');
});
test('invalid IDs, URLs, invalid counts and cancellation never reach the service',async t=>{
  const root=await project(t);
  let calls=0;
  const fetch=async()=>{calls++;throw Error('unexpected')};
  for(const q of [{query:'../shot_001',save:true},{query:'a/b/shot_008',save:true},{query:'https://example.org'},{query:'test',count:21}])
    await assert.rejects(destockd(root,q,{fetch}));
  await assert.rejects(destockd(root,{query:'clouds'},{fetch,signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.equal(calls,0);
});
test('failed thumbnails remain unverified, mismatched or invalid downloads leave no clips',async t=>{
  const root=await project(t);
  const found=await destockd(root,{query:'ocean'},{fetch:async url=>url.includes('/api/search')? Response.json({results:[shot]}):new Response('',{status:404})});
  assert.equal(found.results[0].preview,false);
  assert.equal(found.contactSheet,undefined);
  const input={query:found.results[0].id,save:true};
  await assert.rejects(destockd(root,input,{fetch:async()=>Response.json({...shot,film:'other'})}),/identity/);
  await assert.rejects(destockd(root,input,{fetch:async url=>url.includes('/api/shot')?Response.json(shot):new Response('html')}),/MP4/);
  assert.deepEqual(await readdir(join(root,'assets')),[]);
});
