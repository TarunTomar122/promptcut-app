import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { library, PROMPTCUT_BIN } from 'promptcut/plugin-server';
import { prepareScene } from '../broll-scene.mjs';
import { changeBroll } from '../broll.mjs';

const file = 'assets/take.mp4';
const range = { from: 1, to: 3 };
const film = await library('film');
const ff = (...args) => execFileSync('ffmpeg', ['-v','error',...args]);
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),'pc-scene-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'assets'));
  ff('-f','lavfi','-i','color=c=lime:size=320x180:duration=4:rate=15','-f','lavfi','-i','sine=duration=4',
    '-vf','drawbox=x=120:y=60:w=80:h=50:color=red:t=fill','-c:v','libx264','-c:a','aac',join(root,file));
  await writeFile(join(root,'film.html'), '<!doctype html><meta name="viewport" content="width=360,height=640"><section><video id="base" src="assets/take.mp4#t=0,4"></video></section>');
  await writeFile(join(root,'assets/take.vtt'),'WEBVTT\n\n00:00:01.200 --> 00:00:02.500\nTop <00:00:01.750>opens.\n');
  return root;
}

test('CLI prepares real keyed source pixels and scene-local timing without touching the timeline', async t => {
  const root = await fixture(t);
  const before = await readFile(join(root,'film.html'),'utf8');
  const frames = [{file,at:2.1,crop:[25,0,50,100],key:'00ff00'}];
  const data = JSON.parse(execFileSync(process.execPath,[PROMPTCUT_BIN,'broll-scene','1','3','--json',JSON.stringify({frames})],{cwd:root,encoding:'utf8'}));
  assert.deepEqual(data.words.map(w=>w.start),[.2,.75]);
  assert.deepEqual([data.w,data.h],[360,640]);
  const png = join(root,data.frames[0]);
  const pixels = ff('-i',png,'-pix_fmt','rgba','-f','rawvideo','-');
  assert.equal(pixels.length,160*180*4);
  assert.equal(pixels[3],0);
  assert.equal(pixels[(90*160+80)*4+3],255);
  const provenance = JSON.parse(await readFile(join(root,data.page,'..','sources.json')));
  assert.equal(provenance.frames[0].at,2.1);
  assert.equal(provenance.frames[0].file,file);
  const input = {...range,shots:[{page:data.page,start:1,end:3}]};
  await assert.rejects(changeBroll(root,input,'add'),/contact sheet/);
  assert.equal(await readFile(join(root,'film.html'),'utf8'),before);
  const path = join(root,data.page);
  const html = await readFile(path,'utf8');
  await writeFile(path,html.replace(/function draw\(t,u\) \{[^]*?\n\}/,`function draw(t,u) {
    ctx.fillStyle = '#0d0d0d'; ctx.fillRect(0,0,W,H);
    layer(170,310,1,u,()=>planet(0,0,0,160));
    panel(180,320,W,H,()=>photo(0,180,320+u*55,140,170));
    portal(180,320,190+80*u,350,'#352409');
    spotlight(180,340,180);
  }`));
  const added = await changeBroll(root,input,'add');
  assert.ok(added.contactSheet,added.reviewError);
  assert.deepEqual(added.added.map(x=>[x.from,x.to]),[[1,3]]);
  await changeBroll(root,range,'remove');
  assert.deepEqual((await film.readProjectFilm(root)).value,film.readFilmFile(before).value);
});

test('preparation refuses bad inputs, cancellation and path escapes before publishing a page', async t => {
  const root = await fixture(t);
  for (const frame of [{file,at:5},{file:'assets/../take.mp4'},{file,crop:[70,0,50,50]},{file,key:'blue,scale=2'}]) {
    await assert.rejects(prepareScene(root,{...range,frames:[frame]}),{status:400});
  }
  await assert.rejects(prepareScene(root,range,{signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.ok(!(await readdir(root)).includes('broll'));
  await symlink(tmpdir(),join(root,'broll'));
  await assert.rejects(prepareScene(root,range),/inside the project/);
});

test('an untranscribed scene works without media frames, and repeated requests leave earlier art intact', async t => {
  const root = await fixture(t);
  await rm(join(root,'assets/take.vtt'));
  const a = await prepareScene(root,range);
  assert.deepEqual(a.words,[]);
  assert.deepEqual(a.frames,[]);
  await writeFile(join(root,a.page),'my shot');
  const b = await prepareScene(root,range);
  assert.notEqual(a.page,b.page);
  assert.equal(await readFile(join(root,a.page),'utf8'),'my shot');
});
