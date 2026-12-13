import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitMoment, shotWindow, type Scan } from './shot-selection.ts';

const sample = { start:2000, end:4000, at:3600, thumbnail:'' };
const scan:Scan = { file:'demo.mp4', w:1920,h:1080, identity:'demo',duration:5000,samples:[sample],cached:false };
const video = (file:string) => file.endsWith('.mp4');
const clip = {file:'a.mp4',start:0,end:1000,text:'a'};
const voice = {...clip,file:'a.wav'};
const over = {file:scan.file,start:0,end:600,offset:200};

test('covering a jump respects the occupied space on both sides', () => {
  const room = shotWindow([{...clip,cutaway:over},clip,{...clip,cutaway:{...over,offset:-300}}],1,video);
  assert.deepEqual(room,{length:700,lead:200,voice:false});
  const shot = fitMoment(scan,sample,room,true)!;
  assert.equal(shot.offset,-200);
  assert.equal(shot.end-shot.start,900);
  assert.ok(shot.start >= sample.start && shot.end <= sample.end);
  assert.equal(fitMoment(scan,{...sample,end:2270},room,true),null);
});

test('a voice picture fits the whole line, even when it extends beyond a sample', () => {
  const room = shotWindow([clip,{...voice,end:4200}],1,video);
  assert.deepEqual(room,{length:4200,lead:0,voice:true});
  const shot = fitMoment(scan,sample,room,false)!;
  assert.equal(shot.end,scan.duration);
  assert.equal(shot.end-shot.start,4200);
  assert.equal(shot.voice,true);
  assert.equal(fitMoment(scan,sample,{...room,length:5200},false),null);
  assert.equal(shotWindow([voice,clip],1,video).lead,0);
});

test('a short cutaway can use the last moment without extending past the file', () => {
  const room = shotWindow([clip],0,video);
  const shot = fitMoment(scan,{...sample,start:4900,end:5000,at:4999},room,false)!;
  assert.equal(shot.start,4900);
  assert.equal(shot.end,5000);
  assert.equal(shot.offset,0);
  assert.equal(fitMoment(scan,{...sample,start:4990,end:5000,at:4999},room,false),null);
});

test('a still covers a whole voice or a short bridge without inventing a source length', () => {
  const image = {...scan,file:'screen.jpg',duration:0,still:true};
  const long = fitMoment(image,sample,{voice:true,length:11000,lead:0},false)!;
  assert.equal(long.start,0);
  assert.equal(long.end,11000);
  assert.equal(long.voice,true);
  const bridge = fitMoment(image,sample,{voice:false,length:800,lead:300},true)!;
  assert.deepEqual([bridge.offset,bridge.start,bridge.end],[-300,0,1100]);
});
