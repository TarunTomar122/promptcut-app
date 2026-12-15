// Prepare the ingredients for a shot. Only broll-add (or an explicit film edit)
// puts it on the timeline. Never run agent-supplied drawing code in the server.
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { HttpError, inside, library } from 'promptcut/plugin-server';
import { brollSource } from './broll.mjs';
import { checkedRange, wordsForRange } from './broll-words.mjs';
import { ffmpeg } from './launch/sheet.mjs';
import { round } from './planner.mjs';

function filters({ crop, key }) {
  const steps = [];
  if (crop !== undefined) {
    if (!Array.isArray(crop) || crop.length !== 4 || !crop.every(n => Number.isFinite(n) && n >= 0)
      || !crop[2] || !crop[3] || crop[0] + crop[2] > 100 || crop[1] + crop[3] > 100)
      throw new HttpError(400, 'Crop inside the picture using [left, top, width, height] in percent.');
    const [x,y,w,h] = crop;
    steps.push(`crop=iw*${w}/100:ih*${h}/100:iw*${x}/100:ih*${y}/100:exact=1`);
  }
  steps.push("scale='min(iw,1600)':'min(ih,1600)':force_original_aspect_ratio=decrease", 'format=rgba');
  if (key !== undefined) {
    if (typeof key !== 'string' || !/^[a-f0-9]{6}$/i.test(key)) throw new HttpError(400, 'Use six hex digits for the key colour.');
    steps.push(`colorkey=0x${key}:0.13:0.07`);
  }
  return steps.join(',');
}

export async function prepareScene(root, input, { signal } = {}) {
  signal?.throwIfAborted();
  const [from, to] = checkedRange(input);
  const frames = input.frames ?? [];
  if (to - from > 300 || !Array.isArray(frames) || frames.length > 12)
    throw new HttpError(400, 'Use at most five minutes and twelve source frames per scene.');
  const film = await library('film');
  const current = await film.readProjectFilm(root);
  if (!current.value) throw new HttpError(404, 'Open a film first.');
  const { w, h } = current.value.stage ?? { w: 1920, h: 1080 };
  const sources = new Map(), picks = [];
  for (const item of frames) {
    const { file, at = 0 } = item ?? {};
    if (typeof file !== 'string' || !/^assets\//.test(file) || file.split('/').some(p => !p || p.startsWith('.'))
      || !/\.(mp4|mov|m4v|webm|png|jpe?g|webp|avif)$/i.test(file) || !Number.isFinite(at) || at < 0)
      throw new HttpError(400, 'Choose a project video or raster image under assets/ and a non-negative source time.');
    const filter = filters(item);
    if (!sources.has(file)) {
      const media = await brollSource(root, file, true);
      const before = await stat(media.file, { bigint: true });
      const facts = await film.mediaFacts(media.file);
      sources.set(file, { ...media, before, facts });
    }
    const media = sources.get(file);
    if (!media.facts?.w || (/\.(mp4|mov|m4v|webm)$/i.test(file) ? !(at < media.facts.duration) : at !== 0))
      throw new HttpError(400, 'Choose a frame inside the source. Use zero for a still.');
    picks.push({ file, at, filter, media, item });
  }
  // Read only existing word timings. A silent or untranscribed shot works too.
  const timing = await wordsForRange(root, { from, to, transcribe: false }, current, signal);
  const words = timing.words.map(({text,start,end}) => ({ text, start: round(start-from), end: round(end-from) }));
  signal?.throwIfAborted();
  const parent = inside(root, 'broll');
  await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(inside(root, 'broll/scene-'));
  const base = 'broll/' + basename(dir);
  try {
    const records = [];
    for (const { file, at, filter, media, item } of picks) {
      const name = 'frame-' + records.length + '.png';
      const bytes = await ffmpeg(['-protocol_whitelist','file,pipe','-ss',String(at),'-i',media.file,
        '-frames:v','1','-vf',filter,'-c:v','png','-f','image2pipe','-'], { signal, timeoutMs: 30000 });
      if (!bytes.length) throw new HttpError(400, 'No frame at that instant. Try a slightly earlier source time.');
      await writeFile(join(dir,name),bytes);
      records.push({ name, file, at, crop: item.crop, key: item.key, source: media.source });
    }
    for (const { file, before } of sources.values()) {
      const after = await stat(file, { bigint: true });
      if (['ino','size','mtimeNs','ctimeNs'].some(k => before[k] !== after[k]))
        throw new HttpError(409, 'A source changed. Prepare this shot again.');
    }
    await writeFile(join(dir,'sources.json'), JSON.stringify({ from, to, frames:records },null,2));
    await writeFile(join(dir,'scene.html'), page({ w, h, duration:round(to-from), words, names:records.map(r=>r.name) }));
    signal?.throwIfAborted();
    return { page: base+'/scene.html', from, to, w, h, words, frames:records.map(r=>base+'/'+r.name),
      next:'Design draw() for this moment, inspect it, then place the page with broll-add. The timeline is unchanged.' };
  } catch (error) {
    await rm(dir,{ recursive:true, force:true });
    throw error;
  }
}

function page({ w,h,duration,words,names }) {
  // Transcript text is data, even when it contains a closing script tag.
  return `<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=${w},height=${h}">
<style>body{margin:0;overflow:hidden}canvas{display:block;width:100vw;height:100vh}</style>
<canvas id="art" width="${w}" height="${h}"></canvas>
<script>
const W=${w}, H=${h}, duration=${duration};
const ctx=document.getElementById('art').getContext('2d');
const frames=${JSON.stringify(names)}.map(src=>{const img=new Image();img.src=src;return img});

// Write the shot here. t is local seconds, u goes from 0 to 1.
// The source contact sheet below is for framing only. Replace it before insertion.
function draw(t,u) {
  /* pc-unfinished-scene */
  const cols=Math.ceil(Math.sqrt(frames.length)),rows=Math.ceil(frames.length/cols);
  frames.forEach((img,i)=>photo(i, (i%cols+.5)*W/cols, (Math.floor(i/cols)+.5)*H/rows, W/cols,H/rows));
}

const words=${JSON.stringify(words).replaceAll('<','\\u003c')};
${sceneTools.toString()}
const {photo,layer,progress,seed,spotlight,portal,panel,planet}=sceneTools(ctx,frames,W,H);
function frame(t) {
  ctx.reset();
  ctx.save();
  try { draw(t,Math.max(0,Math.min(1,t/duration))) } finally { ctx.restore() }
}
window.film={width:W,height:H,duration,frame,ready:Promise.all(frames.map(img=>img.decode())).then(()=>frame(0))};
</script>`;
}

// Copied into the project, so old films stay self-contained across app updates.
function sceneTools(c, images, width, height) {
  function layer(x,y,scale,angle,paint) {
    c.save();
    try { c.translate(x,y); c.rotate(angle); c.scale(scale,scale); paint(); } finally { c.restore(); }
  }
  function photo(i,x,y,w,h,fit='contain') {
    const img=images[i];
    const s=(fit==='cover'?Math.max:Math.min)(w/img.naturalWidth,h/img.naturalHeight);
    const a=img.naturalWidth*s,b=img.naturalHeight*s;
    c.save(); c.beginPath(); c.rect(x-w/2,y-h/2,w,h); c.clip();
    c.drawImage(img,x-a/2,y-b/2,a,b); c.restore();
  }
  function progress(t,start,end) {
    const p=Math.max(0,Math.min(1,(t-start)/(end-start)));
    return p*p*(3-2*p);
  }
  function seed(i) {
    const v=Math.sin(i*218.127+13)*9471.24;
    return v-Math.floor(v);
  }
  function spotlight(x,y,r,dark=.84) {
    const g=c.createRadialGradient(x,y,r*.5,x,y,r);
    g.addColorStop(0,'transparent');g.addColorStop(1,'rgba(0,0,10,'+dark+')');
    c.fillStyle=g; c.fillRect(0,0,width,height);
  }
  function portal(x,y,w,h,fill,depth=10) {
    c.save(); c.beginPath(); c.rect(-width,-height,3*width,3*height); c.rect(x-w/2,y-h/2,w,h);
    c.shadowBlur=depth; c.shadowColor='#170d09ab'; c.shadowOffsetY=depth*.5;
    c.fillStyle=fill; c.fill('evenodd'); c.restore();
  }
  function panel(x,y,w,h,paint,radius=0) {
    c.save();
    try {
      c.beginPath(); c.roundRect(x-w/2,y-h/2,w,h,radius); c.clip(); paint();
    } finally { c.restore(); }
  }
  // Precompute a polar projection once per still. Mirror alternating sectors
  // for an unbroken seam. Only transforms the image, never the footage clock.
  const worlds=new Map();
  function planet(i,x,y,r,angle=0) {
    if (!worlds.has(i)) {
      const img=images[i], n=Math.min(1400,Math.max(width,height));
      const tile=document.createElement('canvas');
      tile.width=tile.height=n;
      const p=tile.getContext('2d');
      p.drawImage(img,0,0,n,n);
      const src=p.getImageData(0,0,n,n), dst=p.createImageData(n,n);
      const pixels=new Uint32Array(src.data.buffer), out=new Uint32Array(dst.data.buffer);
      for(let y=0;y<n;y++)for(let x=0;x<n;x++){
        const dx=(x+.5)*2/n-1,dy=(y+.5)*2/n-1,d=Math.hypot(dx,dy);
        if(d>=1)continue;
        const a=4*Math.atan2(dx,-dy)/Math.PI+4;
        const u=Math.round(Math.abs(a%2-1)*(n-1)),v=Math.round((1-d)*(n-1));
        out[y*n+x]=pixels[v*n+u];
        dst.data[(y*n+x)*4+3]*=Math.min(1,(1-d)*14);
      }
      p.putImageData(dst,0,0);
      worlds.set(i,tile);
    }
    layer(x,y,1,angle,()=>c.drawImage(worlds.get(i),-r,-r,2*r,2*r));
  }
  return {photo,layer,progress,seed,spotlight,portal,panel,planet};
}
