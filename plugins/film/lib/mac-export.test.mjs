import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { forwardCuts, macPlan } from './mac-export.mjs';

const view = { w: 1920, h: 1080 };
function example() {
  const clips = [{ id: 'one', src: 'a.mp4', time: [3, 4.01] },
    { id: 'two', src: 'a.mp4', time: [7, 8] }];
  const layers = clips.map(({id},i) => ({
    kind: 'video', id, track: 2, ...view, style: '--pc-flip-x:-1', flip: true,
    native: 10, filter: 'none', rect: [0,0,1920,1080], why: [], busy: [], fit: 'contain',
    at: i ? 1.01 : 0, end: i ? 2.01 : 1.01,
  }));
  const doc = { tracks: [{ clips: [], captions: 'sub.vtt' }, { clips: [] }, { clips }] };
  return { clips, layers, plan: () => forwardCuts(layers, doc, view, 30, 60) };
}

test('forward cuts use the first frame after a splice, including its sub-frame source offset', () => {
  const { layers, plan } = example();
  layers[1].rect = [-200,-80,2304,1296];
  layers.unshift({ kind: 'page', track: 1 });
  const cut = plan();
  assert.deepEqual(cut.clips.map(c => [c.a,c.b,c.scale,c.flip]), [[0,31,1,-1],[31,60,1.2,-1]]);
  assert.ok(Math.abs(cut.clips[1].want - (7+31/30-1.01)) < 1e-8);
});

test('unsupported layers, overlaps, effects and non-linear sources stay with the standard renderer', () => {
  for (const patch of [{busy:[[0,.2]]},{style:'--pc-vignette:1'},{filter:'blur(2px)'},{kind:'still'},
    {rect:[0,1,1920,1080]},{at:.5},{at:1.4},{end:1.99,at:1.5},{track:1},{why:['opacity']}]) {
    const { layers, plan } = example();
    Object.assign(layers[1],patch);
    assert.equal(plan(),null,JSON.stringify(patch));
  }
  for (const patch of [{src:'other.mp4'},{time:[0,1]},{reverse:true},{speed:2}]) {
    const { clips, plan } = example();
    Object.assign(clips[1],patch);
    assert.equal(plan(),null);
  }
  for (const track of [0,2,3]) {
    const { layers, plan } = example();
    layers.push({kind:'page',track});
    assert.equal(plan(),null);
  }
});

test('opt out before opening media for other quality settings and partial exports', async () => {
  const rate = { num:30, den:1, fps:30 };
  for (const patch of [{fine:true},{metal:false},{ranges:[[0,2]]},{scale:.5},{camera:{}},{alpha:true},
    {format:{video:['libx264']}},{blur:true},{hardware:false}]) {
    assert.equal(await macPlan({ isFilm:true, entry:'film.html' }, { metal:true, delivery:true,
      scale:1, format:{video:['h264_videotoolbox','-q:v','72']}, ...patch }, rate), null);
  }
});

const helper = fileURLToPath(new URL('../.dev/mac-export',import.meta.resolve('promptcut/kernel/brand-compat')));
test('native encoder receives ordered plates, renders a gapless video and refuses missing frames',
  {skip: process.platform!=='darwin' || process.arch!=='arm64' || !existsSync(helper)}, async () => {
  const root = mkdtempSync(join(tmpdir(),'metal-test-'));
  try {
    const source = join(root,'input.mp4'), out = join(root,'output.mp4');
    const run = (cmd,args,input) => execFileSync(cmd,args,{ input, timeout:30000, stdio:'pipe' });
    run('ffmpeg',['-v','error','-f','lavfi','-i','color=red:s=320x180:d=1:r=30','-c:v','libx264','-pix_fmt','yuv420p',source]);
    const cover = join(root,'cover.png');
    run('ffmpeg',['-v','error','-f','lavfi','-i','color=blue:s=320x180','-frames:v','1',cover]);
    const manifest = join(root,'test.json');
    const {writeFileSync} = await import('node:fs');
    writeFileSync(manifest,JSON.stringify({w:320,h:180,file:source,frames:30,num:30,den:1,gop:60,quality:.72,
      full:false,clips:[{a:0,b:30,scale:1,x:0,y:0,flip:1,want:0}],captions:[]}));
    const plates = Array.from({length:30},(_,a)=>JSON.stringify({a,b:a+1,file:a%2?cover:null,x:0,y:0})+'\n');
    run(helper,[manifest,out],plates.join(''));
    const rgb = run('ffmpeg',['-v','error','-i',out,'-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-']);
    assert.equal(rgb.length,90);
    for(let i=0;i<30;i++)assert.ok(rgb[3*i+(i%2?2:0)]>180);
    assert.throws(()=>run(helper,[manifest,join(root,'bad.mp4')],plates[0]), /Incomplete page stream/);
  } finally {rmSync(root,{recursive:true,force:true});}
});
