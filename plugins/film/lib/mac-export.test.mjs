import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { banded, fitted, forwardCuts, frameFrom, lateStart, macPlan, viewOf } from './mac-export.mjs';

const view = { w: 1920, h: 1080 };
function example() {
  const clips = [{ id: 'one', src: 'a.mp4', time: [3, 4.01] },
    { id: 'two', src: 'a.mp4', time: [7, 8] }];
  const layers = clips.map(({id},i) => ({
    kind: 'video', id, track: 2, order: i, ...view, style: '--pc-flip-x:-1', flip: true,
    native: 10, filter: 'none', rect: [0,0,1920,1080], why: [], busy: [], fit: 'contain', position: '50% 50%', zoom: 1,
    at: i ? 1.01 : 0, end: i ? 2.01 : 1.01,
  }));
  const doc = { tracks: [{ clips: [], captions: 'sub.vtt' }, { clips: [] }, { clips }] };
  return { clips, layers, doc, plan: () => forwardCuts(layers, doc, view, 30, 60) };
}

test('forward cuts use the first frame after a splice, including its sub-frame source offset', () => {
  const { layers, plan } = example();
  layers[1].rect = [-200,-80,2304,1296];
  layers.unshift({ kind: 'page', track: 1 });
  const cut = plan();
  assert.deepEqual(cut.clips.map(c => [c.a,c.b,...c.layers.map(l => [l.s,l.rect,l.flip,l.filter])]), [[0,31,[0,[0,0,1920,1080],-1,'']],[31,60,[1,[-200,-80,2304,1296],-1,'']]]);
  assert.ok(Math.abs(cut.clips[1].layers[0].want - (7+31/30-1.01)) < 1e-8);
});

test('a clip this renderer does not draw is left to the browser, with the pages; the rest of the film is still read here', () => {
  for (const [patch, why] of [[{busy:[[0,.2]]},/^moving/],[{filter:'blur(2px)'},/^filter/],[{kind:'still'},/photo/],
    [{why:['opacity']},/opacity/],[{position:'left top'},/^position/],[{fit:'none'},/^box/],[{w:0},/^box/],[{rect:[0,0,0,1080]},/^box/],
    [{view:'circle(40%)',why:['object-view-box']},/object-view-box/],[{view:'inset(60%)',why:['object-view-box']},/object-view-box/],
    [{rect:[0,0,50,28.125]},/32th/]]) {
    const { layers, plan } = example();
    Object.assign(layers[1],patch);
    const cut = plan();
    assert.equal(cut.drawn.length,1,JSON.stringify(patch));
    assert.equal(cut.drawn[0][0],'two');
    assert.match(cut.drawn[0][1],why,JSON.stringify(patch));
    assert.deepEqual(cut.bands,{ top: [], under: [], clips: ['two'] });
    /* its frames are the ground here: the browser's picture of it is laid over them */
    assert.deepEqual(cut.clips.map(c => [c.a,c.b,c.layers.map(l => l.s)]),[[0,31,[0]],[31,60,[]]]);
    assert.deepEqual(cut.ids,['one']);
  }
  /* played backwards, or a file the caller could not read */
  const back = example();
  back.clips[1].reverse = true;
  assert.deepEqual(back.plan().drawn,[['two','reversed']]);
  const { layers: some, doc: its } = example();
  assert.deepEqual(forwardCuts(some,its,view,30,60,undefined,new Map([['one','footage (av1)']])).drawn,[['one','footage (av1)']]);
  /* a clip left to the browser with one read here over it goes under the footage, with the pages there */
  const stacked = example();
  Object.assign(stacked.layers[0],{ why: ['clip-path'], track: 3 });
  stacked.layers.push({ ...stacked.layers[1], id: 'two', track: 1, order: 7, at: 0.2, end: 0.8, rect: [0,0,400,225] });
  assert.deepEqual(stacked.plan().bands,{ top: [], under: ['one'], clips: ['one'] });
  /* played at another speed: each frame is that much further into the file */
  const fast = example();
  fast.clips[1].speed = 2;
  fast.clips[1].time = [5,7];
  const sped = fast.plan();
  assert.deepEqual(sped.drawn,[]);
  assert.equal(sped.clips[1].layers[0].speed,2);
  assert.ok(Math.abs(sped.clips[1].layers[0].want - (5+(31/30-1.01)*2)) < 1e-8);
  fast.clips[1].time = [8.5,10];
  assert.match(fast.plan().drawn[0][1],/past its end/,'not past the end of its file');
});

test('films that are not put together from these pictures stay with the standard renderer', () => {
  /* a clip on the captions track; a page between two clips that are on with it; a clip that blends */
  {
    const { layers, plan } = example();
    layers[1].track = 0;
    assert.equal(plan(),null,'a clip on the captions track');
    const stack = example();
    stack.layers.push({...stack.layers[0],id:'one',track:1,order:9,at:0,end:2,rect:[0,0,400,225]},{kind:'page',id:'page',track:1,order:3,at:0.5,end:1});
    assert.equal(stack.plan(),null,'a page between clips');
    const blend = example();
    blend.layers[1].why = ['blend'];
    assert.equal(blend.plan(),null,'a clip that blends with what is under it');
    const none = example();
    for (const l of none.layers) l.why = ['clip-path'];
    assert.equal(none.plan(),null,'no clip read here');
    /* a clip the browser would draw that has an effect of its own, by its style or by any rule, or a grade's LUT:
       the browser shows those from copies made by the standard renderer */
    const styled = example();
    styled.layers[1].style = '--pc-vignette:1';
    assert.equal(styled.plan(),null,'an effect in its style');
    const classed = example();
    classed.layers[1].why = ['effect'];
    assert.equal(classed.plan(),null,'an effect by a rule');
    const graded = example();
    graded.clips[1].style = '--pc-lut: url(looks/warm.cube)';
    assert.notEqual(graded.plan(),null,'a graded clip read here');
    graded.layers[1].why = ['clip-path'];
    assert.equal(graded.plan(),null,'a graded clip left to the browser');
  }
  /* a wall of small clips over one that fills the stage: sixteen at once are read here, seventeen are not */
  const { layers: four, doc: film } = example();
  const small = (i) => ({...four[0],id:'one',track:1,order:i,at:0,end:2,rect:[i*100,0,100,56.25]});
  const wall = n => forwardCuts([four[0],...Array.from({length:n},(_,i) => small(i))],film,view,30,60);
  assert.equal(wall(16),null);
  const most = wall(15);
  assert.equal(most.clips[0].layers.length,16);
  assert.deepEqual(most.clips[0].layers.map(l => l.rect[0]),[0,...Array.from({length:15},(_,i) => i*100)],'the lowest first');
  const { layers, doc } = example();
  const said = [];
  assert.equal(forwardCuts([...layers,{kind:'sound',id:'hum',track:1}],doc,view,30,60,why => { said.push(why); return null; }),null);
  assert.match(said[0],/sound hum/);
});

test('pages over the captions and pages under a clip are pictures of their own', () => {
  const { layers, plan } = example();
  /* captions on track 0 here, so the film gets a captions track lower down to have a page over it */
  const film = example();
  film.doc.tracks = [{ clips: [] }, { clips: [], captions: 'sub.vtt' }, { clips: film.clips }];
  const page = (id, track, at, end, order = 0) => ({ kind: 'page', id, track, order, at, end });
  const cut = forwardCuts([...film.layers, page('vignette',0,0,2), page('card',1.5,0,2), page('panel',3,0,2), page('late',3,2.5,3)],film.doc,view,30,60);
  assert.deepEqual(cut.bands,{ top: ['vignette'], under: ['panel'], clips: [] },'a page under no clip while it is on is laid over the footage');
  /* a page that ends as a clip over it starts, to the last digit of a second or not, is not under it */
  layers.push(page('before',2,0,1.0100000000000002,0.5));
  assert.deepEqual(plan().bands,{ top: [], under: [], clips: [] });
  /* on the same track as a clip and before it in the page, while both are on: under it */
  layers.push(page('behind',2,0.5,1.5,-1));
  assert.deepEqual(plan().bands,{ top: [], under: ['behind'], clips: [] });
  /* a page under a clip may not also be over a page that is laid over the footage */
  layers.push(page('low',3,1.2,1.4));
  layers.push({ ...layers[0], id: 'one', track: 1, order: 5, at: 1.1, end: 1.3, rect: [0,0,400,225] });
  assert.deepEqual(plan().bands.under.sort(),['behind','low']);
});

test('several streams of pages are told as one', () => {
  const rows = [];
  const [over, top, under] = banded(['over','top','under'],row => rows.push(row));
  over({ a: 0, b: 10, file: 'o1', x: 1, y: 2 });
  top({ a: 0, b: 30, file: 't1', x: 0, y: 0 });
  assert.deepEqual(rows,[],'not before every stream has reached a frame');
  under({ a: 0, b: 4, file: null, x: 0, y: 0 });
  assert.deepEqual(rows,[{ a: 0, b: 4, file: 'o1', x: 1, y: 2, top: { file: 't1', x: 0, y: 0 } }]);
  under({ a: 4, b: 30, file: 'u1', x: 5, y: 6 });
  over({ a: 10, b: 30, file: null, x: 0, y: 0 });
  assert.deepEqual(rows.slice(1),[
    { a: 4, b: 10, file: 'o1', x: 1, y: 2, top: { file: 't1', x: 0, y: 0 }, under: { file: 'u1', x: 5, y: 6 } },
    { a: 10, b: 30, file: null, x: 0, y: 0, top: { file: 't1', x: 0, y: 0 }, under: { file: 'u1', x: 5, y: 6 } }]);
  /* a film with no page laid over the footage still has rows that say so */
  const only = [];
  const [a, b] = banded(['top','under'],row => only.push(row));
  a({ a: 0, b: 5, file: 't', x: 0, y: 0 }); b({ a: 0, b: 5, file: null, x: 0, y: 0 });
  assert.deepEqual(only,[{ a: 0, b: 5, file: null, x: 0, y: 0, top: { file: 't', x: 0, y: 0 } }]);
});

test('a clip that moves or fades is drawn a frame at a time, as the page reads it there', () => {
  const { layers, plan } = example();
  /* the second clip (frames 31 to 60) comes in over 3 frames: smaller and clearer each frame, then as it stands */
  layers[1].busy = [[0,0.1]];
  assert.deepEqual(plan().drawn,[['two','moving 0,0.1']],'the browser\'s when the page did not read it there');
  layers[1].opacity = 1;
  layers[1].moves = [[31,96,54,1728,972,0,0.9,1],[32,48,27,1824,1026,0.5,0.95,1],[33,0,0,1920,1080,1,1,1]];
  const cut = plan();
  assert.deepEqual(cut.clips.map(c => [c.a,c.b,...c.layers.map(l => [l.s,l.rect,l.alpha])]),
    [[0,31,[0,[0,0,1920,1080],undefined]],[31,32],[32,33,[1,[48,27,1824,1026],0.5]],[33,60,[1,[0,0,1920,1080],undefined]]],
    'nothing is read while it is clear; the frame read as it stands joins the rest');
  assert.ok(Math.abs(cut.clips[2].layers[0].want - (7+32/30-1.01)) < 1e-8,'each frame goes on from where the clip is');
  /* a fade the timeline makes: the first and last third of a second here, over its own opacity */
  const faded = example();
  Object.assign(faded.layers[0],{ opacity: 0.8, why: ['opacity'], fade: [0.1,0], length: 1.01, busy: [[0,0.1]], moves: [0,1,2,3].map(f => [f,0,0,1920,1080,0.8,1,1]) });
  const rows = faded.plan().clips;
  assert.deepEqual(rows.map(c => [c.a,c.b,c.layers.map(l => Math.round((l.alpha ?? 1)*1000)/1000)]),[[0,1,[]],[1,2,[0.267]],[2,3,[0.533]],[3,31,[0.8]],[31,60,[1]]]);
  /* a clip that is clear all along is not in the film's pictures */
  const clear = example();
  Object.assign(clear.layers[1],{ opacity: 0, why: ['opacity'] });
  assert.deepEqual(clear.plan().clips.map(c => [c.a,c.b,c.layers.length]),[[0,31,1],[31,60,0]]);
});

test('other files, earlier moments, gaps, filters, boxes and crops are drawn', () => {
  const cut = (layer, clip = {}) => {
    const { layers, clips, plan } = example();
    Object.assign(layers[1],layer);
    Object.assign(clips[1],clip);
    return plan();
  };
  const second = (plan) => plan.clips.find(row => row.layers[0]?.s === 1).layers[0];
  assert.deepEqual(cut({},{src:'other.mp4'}).clips.map(c => c.layers[0].src),['a.mp4','other.mp4']);
  assert.ok(Math.abs(second(cut({},{time:[0,1]})).want - (31/30-1.01)) < 1e-8,'a cut back to an earlier moment');
  /* nothing on from 1.01 to 1.4, and after 1.9: the ground, a row with no clip */
  assert.deepEqual(cut({at:1.4,end:1.9}).clips.map(c => [c.a,c.b,...c.layers.map(l => l.src)]),[[0,31,'a.mp4'],[31,42],[42,57,'a.mp4'],[57,60]]);
  assert.equal(second(cut({filter:'sepia(0.05) contrast(1.04)'})).filter,'sepia(0.05) contrast(1.04)');
  assert.deepEqual(second(cut({rect:[0,1,1920,1080]})).rect,[0,1,1920,1080]);
  /* a 13% inset shown in the whole box: the picture grows by 1/0.74 around the box's middle */
  const crop = second(cut({view:'inset(13%)',why:['object-view-box']}));
  assert.deepEqual(crop.rect,[-338,-190,2595,1459],"mirrored in its box: 338 past the left edge");
  assert.deepEqual(crop.box,[0,0,1920,1080]);
});

test('clips on at once are stacked, the lowest first; one that fills the stage hides those under it', () => {
  const { layers, doc } = example();
  const [one, two] = layers;
  /* a small picture on the track above, from 0.5 s to 1.5 s: over the first clip, then over the second */
  const inset = { ...one, id: 'one', track: 1, at: 0.5, end: 1.5, rect: [1280,60,560,315] };
  const plan = forwardCuts([one,two,inset],doc,view,30,60);
  assert.deepEqual(plan.clips.map(c => [c.a,c.b,c.layers.map(l => l.s)]),[[0,15,[0]],[15,31,[0,2]],[31,45,[1,2]],[45,60,[1]]]);
  /* each goes on from where it was: the small one is a second in at frame 45, half a second in at 31 */
  assert.ok(Math.abs(plan.clips[2].layers[1].want - (3+16/30)) < 1e-8);
  assert.ok(Math.abs(plan.clips[1].layers[0].want - (3+15/30)) < 1e-8);
  assert.equal(plan.clips[1].layers[0].track,undefined);
  /* the same clip filling the stage: what is under it is not read while it is on */
  const whole = forwardCuts([one,two,{ ...inset, rect: [0,0,1920,1080] }],doc,view,30,60);
  assert.deepEqual(whole.clips.map(c => [c.a,c.b,c.layers.map(l => l.s)]),[[0,15,[0]],[15,45,[2]],[45,60,[1]]]);
  /* two clips over one another on one track: the later in the page is on top */
  const same = forwardCuts([one,{ ...two, at: 0.5, order: 1 }],doc,view,30,60);
  assert.deepEqual(same.clips.map(c => [c.a,c.b,c.layers.map(l => l.s)]),[[0,15,[0]],[15,60,[1]]]);
});

test('a clip is on from the frame the page shows it, with no rounding of its own', () => {
  assert.deepEqual([0,1.01,1,2/3,0.1+0.2,0.3].map(t => frameFrom(t,30)),[0,31,30,20,10,9]);
  /* 0.1 + 0.2 is a hair past 0.3: frame 9 (t = 0.3) is still before it, so a gap after a clip ending there starts at 10 */
  const { layers, plan } = example();
  Object.assign(layers[0],{at:0.1,end:0.1+0.2});
  Object.assign(layers[1],{at:1.01,end:2});
  assert.deepEqual(plan().clips.map(c => [c.a,c.b]),[[0,3],[3,10],[10,31],[31,60]]);
});

test('a picture is fitted to its box as CSS fits it', () => {
  const shot = { rect:[100,200,800,900], w:2160, h:3840, fit:'contain', zoom:1, flip:false };
  const half = [{kind:'pct',v:.5},{kind:'pct',v:.5}];
  /* at whole pixels, as the browser draws a video: its corner and its size each to the nearest */
  assert.deepEqual(fitted(shot,half),{rect:[247,200,506,900],box:[100,200,800,900],flip:1});
  assert.deepEqual(fitted({...shot,zoom:1.5},half).rect,[100+(800-506.25)/2,200,506.25,900],'not a box that is scaled');
  assert.deepEqual(fitted({...shot,fit:'cover'},half).rect,[100,-61,800,1422]);
  assert.deepEqual(fitted({...shot,fit:'fill'},half).rect,[100,200,800,900]);
  /* object-position: a share of the room left, or pixels (scaled with the clip) */
  assert.deepEqual(fitted(shot,[{kind:'pct',v:0},{kind:'pct',v:.5}]).rect[0],100);
  assert.deepEqual(fitted({...shot,zoom:2},[{kind:'px',v:10},{kind:'pct',v:.5}]).rect[0],120);
  /* mirrored inside its box: what sat at the left now sits as far from the right */
  assert.deepEqual(fitted({...shot,flip:true},[{kind:'pct',v:0},{kind:'pct',v:.5}]),{rect:[394,200,506,900],box:[100,200,800,900],flip:-1});
  /* a view of the picture's middle half is what is fitted: the whole picture is twice the size around it */
  const view = viewOf('inset(25%)',2160,3840);
  assert.deepEqual(view,[540,960,1080,1920]);
  assert.deepEqual(fitted(shot,half,view).rect,[-6,-250,1013,1800]);
  assert.deepEqual(viewOf('inset(10% 20% 30% 5%)',1000,500),[50,50,750,300]);
  assert.deepEqual(viewOf('inset(10px 20%)',1000,500),[200,10,600,480]);
  for (const bad of ['inset(50%)','inset(-1%)','xywh(0 0 10px 10px)','inset(1em)','']) assert.equal(viewOf(bad,1000,500),null,bad);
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
    writeFileSync(manifest,JSON.stringify({w:320,h:180,frames:30,num:30,den:1,gop:60,quality:.72,ground:[0,0,0],
      clips:[{a:0,b:30,layers:[{file:source,size:[320,180],full:false,depth:8,matrix:'bt709',rect:[0,0,320,180],box:[0,0,320,180],flip:1,want:0}]}],captions:[]}));
    const plates = Array.from({length:30},(_,a)=>JSON.stringify({a,b:a+1,file:a%2?cover:null,x:0,y:0})+'\n');
    run(helper,[manifest,out],plates.join(''));
    const rgb = run('ffmpeg',['-v','error','-i',out,'-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-']);
    assert.equal(rgb.length,90);
    for(let i=0;i<30;i++)assert.ok(rgb[3*i+(i%2?2:0)]>180);
    assert.throws(()=>run(helper,[manifest,join(root,'bad.mp4')],plates[0]), /Incomplete page stream/);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('a picture that starts a little after its file is read here; a file whose clock starts elsewhere is not', () => {
  for (const [stream, late] of [
    [{ start_time: '0.000000', file_start: '0.000000' }, false],
    [{ start_time: '0.088700', file_start: '0.000000' }, false],
    [{ start_time: '0.000000' }, false],
    [{ start_time: '0.088700', file_start: '0.088700' }, true],
    [{ start_time: '0.088700' }, true],
    [{ start_time: '1.000000', file_start: '0.000000' }, true],
    [{ start_time: '-0.020000', file_start: '-0.020000' }, true],
    [{ file_start: '0.000000' }, true],
  ]) assert.equal(lateStart(stream), late, JSON.stringify(stream));
});

test('native encoder shows the first frame of a picture that starts after its file does, and sixteen clips at once',
  {skip: process.platform!=='darwin' || process.arch!=='arm64' || !existsSync(helper)}, async () => {
  const root = mkdtempSync(join(tmpdir(),'metal-test-'));
  try {
    const run = (cmd,args,input) => execFileSync(cmd,args,{ input, timeout:30000, stdio:'pipe' });
    const {writeFileSync} = await import('node:fs');
    const clip = (name,color,late) => { const file = join(root,name);
      run('ffmpeg',['-v','error',...(late ? ['-itsoffset','0.1'] : []),'-f','lavfi','-i',`color=${color}:s=320x180:d=1:r=30`,'-f','lavfi','-i','sine=d=1',
        '-map','0:v','-map','1:a','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',file]); return file; };
    const layer = (file,rect) => ({file,size:[320,180],full:false,depth:8,matrix:'bt709',rect,box:rect,flip:1,want:0});
    const film = (name,layers,frames) => { const manifest = join(root,name+'.json'), out = join(root,name+'-out.mp4');
      writeFileSync(manifest,JSON.stringify({w:320,h:180,frames,num:30,den:1,gop:60,quality:.72,ground:[0,0,0],clips:[{a:0,b:frames,layers}],captions:[]}));
      run(helper,[manifest,out],Array.from({length:frames},(_,a)=>JSON.stringify({a,b:a+1,file:null,x:0,y:0})+'\n').join(''));
      return out; };
    /* sound from 0, the picture a tenth of a second later (three red frames, then blue): the Mac hands out a black
       frame for the wait. The first frame is shown until the second one's time, each later one at its own */
    const late = join(root,'late.mp4');
    run('ffmpeg',['-v','error','-itsoffset','0.1','-f','lavfi','-i','color=red:s=320x180:d=0.1:r=30,format=yuv420p[a];color=blue:s=320x180:d=0.9:r=30,format=yuv420p[b];[a][b]concat',
      '-f','lavfi','-i','sine=d=1','-map','0:v','-map','1:a','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',late]);
    const first = run('ffmpeg',['-v','error','-i',film('late',[layer(late,[0,0,320,180])],9),'-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-']);
    assert.equal(first.length,27);
    for(let i=0;i<9;i++)assert.ok(first[3*i+(i<6?0:2)]>180 && first[3*i+(i<6?2:0)]<60,`frame ${i} is ${i<6?'red':'blue'}`);
    /* the same file on twice at once, half a second apart: each side reads its own moment */
    const twice = run('ffmpeg',['-v','error','-i',film('twice',[layer(late,[0,0,160,180]),{...layer(late,[160,0,160,180]),want:.5}],2),
      '-frames:v','1','-vf','format=rgb24,scale=2:1:flags=area','-pix_fmt','rgb24','-f','rawvideo','-']);
    assert.ok(twice[0]>180 && twice[2]<60 && twice[5]>180 && twice[3]<60,'red on the left, blue on the right');
    /* a wall: four rows of four, red and blue by turns */
    const red = clip('red.mp4','red'), blue = clip('blue.mp4','blue');
    const wall = Array.from({length:16},(_,i)=>layer((i+(i>>2))%2?blue:red,[80*(i%4),45*(i>>2),80,45]));
    const cells = run('ffmpeg',['-v','error','-i',film('wall',wall,2),'-frames:v','1','-vf','format=rgb24,scale=4:4:flags=area','-pix_fmt','rgb24','-f','rawvideo','-']);
    assert.equal(cells.length,48);
    for(let i=0;i<16;i++){ const mine = (i+(i>>2))%2?2:0;
      assert.ok(cells[3*i+mine]>180 && cells[3*i+2-mine]<60,`tile ${i}`); }
  } finally {rmSync(root,{recursive:true,force:true});}
});

/* macExport with its captions, pages, grades and encoder stood in for (module hooks, for an import of its own):
   sections that start before every caption is drawn. */
const sim = {};
globalThis.__macExportSim = sim;
const stub = names => 'data:text/javascript,' + encodeURIComponent(names.map(n =>
  `export const ${n}=(...a)=>globalThis.__macExportSim.${n}(...a);`).join(''));
let simulated;
async function simExport() {
  if (simulated) return simulated;
  const { registerHooks } = await import('node:module');
  const swap = { './mac-captions.mjs': stub(['macCaptions']), './mac-pages.mjs': stub(['macPages']),
    './mac-grade.mjs': stub(['macGrades']), 'node:child_process': stub(['spawn']) };
  registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('mac-export.mjs?sim') && swap[specifier]) return { url: swap[specifier], shortCircuit: true };
    return next(specifier, context);
  } });
  return simulated = import('./mac-export.mjs?sim');
}

async function simSetup(t) {
  const { EventEmitter } = await import('node:events');
  const { PassThrough, Writable } = await import('node:stream');
  const { writeFileSync, readFileSync, mkdirSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(),'metal-sim-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const file = join(root,'input.mp4');
  writeFileSync(file,'source');
  const png = (name, body) => { const p = join(root,name); writeFileSync(p,body); return p; };
  const plate = png('plate.png','plate'), words = ['one','two','three'];
  const state = { spawned: [], children: [], hold: false, onSpawn: () => {} };
  sim.macGrades = async () => [null];
  sim.macPages = async ({emit}) => {
    for (let a=0;a<90;a+=15) { await new Promise(r => setTimeout(r,1)); emit({a,b:a+15,file:a%30?plate:null,x:0,y:0}); }
    return { external:false };
  };
  sim.spawn = (cmd,[manifest,out]) => {
    const child = new EventEmitter();
    Object.assign(child,{exitCode:null,signalCode:null,stdout:new PassThrough(),stderr:new PassThrough()});
    const finish = (code,sig) => { if(child.exitCode!==null||child.signalCode) return; child.exitCode=code; child.signalCode=sig;
      child.stdout.end(); child.stderr.end(); setImmediate(()=>child.emit('close',code,sig)); };
    child.kill = () => { state.killed = (state.killed ?? 0) + 1; finish(null,'SIGKILL'); };
    let input = '';
    child.stdin = new Writable({ write(c,_,cb){input+=c;cb();}, final(cb){cb();
      writeFileSync(out,readFileSync(manifest,'utf8')+input);
      if(!state.hold) finish(0,null); } });
    state.spawned.push(JSON.parse(readFileSync(manifest,'utf8')));
    state.children.push(child);
    state.onSpawn(child);
    return child;
  };
  /* sessions draw the same words to the same pictures, under folders of their own */
  const words2 = (dir) => Object.fromEntries(words.map(w => { mkdirSync(dir,{recursive:true}); const p = join(dir,w+'.png'); writeFileSync(p,w); return [w,p]; }));
  const run = async (mod, captions, opts = {}, root2 = root) => {
    sim.macCaptions = captions;
    const work = mkdtempSync(join(root,'work-'));
    const parts = [0,30,60].map(a => ({a,b:a+30,out:join(work,'part-'+a+'.mp4')}));
    const plan = {w:320,h:180,files:[file],frames:90,num:30,den:1,gop:60,quality:.7,ground:[0,0,0],
      clips:[{a:0,b:90,layers:[{s:0,want:0,file,full:false,depth:8,matrix:'bt709',rect:[0,0,320,180],box:[0,0,320,180],flip:1}]}],chains:[[]]};
    const probe = {root:root2,film:{meta:{duration:3}},browser:{},site:{},entry:'film.html'};
    return mod.macExport(probe,plan,work,parts,opts,new Map());
  };
  return { root, state, run, words2 };
}

const simSkip = { skip: !existsSync(helper) && 'no native helper to key parts by' };
/* the full list: "one" 0-20, "two" 20-50 (drawn as two stretches, 20-35 and 35-50, joined), "three" 70-90 */
const fullRows = p => [{a:0,b:20,file:p.one,x:4,y:5},{a:20,b:50,file:p.two,x:4,y:5},{a:70,b:90,file:p.three,x:4,y:5}];
const deadline = (promise, ms = 5000) => Promise.race([promise, new Promise((_,no) => setTimeout(() => no(new Error('hung')),ms).unref())]);

test('sections encoded from captions drawn so far have the keys, pictures and cache hits of the whole list', simSkip, async t => {
  const mod = await simExport();
  const { root, state, run, words2 } = await simSetup(t);
  /* session one: told after each stretch; "two" is cut at 35 until the next stretch is drawn */
  const p1 = words2(join(root,'s1'));
  let early = 0;
  state.onSpawn = () => { if (!done) early++; };
  let done = false;
  const first = await deadline(run(mod, async ({progress}) => {
    const steps = [[20,[fullRows(p1)[0]]],[35,[fullRows(p1)[0],{...fullRows(p1)[1],b:35}]],[50,fullRows(p1).slice(0,2)],[70,fullRows(p1).slice(0,2)]];
    for (const [upto,rows] of steps) { await new Promise(r => setTimeout(r,5)); progress(upto,() => rows.map(r => ({...r}))); }
    await new Promise(r => setTimeout(r,20));
    done = true;
    return fullRows(p1);
  }));
  assert.ok(early >= 1,'a section started before every caption was drawn');
  state.onSpawn = () => {};
  assert.ok(first && first.length === 3);
  assert.equal(state.spawned.length,3);
  const encodedFirst = state.spawned.map(m => m.captions.map(({a,b,file}) => [a,b,file]));
  assert.deepEqual(encodedFirst,[[[0,20,p1.one],[20,30,p1.two]],[[0,20,p1.two]],[[10,30,p1.three]]],'each section is the whole list cut to it');
  /* session two: every caption at once, the pictures in another folder; the same keys, every section reused */
  state.spawned.length = 0;
  const p2 = words2(join(root,'s2'));
  const second = await deadline(run(mod, async () => fullRows(p2)));
  assert.deepEqual(second,first,'the same keys');
  assert.equal(state.spawned.length,0,'nothing encoded again');
  /* session three: told in other steps, with the boundary on a section's end and one stretch at a time */
  state.spawned.length = 0;
  const p3 = words2(join(root,'s3'));
  const third = await deadline(run(mod, async ({progress}) => {
    progress(30,() => [fullRows(p3)[0],{...fullRows(p3)[1],b:30}]);
    await new Promise(r => setTimeout(r,10));
    progress(90,() => fullRows(p3));
    return fullRows(p3);
  }));
  assert.deepEqual(third,first);
  assert.equal(state.spawned.length,0);
  /* and a fresh cache with the same captions gets the same keys too */
  const fresh = mkdtempSync(join(root,'fresh-'));
  const fourth = await deadline(run(mod, async () => fullRows(p3), {}, fresh));
  assert.deepEqual(fourth,first);
  assert.equal(state.spawned.length,3);
});

test('captions found unsupported, or the export stopped, after a section has started fail the export and stop its encoder', simSkip, async t => {
  const mod = await simExport();
  const { root, state, run, words2 } = await simSetup(t);
  const p = words2(join(root,'w'));
  state.hold = true;
  /* unsupported after the first section is encoding */
  let started; const spawnedOnce = new Promise(r => { started = r; });
  state.onSpawn = started;
  await assert.rejects(deadline(run(mod, async ({progress}) => {
    progress(30,() => [fullRows(p)[0],{...fullRows(p)[1],b:30}]);
    await spawnedOnce;
    return null;
  })), /Unsupported captions/);
  assert.equal(state.spawned.length,1,'the next section never started');
  assert.equal(state.killed,1,'the started encoder was stopped');
  /* a captions error the same */
  state.killed = 0; state.spawned.length = 0;
  let again; const second = new Promise(r => { again = r; });
  state.onSpawn = again;
  await assert.rejects(deadline(run(mod, async ({progress}) => {
    progress(40,() => [fullRows(p)[0],{...fullRows(p)[1],b:40}]);
    await second;
    throw new Error('page crashed');
  })), /page crashed/);
  assert.equal(state.killed,1);
  /* stopped while the first section encodes and the captions are still drawing */
  state.killed = 0; state.spawned.length = 0;
  const stop = new AbortController();
  state.onSpawn = () => setTimeout(() => stop.abort(new Error('stopped by user')),5);
  let captionsSaw;
  await assert.rejects(deadline(run(mod, ({progress,signal}) => new Promise((_,no) => {
    progress(30,() => [fullRows(p)[0]]);
    signal.addEventListener('abort',() => { captionsSaw = true; no(signal.reason); },{once:true});
  }), {signal:stop.signal})), /stopped by user/);
  assert.ok(captionsSaw,'the captions were told to stop');
  assert.equal(state.spawned.length,1);
  assert.equal(state.killed,1);
});

test('a first export starts each section before its pages are drawn and streams it exactly the rows it would have been sent', simSkip, async t => {
  const mod = await simExport();
  const { readFileSync } = await import('node:fs');
  const { root, state, run, words2 } = await simSetup(t);
  const p = words2(join(root,'q'));
  const emitted = [], spawns = [];
  sim.macPages = async ({emit}) => {
    for (let a=0;a<90;a+=10) {
      await new Promise(r => setTimeout(r,3));
      const row = {a,b:a+10,file:a%20?p.one:null,x:a,y:1};
      emitted.push(row); emit(row);
    }
    return { external:false };
  };
  const spawn = sim.spawn;
  sim.spawn = (cmd,args) => {
    spawns.push({ manifest: readFileSync(args[0],'utf8'), out: args[1], drawn: emitted.length });
    return spawn(cmd,args);
  };
  t.after(() => { sim.spawn = spawn; });
  const first = await deadline(run(mod, async () => fullRows(p)));
  assert.ok(first && first.length === 3);
  assert.equal(spawns.length,3);
  assert.ok(spawns[0].drawn < 3,'the first section started before its pages were drawn');
  for (const [i,a] of [0,30,60].entries()) {
    const sent = readFileSync(spawns[i].out,'utf8').slice(spawns[i].manifest.length);
    assert.equal(sent, mod.partRows(emitted,a,a+30).map(r => JSON.stringify(r)+'\n').join(''), 'section '+i);
  }
});

/* a first export whose pages are told one stretch of ten frames at a time; `gate(a)` may hold a stretch back */
const slowPages = (p, emitted, gate = async () => {}) => async ({emit,signal}) => {
  for (let a=0;a<90;a+=10) {
    await new Promise(r => setTimeout(r,3));
    await gate(a,signal);
    const row = {a,b:a+10,file:a%20?p.one:null,x:a,y:1};
    emit(row); emitted.push(row);
  }
  return { external:false };
};

test('a streamed section fails or stops cleanly: pages that crash, an encoder that dies, a stop, each end every encoder and the page drawing', simSkip, async t => {
  const mod = await simExport();
  const { root, state, run, words2 } = await simSetup(t);
  const p = words2(join(root,'q'));
  /* the pages crash at frame 40, with one section encoding and the next fed its first rows */
  state.spawned.length = 0; state.children.length = 0; state.killed = 0;
  sim.macPages = slowPages(p, [], async a => { if (a===40) throw new Error('page crashed'); });
  await assert.rejects(deadline(run(mod, async () => fullRows(p), {}, mkdtempSync(join(root,'b-')))), /page crashed/);
  assert.ok(state.spawned.length>=1);
  assert.ok(state.children.every(c => c.exitCode!==null || c.signalCode),'no encoder left running');
  assert.ok(state.killed>=1,'the encoder waiting for rows was stopped');
  /* an encoder dies while its rows are still arriving (its own overlay wait ran out): the pages are told to stop */
  state.spawned.length = 0; state.children.length = 0; state.killed = 0;
  let pagesStopped = false, written = 0;
  sim.macPages = slowPages(p, [], async (a,signal) => { if (a===20) await new Promise((_,no) =>
    signal.addEventListener('abort',() => { pagesStopped = true; no(signal.reason); },{once:true})); });
  state.onSpawn = child => { if (state.children.length===1) setTimeout(() => { child.stderr.write('Overlay generation stalled'); setImmediate(() => child.kill()); },15); };
  await assert.rejects(deadline(run(mod, async () => fullRows(p), {}, mkdtempSync(join(root,'c-')))), /Overlay generation stalled/);
  assert.ok(pagesStopped,'the pages were told to stop');
  assert.ok(state.children.every(c => c.exitCode!==null || c.signalCode));
  /* stopped by the user mid-stream: nothing is written to an encoder afterwards */
  state.spawned.length = 0; state.children.length = 0; state.killed = 0;
  const stop = new AbortController();
  const emitted = [];
  sim.macPages = slowPages(p, emitted, async a => { if (a===20) stop.abort(new Error('stopped by user')); });
  state.onSpawn = child => { const w = child.stdin.write.bind(child.stdin); child.stdin.write = (...x) => { if (stop.signal.aborted) written++; return w(...x); }; };
  await assert.rejects(deadline(run(mod, async () => fullRows(p), {signal:stop.signal}, mkdtempSync(join(root,'d-')))), /stopped by user/);
  assert.equal(written,0);
  assert.ok(state.killed>=1);
  assert.ok(state.children.every(c => c.exitCode!==null || c.signalCode));
  assert.equal(emitted.length,2,'no page was told after the stop');
});

test('a streamed section whose encoder reads slowly still gets every row once, in order', simSkip, async t => {
  const mod = await simExport();
  const { Writable } = await import('node:stream');
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { root, state, run, words2 } = await simSetup(t);
  const p = words2(join(root,'q'));
  const emitted = [], got = [], refused = [];
  sim.macPages = slowPages(p, emitted);
  const spawn = sim.spawn;
  /* an encoder whose pipe is full after one byte and takes each chunk 8 ms later */
  sim.spawn = (cmd,args) => {
    const child = spawn(cmd,args), index = got.length, done = child.stdin;
    got.push(''); refused.push(0);
    const slow = new Writable({ highWaterMark:1, write(c,_,cb){ setTimeout(() => { got[index]+=c; cb(); },8); },
      final(cb){ cb(); done.end(got[index]); } });
    const write = slow.write.bind(slow);
    slow.write = (...x) => { const ok = write(...x); if (!ok) refused[index]++; return ok; };
    child.stdin = slow;
    return child;
  };
  t.after(() => { sim.spawn = spawn; });
  const first = await deadline(run(mod, async () => fullRows(p)));
  assert.equal(first.length,3);
  assert.ok(refused.some(n => n>0),'the pipe did push back');
  for (const [i,a] of [0,30,60].entries())
    assert.equal(got[i], mod.partRows(emitted,a,a+30).map(r => JSON.stringify(r)+'\n').join(''), 'section '+i);
});

test('a first export stopped partway leaves sections the next export reuses, with the keys of an export that was never stopped', simSkip, async t => {
  const mod = await simExport();
  const { readdirSync } = await import('node:fs');
  const { root, state, run, words2 } = await simSetup(t);
  const p = words2(join(root,'q'));
  sim.macPages = slowPages(p, []);
  const whole = await deadline(run(mod, async () => fullRows(p), {}, mkdtempSync(join(root,'whole-'))));
  /* stopped once the first section is saved */
  const part = mkdtempSync(join(root,'part-'));
  const saved = () => { try { return readdirSync(join(part,'.promptcut','cache','video-parts')).filter(n => n.endsWith('.mp4')).length; } catch { return 0; } };
  const stop = new AbortController();
  sim.macPages = slowPages(p, [], async a => { if (a>=40) { while (!saved()) await new Promise(r => setTimeout(r,2)); stop.abort(new Error('stopped by user')); } });
  await assert.rejects(deadline(run(mod, async () => fullRows(p), {signal:stop.signal}, part)), /stopped by user/);
  const kept = saved();
  assert.ok(kept>=1 && kept<3,'some sections saved: '+kept);
  /* again: the cache is not empty, so sections wait for their pages and look themselves up */
  state.spawned.length = 0;
  const emitted = [], drawnAtSpawn = [];
  sim.macPages = slowPages(p, emitted);
  state.onSpawn = () => drawnAtSpawn.push(emitted.length);
  const again = await deadline(run(mod, async () => fullRows(p), {}, part));
  assert.deepEqual(again,whole,'the same keys');
  assert.equal(state.spawned.length,3-kept,'saved sections were not encoded again');
  const firstFrames = state.spawned.map(m => m.clips[0].layers[0].want*30);
  drawnAtSpawn.forEach((n,i) => assert.ok(n*10 >= firstFrames[i]+30,'a section that could be in the cache started only with all its pages'));
});

test('a streamed section starts once the pages reach it, not a section or more ahead of them', simSkip, async t => {
  const mod = await simExport();
  const { root, state, run, words2 } = await simSetup(t);
  const p = words2(join(root,'q'));
  const emitted = [], drawnAtSpawn = [];
  sim.macPages = slowPages(p, emitted);
  state.onSpawn = () => drawnAtSpawn.push(emitted.length*10);
  const first = await deadline(run(mod, async () => fullRows(p)));
  assert.equal(first.length,3);
  const starts = state.spawned.map(m => Math.round(m.clips[0].layers[0].want*30));
  assert.deepEqual(starts,[0,30,60]);
  starts.forEach((a,i) => assert.ok(drawnAtSpawn[i] >= a,'section at '+a+' started with pages drawn to '+drawnAtSpawn[i]));
  assert.ok(drawnAtSpawn[0] < 30,'and before all of its own pages');
});

test('a picture told once stays on disk until every section it shows in is written, and is gone after', simSkip, async t => {
  const mod = await simExport();
  const { root, state, run } = await simSetup(t);
  const { writeFileSync, readFileSync } = await import('node:fs');
  const shot = name => { const p = join(root,name+'.png'); writeFileSync(p,name); return p; };
  /* one picture a stretch of frames, each told once; the third lies over the first two sections (0-30, 30-60), and
     one picture of a page that stands still is told twice (kept: nothing says it is not told again) */
  const still = shot('still');
  const rows = [[0,12],[12,25],[25,35],[35,50],[50,60],[60,75],[75,90]].map(([a,b],i) => ({a,b,file:shot('once-'+i),x:0,y:0,once:true}));
  rows[3] = {a:35,b:50,file:still,x:0,y:0}; rows[5] = {a:60,b:75,file:still,x:0,y:0};
  sim.macPages = async ({emit}) => { for (const row of rows) { await new Promise(r => setTimeout(r,1)); await emit({...row}); } return { external:false }; };
  /* each encoder ends by itself here: the second section's long after the first's, looking for its pictures then */
  state.hold = true;
  const missing = [], seen = [];
  const close = (child,code = 0) => { child.exitCode = code; child.stdout.end(); child.stderr.end(); setImmediate(() => child.emit('close',code,null)); };
  /* the simulated encoder writes what it was sent to its output as its stdin ends: read there which pictures it had */
  const spawn = sim.spawn;
  sim.spawn = (cmd,args) => {
    const child = spawn(cmd,args), index = state.children.length-1;
    child.stdin.on('finish',() => setTimeout(() => {
      const files = [...readFileSync(args[1],'utf8').matchAll(/"file":"([^"]+\.png)"/g)].map(m => m[1]);
      seen.push(...files);
      for (const file of files) if (!existsSync(file)) missing.push([index,file]);
      close(child);
    }, index===1 ? 60 : 5));
    return child;
  };
  state.onSpawn = () => {};
  const keys = await deadline(run(mod, async () => []));
  assert.equal(keys.length,3);
  assert.ok(seen.includes(rows[2].file),'the picture over two sections was sent');
  assert.equal(seen.filter(file => file===rows[2].file).length,2,'to both of them');
  assert.deepEqual(missing,[],'every picture was there when its section ended');
  for (const row of rows) assert.equal(existsSync(row.file),row.file===still,row.file===still ? 'a picture that may be told again is kept' : 'a picture told once is removed');
});
