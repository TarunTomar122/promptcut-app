import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {macParts,partRows} from './mac-export.mjs';
import {keyMaker,partCache} from './mac-parts.mjs';

function setup(t) {
  const root=mkdtempSync(join(tmpdir(),'video-sections-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=(name,data=name)=>{
    const path=join(root,name);
    writeFileSync(path,data);
    return path;
  };
  return {root,file};
}

test('the final short tail stays in the previous part, and slices meet at whole seconds',()=>{
  const config={num:30,den:1,w:1920,h:1080,frames:10_200};
  const parts=macParts(config);
  assert.equal(parts.length,12);
  assert.equal(parts.at(-1).b,config.frames);
  assert.deepEqual(macParts({...config,frames:1810}),[{a:0,b:900},{a:900,b:1810}]);
  for(const change of [{frames:30},{frames:239},{num:30000,den:1001},{w:3840,h:2160}])
    assert.equal(macParts({...config,...change}).length,1);
  /* a short film is cut in two on a whole second */
  assert.deepEqual(macParts({...config,frames:1364}),[{a:0,b:690},{a:690,b:1364}]);
  assert.deepEqual(macParts({...config,frames:240}),[{a:0,b:120},{a:120,b:240}]);
  const shots=[{a:0,b:999,want:1},{a:999,b:10200,want:40}];
  const flat=parts.flatMap(({a,b})=>partRows(shots,a,b,1/30).flatMap(c=>
    Array.from({length:c.b-c.a},(_,i)=>c.want+i/30)));
  assert.equal(flat.length,config.frames);
  flat.forEach((s,i)=>assert.ok(Math.abs(s-(i<999?1+i/30:40+(i-999)/30))<1e-8));
  const title=[{a:898,b:904,file:'t'}];
  assert.deepEqual(partRows(title,0,900),[{a:898,b:900,file:'t'}]);
  assert.deepEqual(partRows(title,900,1800),[{a:0,b:4,file:'t'}]);
});

test('keys depend on the inputs, including rendered words and effects, independent of temporary filenames',t=>{
  const {file}=setup(t);
  const helper=file('helper');
  const shot={want:10,file:'a.mp4',grade:{file:file('lut')}};
  const clip={a:0,b:90,layers:[shot]};
  const title={a:1,b:4,x:3,y:4,file:file('words')};
  const manifest={quality:.72,clips:[clip],captions:[title]};
  const plates=[{a:0,b:90,file:file('effect')}];
  const key=keyMaker(helper,'source');
  const base=key(manifest,plates);
  assert.equal(key({...manifest,captions:[{...title,file:file('other','words')}]},plates),base);
  for(const change of [{quality:.8},{captions:[]},{captions:[{...title,x:4}]},
    {clips:[{...clip,layers:[{...shot,want:9}]}]},{clips:[{...clip,layers:[{...shot,grade:{file:file('different')}}]}]},
    {clips:[{...clip,layers:[shot,shot]}]},{clips:[{...clip,layers:[]}]}])
    assert.notEqual(key({...manifest,...change},plates),base);
  assert.notEqual(key(manifest,[]),base);
  assert.notEqual(keyMaker(helper,'new source')(manifest,plates),base);
  file('words','correction');
  assert.notEqual(keyMaker(helper,'source')(manifest,plates),base);
});

test('damaged output and symlinks are never reused',async t=>{
  const {root,file}=setup(t);
  const dir=join(root,'.promptcut','cache','video-parts');
  const cache=()=>partCache(root,new AbortController().signal);
  const key='f'.repeat(64), out=join(root,'out'), input=file('input');
  await (await cache()).save(key,input);
  assert.ok(await (await cache()).restore(key,out));
  assert.equal(readFileSync(out,'utf8'),'input');
  rmSync(out);
  const saved=join(dir,readdirSync(dir)[0]);
  writeFileSync(saved,'other');
  assert.equal(await (await cache()).restore(key,out),false);
  assert.throws(()=>readFileSync(out));
  symlinkSync(input,saved);
  assert.equal(await (await cache()).restore(key,out),false);
  assert.equal(readFileSync(input,'utf8'),'input');
});
