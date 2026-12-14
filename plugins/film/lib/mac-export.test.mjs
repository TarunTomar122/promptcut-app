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
    const plan = {w:320,h:180,file,frames:90,num:30,den:1,gop:60,quality:.7,full:false,
      clips:[{a:0,b:90,want:0,x:0,y:0,scale:1,flip:1}],chains:[[]]};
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
  const firstFrames = state.spawned.map(m => m.clips[0].want*30);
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
  const starts = state.spawned.map(m => Math.round(m.clips[0].want*30));
  assert.deepEqual(starts,[0,30,60]);
  starts.forEach((a,i) => assert.ok(drawnAtSpawn[i] >= a,'section at '+a+' started with pages drawn to '+drawnAtSpawn[i]));
  assert.ok(drawnAtSpawn[0] < 30,'and before all of its own pages');
});
