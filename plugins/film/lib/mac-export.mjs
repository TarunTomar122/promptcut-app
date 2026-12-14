// Sequential decoding for cuts from one recording. Use Studio's actual
// layout and caption/overlay renderers. Anything outside this subset uses render's
// ordinary grade, seek and compose paths, including on helper failure.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { styleHasEffect } from 'promptcut/kernel/brand-compat';
import { pageLayers, probed } from './compose.mjs';
import { fileOf, kill } from './shared.mjs';
import { clipSpan, lutsOf, readFilmFile, srcHref } from './film-doc.mjs';
import { keyMaker, partCache } from './mac-parts.mjs';
import { signature } from './render-resume.mjs';

const kernel = import.meta.resolve('promptcut/kernel/brand-compat');
const packaged = /^(.*\/Contents\/Resources)\/app\.asar(?:\.unpacked)?\//.exec(fileURLToPath(kernel));
const helper = packaged ? packaged[1] + '/runtime/camera/mac-export'
  : fileURLToPath(new URL('../.dev/mac-export', kernel));
const trace = (...args) => { if (process.env.PROMPTCUT_EXPORT_TRACE) console.error('Metal', ...args); };

export function forwardCuts(layers, doc, size, fps, frames) {
  const rows = new Map(doc.tracks.flatMap(t => t.clips.map(c => [c.id, c])));
  const subs = doc.tracks.flatMap((t, i) => t.captions && !t.hidden ? [i] : []);
  const shots = layers.filter(l => l.kind === 'video').sort((a,b) => a.at - b.at);
  if (!shots.length || subs.length > 1 || layers.some(l => !['page','video'].includes(l.kind)
      || (l.kind === 'page' && l.track >= shots[0].track) || (subs.length && l.track <= subs[0]))) return null;
  const clips = [], chains = [];
  let cursor = 0, last = -1;
  for (const shot of shots) {
    const row = rows.get(shot.id);
    if (!row || shot.track !== shots[0].track || row.src !== rows.get(shots[0].id).src || row.reverse
        || styleHasEffect(shot.style.replace(/--(?:pc|of)-flip-x\s*:[^;]*;?/g, ''))
        || shot.why.length || shot.busy.length || shot.filter !== 'none' || shot.w !== size.w || shot.h !== size.h
        || !['contain','fill','cover'].includes(shot.fit) || !Number.isFinite(shot.native)
        || !Number.isFinite(shot.at) || !Number.isFinite(shot.end)) return null;
    const cut = clipSpan(row, shot.native);
    const [x,y,w,h] = shot.rect;
    const scale = w / size.w;
    if (cut.speed !== 1 || !shot.rect.every(Number.isFinite) || Math.abs(size.h*scale-h) > .01 ||
        x > .01 || y > .01 || x+w < size.w-.01 || y+h < size.h-.01 || shot.end-shot.at+cut.from > shot.native+.001) return null;
    const a = Math.ceil(shot.at*fps-1e-7) || 0, b = Math.min(frames,Math.ceil(shot.end*fps-1e-7));
    const want = cut.from + a/fps - shot.at;
    if (cursor !== a || b <= a || want < last || want < -1e-6) return null;
    clips.push({a,b,want,x,y,scale,flip:shot.flip?-1:1});
    chains.push(lutsOf(row));
    cursor = b;
    last = want + (b-a-1)/fps;
  }
  return cursor === frames ? { clips, chains, src: rows.get(shots[0].id).src } : null;
}

export async function macPlan(probe, opts, rate) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || !existsSync(helper)
      || !opts.metal || !opts.delivery || opts.camera || opts.alpha || opts.fine || opts.ranges || opts.blur
      || opts.scale !== 1 || opts.compose === false || opts.straight === false || opts.hardware === false
      || !Number.isInteger(rate.num) || !probe.isFilm || probe.entry !== 'film.html') return null;
  const video = opts.format?.video;
  if (!video?.includes('h264_videotoolbox') || !video.includes('-q:v')) return null;
  const gop = video.includes('-g') ? Number(video[video.indexOf('-g')+1]) : Math.round(rate.fps*2);
  if (!Number.isInteger(gop) || gop < 1) return null;
  const quality = Number(video[video.indexOf('-q:v')+1])/100;
  if (!(quality>0 && quality<=1)) return null;
  const {root,entry,film} = probe;
  const {width:w,height:h,duration} = film.meta;
  if (!Number.isFinite(duration) || w%2 || h%2 || w>4096 || h>4096 || w<16 || h<16) return null;
  const frames = Math.round(duration*rate.fps);
  const {doc} = readFilmFile(opts.timeline ?? readFileSync(join(root,entry),'utf8'));
  const facts = await film.page.evaluate(pageLayers,true);
  if (!doc || facts.depth!=='none' || facts.picture!=='none') return null;
  const cuts = forwardCuts(facts.layers,doc,{w,h},rate.fps,frames);
  if (!cuts) { trace('unsupported layout'); return null; }
  const resolve = name => fileOf(root,entry,srcHref(name));
  const file = resolve(cuts.src);
  const stream = await probed(file);
  if (!stream || stream.view_ids_available || Number(stream.tags?.alpha_mode) === 1 || !['h264','hevc'].includes(stream.codec_name) || !['yuvj420p','yuv420p'].includes(stream.pix_fmt)
    || stream.color_space!=='bt709' || stream.color_transfer!=='bt709' || stream.color_primaries!=='bt709'
    || !['tv','pc'].includes(stream.color_range) || Number(stream.start_time)!==0 || stream.width!==w || stream.height!==h
    || ![undefined,'1:1','N/A'].includes(stream.sample_aspect_ratio) || ![undefined,'unknown','progressive'].includes(stream.field_order)) {
    trace('unsupported footage',stream); return null;
  }
  const chains = cuts.chains.map(chain => chain.map(resolve));
  return {w,h,file,frames,gop,num:rate.num,den:rate.den,full:stream.color_range==='pc',quality,clips:cuts.clips,chains};
}

export class MacFallback extends Error {}

// Keep boundaries on whole seconds so the concat demuxer preserves PTS.
// Re-encoding a caption correction costs at most one section per affected part.
export function macParts({frames,num,den,w,h}) {
  const fps = num / den;
  if (!Number.isInteger(fps) || frames < fps * 60 || w*h > 1920*1080) return [{a:0,b:frames}];
  const size = 30*fps;
  const parts = [];
  for (let a=0;a<frames;a+=size) parts.push({a,b:Math.min(a+size,frames)});
  if(parts.at(-1).b-parts.at(-1).a < fps*4) {
    const last=parts.pop();
    parts.at(-1).b=last.b;
  }
  return parts;
}

export function partRows(rows, first, end, step = 0) {
  return rows.filter(row => row.b > first && row.a < end).map(row => ({
    ...row, a: Math.max(row.a-first,0), b: Math.min(row.b,end)-first,
    ...(step ? { want: row.want + Math.max(0,first-row.a)*step } : {}),
  }));
}

export async function macExport(probe,plan,work,parts,opts,used) {
  const dir = mkdtempSync(join(work,'metal-'));
  const stop = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal,stop.signal]) : stop.signal;
  const {root,film,browser,site,entry} = probe;
  const {w,h,frames,file,chains,num,den} = plan;
  const inputs = {root,film,browser,site,entry,fps:num/den,frames,duration:film.meta.duration,size:{w,h},dir,signal};
  const files = new Set([file,...chains.flat()]);
  for(const path of files) if(!used.has(path)) used.set(path,signature(path));
  const start = performance.now();
  const mark = label => trace(Math.round(performance.now()-start),label);
  const pending = [];
  const children = [];
  const abort = () => {for (const child of children) if(child.exitCode===null) kill(child);};
  signal.addEventListener('abort',abort,{once:true});
  try {
    const [{macCaptions},{macPages},{macGrades}] = await Promise.all([
      import('./mac-captions.mjs'),import('./mac-pages.mjs'),import('./mac-grade.mjs')]);
    signal.throwIfAborted();
    const cache = parts.length>1 ? await partCache(root,signal).catch(()=>null) : null;
    signal.throwIfAborted();
    // A section starts once the captions up to its end are drawn. It need not wait for the
    // rest of the film's. Cut to the section those rows are the complete list's (macCaptions
    // progress), so its picture and its cache key are the same. Captions that turn out
    // unsupported still fail the whole export, as before, whatever has started.
    let drawnTo=0, drawnRows=()=>[];
    const waiting=[];
    const captions = macCaptions({...inputs,progress:(upto,rows)=>{
      drawnTo=upto; drawnRows=rows;
      for(let i=waiting.length;i--;) if(waiting[i]()) waiting.splice(i,1);
    }}).then(rows=>{mark('captions ready');if(!rows)throw new Error('Unsupported captions');return rows;});
    const titlesTo = end => new Promise((resolve,reject)=>{
      captions.then(resolve,reject);
      const drawn = () => drawnTo>=end && (resolve(drawnRows()),true);
      if(!drawn()) waiting.push(drawn);
    });
    const grades = macGrades({root,chains,dir,signal}).then(rows=>{mark('grades ready');return rows;});
    pending.push(captions,grades);
    const keyOf = cache && keyMaker(helper,used.get(file));
    const progress = parts.map(()=>0);
    const plates=[];
    let cursor=0, next=0, ready=0;
    const available = parts.map(()=>Promise.withResolvers());
    const wake = () => available.forEach(item=>item.resolve());
    signal.addEventListener('abort',wake,{once:true});
    const feeds = new Set();
    const emit = row => {
      signal.throwIfAborted();
      if (row.a!==cursor || !Number.isInteger(row.b) || row.b<=row.a || row.b>frames) throw new Error('Invalid overlay interval');
      if(!cursor) mark('first overlay');
      cursor=row.b;
      plates.push(row);
      for (const feed of feeds) feed();
      while (ready<parts.length && cursor>=parts[ready].b) available[ready++].resolve();
    };
    const prior = cache && opts.priorParts?.length===parts.length ? opts.priorParts : null;
    if(prior) mark('verified previous page inputs');
    const receipts = [];
    let external = false;
    const pages = prior ? Promise.resolve() : macPages({...inputs,emit}).then(result=>{
      external ||= result.external;
      if(cursor!==frames) throw new Error('Incomplete page stream');
      mark('overlays ready');
    });
    pending.push(pages);
    let hits=0;
    const worker = async () => {
      const tables=await grades;
      const allClips=plan.clips.map((c,i)=>tables[i]?{...c,grade:tables[i]}:c);
      while (next<parts.length) {
        const index=next++;
        const {a,b,out}=parts[index];
        const length=b-a;
        const report = n => {
          if(n<=progress[index] || n>length || !Number.isInteger(n)) return;
          progress[index]=n;
          opts.onProgress?.(progress.reduce((sum,k)=>sum+k,0),frames);
        };
        const titles=await titlesTo(b);
        signal.throwIfAborted();
        const slice={...plan,chains:undefined,clips:partRows(allClips,a,b,den/num),
          frames:length,seek:a>0,captions:partRows(titles,a,b)};
        const base=keyOf?.(slice,[]);
        const previous=prior?.[index];
        if(previous && previous.base===base && await cache.restore(previous.key,out)) {
          receipts[index]=previous;
          hits++;
          report(length);
          continue;
        }
        let overlays, streamed=false;
        if(prior) {
          // This section changed. Draw all of its pages, including animations
          // already in progress at its first frame.
          overlays=[];
          const result=await macPages({...inputs,first:a,frames:length,workers:2,
            dir:mkdtempSync(join(dir,'redraw-')),emit:row=>{overlays.push(row);}});
          external ||= result.external;
        } else if (cursor<b && !(cache && !cache.empty)) {
          // A first export: no saved section can match, so encode while the
          // section's pages are still being drawn instead of waiting for all of them.
          // Not before the pages reach it: the helper's overlay wait covers one
          // stretch of pages, not the drawing of every section ahead of this one.
          if(index) { await available[index-1].promise; signal.throwIfAborted(); }
          streamed=true;
        } else {
          await available[index].promise;
          signal.throwIfAborted();
          overlays=partRows(plates,a,b);
        }
        let key=streamed ? null : keyOf?.(slice,overlays);
        receipts[index]={base,key};
        if (!streamed && cache && await cache.restore(key,out)) {
          hits++;
          report(length);
          continue;
        }
        signal.throwIfAborted();
        mark('encoding '+index);
        const manifest=join(dir,'part-'+index+'.json');
        writeFileSync(manifest,JSON.stringify(slice));
        const child=spawn(helper,[manifest,out],{stdio:['pipe','pipe','pipe']});
        children.push(child);
        child.stdin.on('error',()=>{});
        let stderr='';
        child.stderr.on('data',data=>{stderr=(stderr+data).slice(-1800);});
        const stalled=setTimeout(abort,90_000);
        stalled.unref();
        const lines=createInterface({input:child.stdout});
        lines.on('line',line=>{stalled.refresh();report(Number(line));});
        const closed=new Promise((resolve,reject)=>{
          child.once('error',reject);
          child.once('close',code=>code===0?resolve():reject(new Error(stderr||'Metal encoder stopped')));
        });
        let feed=null, waitingPages=null;
        if(streamed) {
          // Rows go to the helper in order as they are drawn, cut to the section
          // exactly as partRows cuts the complete list.
          let sent=0;
          feed=()=>{
            const rows=[];
            for(;sent<plates.length;sent++){
              const row=plates[sent];
              if(row.b>a && row.a<b) rows.push(...partRows([row],a,b));
            }
            if(rows.length) child.stdin.write(rows.map(row=>JSON.stringify(row)+'\n').join(''));
            if(cursor>=b){ feeds.delete(feed); clearInterval(waitingPages); child.stdin.end(); }
          };
          // Slow pages are not a stalled encoder. The helper has its own overlay wait.
          waitingPages=setInterval(()=>stalled.refresh(),5000);
          waitingPages.unref();
          feeds.add(feed);
          feed();
        } else child.stdin.end(overlays.map(row=>JSON.stringify(row)+'\n').join(''));
        try { await closed; } finally { clearTimeout(stalled); clearInterval(waitingPages); if(feed) feeds.delete(feed); }
        if(streamed) {
          overlays=partRows(plates,a,b);
          key=keyOf?.(slice,overlays);
          receipts[index]={base,key};
        }
        if(cache && signature(file)===used.get(file)) await cache.save(key,out);
        mark('encoded '+index);
      }
    };
    for (let i=0;i<Math.min(2,parts.length);i++) pending.push(worker());
    await Promise.all(pending);
    mark(hits+' of '+parts.length+' parts reused');
    if(cache) await cache.trim().catch(()=>{});
    signal.throwIfAborted();
    for(const path of files)if(!used.get(path) || used.get(path)!==signature(path))throw new Error('Source changed during export');
    if(cache && !external) return receipts;
  } finally {
    stop.abort();
    signal.removeEventListener('abort',abort);
    await Promise.allSettled(pending);
    rmSync(dir,{recursive:true,force:true});
  }
}
