// The normal amix graph delays each clip by generating silence from the start
// of the film. For a long series of adjacent cuts that makes work quadratic.
// Decode once on the same clock and read only the selected samples. The usual
// loudness meter, limiter and encoder still handle the completed mix.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { open, rm } from 'node:fs/promises';
import { ffmpeg, sourceAudioClock } from 'promptcut/kernel/media-tools';

const rate = 48000, bytes = 8; // two float32 channels
const run = promisify(execFile);
const ms = t => Math.round(t * 1000);
const aligned = t => Number.isFinite(t) && t >= 0 && Math.abs(ms(t)/1000-t) < 1e-8;
const f = Math.fround;

export function contiguous(clips, duration) {
  if (clips.length < 3 || !aligned(duration) || duration > 1200) return false;
  let cursor = 0, previous = 0;
  for (const c of clips) {
    if (c.file !== clips[0].file || (c.stream ?? 1) !== 1 || c.reverse || (c.speed ?? 1) !== 1 ||
        c.chain?.length || c.gains?.length || c.fade?.skip || !Number.isFinite(c.volume) ||
        ![c.at,c.from,c.to].every(aligned) || c.to <= c.from || c.to > 1800 ||
        ms(c.at) !== cursor || ms(c.from) < previous) return false;
    cursor += ms(c.to)-ms(c.from);
    previous = ms(c.to);
  }
  return cursor === ms(duration);
}

function header(length) {
  const b = Buffer.alloc(44);
  b.write('RIFF'); b.writeUInt32LE(length+36,4); b.write('WAVEfmt ',8);
  b.writeUInt32LE(16,16); b.writeUInt16LE(3,20); b.writeUInt16LE(2,22);
  b.writeUInt32LE(rate,24); b.writeUInt32LE(rate*bytes,28);
  b.writeUInt16LE(bytes,32); b.writeUInt16LE(32,34);
  b.write('data',36); b.writeUInt32LE(length,40);
  return b;
}

// Match the single precision millisecond conversion of ffmpeg's adelay,
// including a possible one-sample overlap between two cuts in long films.
const delay = time => Math.trunc(f(f(ms(time)*rate)/1000));
const round = value => Number(value.toFixed(6));

async function copyMix(clips, length, src, dst, signal) {
  const block = rate*2;
  const input = Buffer.alloc(block*bytes);
  const samples = new Float32Array(input.buffer,input.byteOffset,2*block);
  const output = new Float32Array(2*block);
  await dst.writeFile(header(length*bytes));
  const cuts = clips.map(c=>({ at:delay(c.at), from:ms(c.from)*48, frames:(ms(c.to)-ms(c.from))*48,
    volume:f(c.volume), fadeIn:round(c.fade?.in ?? 0), fadeOut:round(c.fade?.out ?? 0) }));
  let first=0;
  for (let pos=0;pos<length;pos+=block) {
    signal?.throwIfAborted();
    const count=Math.min(block,length-pos);
    output.fill(0);
    while (first<cuts.length && cuts[first].at+cuts[first].frames<=pos) first++;
    for (let j=first;j<cuts.length && cuts[j].at<pos+count;j++) {
      const {at,from,frames,volume,fadeIn,fadeOut}=cuts[j];
      const offset=Math.max(0,pos-at);
      const n=Math.min(frames-offset,pos+count-at-offset);
      const read=await src.read(input,0,n*bytes,(from+offset)*bytes);
      if (read.bytesRead!==n*bytes) throw new Error('Incomplete audio');
      for(let i=0;i<n;i++) {
        const t=(offset+i)/rate;
        const gain=(fadeIn>0?Math.min(1,t/fadeIn):1)*(fadeOut>0?Math.min(1,(frames/rate-t)/fadeOut):1);
        const k=2*(at+offset+i-pos);
        output[k]+=f(f(samples[2*i]*gain)*volume);
        output[k+1]+=f(f(samples[2*i+1]*gain)*volume);
      }
    }
    await dst.writeFile(Buffer.from(output.buffer,0,count*bytes));
  }
}

export async function forwardMix(clips,duration,wav,signal) {
  if (!contiguous(clips,duration)) return false;
  const file=clips[0].file, raw=wav+'.pcm';
  let src,dst;
  try {
    const {stdout}=await run('ffprobe',['-v','error','-select_streams','a:0','-show_entries',
      'stream=codec_name,profile,channels,sample_rate','-of','json',file],{signal,timeout:15000});
    const audio=JSON.parse(stdout).streams[0];
    if (audio?.codec_name!=='aac' || audio.profile!=='LC' || audio.channels!==2 || Number(audio.sample_rate)!==rate) return false;
    await ffmpeg(['-vn','-i',file,'-map','0:a:0','-af',sourceAudioClock(),'-t',String(clips.at(-1).to),
      '-f','f32le',raw],{signal,timeoutMs:120000}).done;
    src=await open(raw,'r');
    dst=await open(wav,'w');
    await copyMix(clips,ms(duration)*48,src,dst,signal);
    return true;
  } catch (error) {
    signal?.throwIfAborted();
    if (process.env.PROMPTCUT_EXPORT_TRACE) console.error('Audio fallback',error);
    return false;
  } finally {
    await Promise.allSettled([src?.close(),dst?.close()]);
    await rm(raw,{force:true}).catch(()=>{});
  }
}
