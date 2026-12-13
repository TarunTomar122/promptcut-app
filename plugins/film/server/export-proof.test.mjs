import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, rename, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { exportProofs } from './export-proof.mjs';

test('only the completed short preview in this project can stream, including byte ranges',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'proof-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'proof.mp4');
  await writeFile(path,'123456');
  const proofs=exportProofs();
  const ask={kind:'video',codec:'h264',range:[7,12]};
  const job={project:'a',id:'id',outputs:[path],status:'done',label:'Preview',ask};
  let data='',code;
  const res=new Writable({write(chunk,_,cb){data+=chunk;cb();}});
  res.writeHead=n=>{code=n;};
  const send=(project='a')=>proofs.send('id',project,{headers:{range:'bytes=1-3'}},res);
  for(const alt of [{status:'running'},{ask:{...ask,range:[0,20]}},{label:'Full film'}]){
    proofs.record({...job,...alt});
    assert.equal(await send(),false);
  }
  proofs.record(job);
  assert.equal(await send('b'),false);
  assert.equal(await send(),true);
  assert.equal(code,206);
  assert.equal(data,'234');
  await writeFile(path,'abcdef');
  assert.equal(await send(),false);
  await rename(path,path+'.old');
  await symlink(path+'.old',path);
  assert.equal(await send(),false);
});
