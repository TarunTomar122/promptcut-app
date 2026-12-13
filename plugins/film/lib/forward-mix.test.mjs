import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mix } from 'promptcut/kernel/media-tools';
import { contiguous, forwardMix } from './forward-mix.mjs';

const cuts = file => [0,1,2,3,4].map((i) => ({
  file, from:i*1.1, to:i*1.1+0.9, at:i*0.9, volume:0.5+i/4,
  fade:{in:0.015,out:0.025,skip:0,length:0.9},
}));

test('the linear mix is reserved for contiguous, unprocessed audio in source order', () => {
  assert.ok(contiguous(cuts('a'),4.5));
  for (const patch of [{file:'b'},{reverse:true},{speed:2},{chain:[{}]},{gains:[[]]},
    {from:0},{to:4},{at:2.1},{stream:2},{at:1.80001},{fade:{skip:.2}}]) {
    const clips = cuts('a');
    Object.assign(clips[2],patch);
    assert.equal(contiguous(clips,4.5),false);
  }
});

test('one decode preserves delayed audio, fade ramps, gain and exact mix length',async () => {
  const dir=mkdtempSync(join(tmpdir(),'pc-forward-'));
  try {
    const src=join(dir,'sound.m4a'), ref=join(dir,'ref.wav'), out=join(dir,'test.wav');
    execFileSync('ffmpeg',['-v','error','-itsoffset','0.1','-f','lavfi','-i',
      'sine=frequency=512:sample_rate=48000:duration=5.5','-ac','2','-c:a','aac',src]);
    const clips=cuts(src);
    await mix(clips,4.5,ref,['-c:a','pcm_f32le']);
    assert.equal(await forwardMix(clips,4.5,out),true);
    const samples=file=>{
      const b=readFileSync(file);
      return new Float32Array(b.buffer,b.byteOffset+b.indexOf('data')+8,48000*9);
    };
    const a=samples(ref),b=samples(out);
    assert.equal(readFileSync(out).length,48000*9*4+44);
    let max=0;
    for(let i=0;i<a.length;i++) max=Math.max(max,Math.abs(a[i]-b[i]));
    assert.ok(max<1e-6,'max error '+max);
    assert.equal(await forwardMix(cuts(ref),4.5,out),false);
    await assert.rejects(forwardMix(clips,4.5,out,AbortSignal.abort()),{name:'AbortError'});
    assert.equal(existsSync(out+'.pcm'),false);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
