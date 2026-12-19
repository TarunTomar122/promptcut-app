// The film's video clips read straight from their files by the Mac's own renderer: cuts from one recording or
// several, on one track or stacked on a few (sixteen at once), each fitted to its box as CSS fits it (any size, turned
// as a phone turns it, moving or fading a frame at a time, at its own speed), graded by its LUTs and colored by its
// CSS filter as the browser shows it. The film's pages are the browser's pictures, laid under the footage, over it or
// over the captions as the film has them, and so is any clip this renderer does not read (a photo, a file the Mac
// does not decode, a clip turned or masked): that one clip is drawn by the browser, the rest of the film here.
// Use Studio's actual layout and caption/overlay renderers. A film that can't be put together that way (a clip that
// blends with what is under it, a page between two clips read here, more than sixteen clips at once) uses render's ordinary
// grade, seek and compose paths, as does any film on helper failure.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { styleHasEffect } from 'promptcut/kernel/brand-compat';
import { pageLayers, positionOf, probed } from './compose.mjs';
import { BEAUTY_KEYS, VISION_PROPERTIES } from './vision-config.mjs';
import { flatTable, learnedLook, lookFilter, lookKind, looksDir } from './browser-color.mjs';
import { fileOf, kill } from './shared.mjs';
import { clipSpan, fadeGain, lutsOf, readFilmFile, srcHref } from './film-doc.mjs';
import { keyMaker, partCache } from './mac-parts.mjs';
import { signature } from './render-resume.mjs';

const kernel = import.meta.resolve('promptcut/kernel/brand-compat');
const packaged = /^(.*\/Contents\/Resources)\/app\.asar(?:\.unpacked)?\//.exec(fileURLToPath(kernel));
const helper = packaged ? packaged[1] + '/runtime/camera/mac-export'
  : fileURLToPath(new URL('../.dev/mac-export', kernel));
const trace = (...args) => { if (process.env.PROMPTCUT_EXPORT_TRACE) console.error('Metal', ...args); };

/**
 * The part of a picture an `object-view-box: inset(…)` shows, as CSS computes it (one to four insets, each pixels of
 * the picture or a share of its side), in the picture's pixels: [x, y, w, h]. Null for any other box, or an empty one.
 */
export function viewOf(css, w, h) {
  const m = /^inset\(([^()]*)\)$/.exec(String(css).trim());
  const parts = m?.[1].trim().split(/\s+/) ?? [];
  if (parts.length < 1 || parts.length > 4 || !parts.every(p => /^-?[\d.]+(?:%|px)$/.test(p))) return null;
  const [t, r = t, b = t, l = r] = parts;
  const of = (p, side) => p.endsWith('%') ? parseFloat(p)/100*side : parseFloat(p);
  const x = of(l,w), y = of(t,h), vw = w-x-of(r,w), vh = h-y-of(b,h);
  return x >= 0 && y >= 0 && vw > 0 && vh > 0 && x+vw <= w+1e-6 && y+vh <= h+1e-6 ? [x,y,vw,vh] : null;
}

/**
 * Where a clip's whole picture lands on the stage, as CSS fits it in its box (compose.mjs placed, not rounded: the
 * chip samples between pixels): cover fills the box, contain fits inside it, fill stretches to it, object-position
 * sets where in the room left it sits. With a `view` (viewOf) that part of the picture is what is fitted; the rest of
 * the picture still shows where the box has room for it, as the browser draws it. Mirrored: turned over inside its
 * box. Nothing is drawn outside `box`.
 */
export function fitted(shot, position, view = null) {
  const [bx,by,bw,bh] = shot.rect;
  const [vx,vy,vw,vh] = view ?? [0,0,shot.w,shot.h];
  const k = shot.fit === 'cover' ? Math.max(bw/vw,bh/vh) : Math.min(bw/vw,bh/vh);
  const w = shot.fit === 'fill' ? bw : vw*k, h = shot.fit === 'fill' ? bh : vh*k;
  const off = (o,room) => o.kind === 'pct' ? room*o.v : o.v*(shot.zoom > 0 ? shot.zoom : 1);
  const turned = (x,w) => shot.flip ? 2*bx+bw-x-w : x;
  const x = bx+off(position[0],bw-w), y = by+off(position[1],bh-h);
  /* the whole picture, of which the view is the part at x, y */
  const W = shot.w*w/vw, H = shot.h*h/vh, X = x-vx*w/vw, Y = y-vy*h/vh;
  /* the browser draws a video at whole pixels, its corner and its size each to the nearest (measured: a picture
     281.25 tall at 99.375 is drawn 281 tall at 99); a box that is scaled is snapped before it is scaled, where
     this cannot follow it */
  const [SX,SY,SW,SH] = shot.zoom === 1 ? [X,Y,W,H].map(Math.round) : [X,Y,W,H];
  return { rect:[turned(SX,SW),SY,SW,SH], box:[bx,by,bw,bh], flip:shot.flip?-1:1 };
}

/** The first frame a clip's edge at `second` is behind, as the film's page tells it (on from `t >= at`, off from
    `t >= end`, a frame's `t` being `f / fps`): no rounding of its own, which would move a cut or a gap by a frame. */
export function frameFrom(second, fps) {
  let f = Math.max(0,Math.ceil(second*fps));
  while (f > 0 && (f-1)/fps >= second) f--;
  while (f/fps < second) f++;
  return f;
}

/**
 * Whether a file's picture starts somewhere this renderer does not read. A picture that starts a little after its
 * file's clock does (sound from 0, the first frame a few hundredths of a second later, as phones record) is read as
 * it is: the browser and this renderer both show that first frame until the second one's time. A file whose own
 * clock does not start at 0, or whose picture is a second or more late, is the browser's.
 */
export function lateStart(stream) {
  const at = Number(stream.start_time);
  return !(at === 0 || (Number(stream.file_start) === 0 && at > 0 && at < 1));
}

/** The most clips drawn at one frame (the helper's MOST): a wall of small pictures over a background. */
const MOST = 16;
/** How much smaller than its file a clip is drawn, a side, at most (the helper's TAPS: a tap for each pixel averaged). */
const SMALLEST = 32;

/**
 * The film's video clips as rows of frames [a, b): in each, the clips on (`layers`, the lowest first, sixteen at most),
 * each with its file's second at `a` (`want`), where its picture lands, its CSS filter and which clip it is (`s`, into
 * `chains`, its LUTs, and `ids`). A clip that fills the stage hides those under it, which are then not read; a
 * stretch with no clip on is a row with none, the stage's ground.
 *
 * A clip this renderer does not read (a photo, a file it can't open: `unreadable`, by id; one turned, masked or
 * played backwards) is left to the browser, which draws it with the pages (`drawn`: each with why). `bands` says
 * where the browser's pictures go: the ones over the captions (`top`), the ones with a clip of this renderer's over
 * them (`under`: laid under all the footage), the rest between the footage and the captions; `clips`: the ids of
 * the clips among them. Null for a film that can't be put together that way.
 */
export function forwardCuts(layers, doc, size, fps, frames, no = () => null, unreadable = new Map()) {
  const rows = new Map(doc.tracks.flatMap(t => t.clips.map(c => [c.id, c])));
  const subs = doc.tracks.flatMap((t, i) => t.captions && !t.hidden ? [i] : []);
  const videos = layers.filter(l => l.kind === 'video');
  if (!videos.length || subs.length > 1) return no(videos.length ? 'several caption tracks' : 'no video');
  const odd = layers.find(l => !['page','video','still'].includes(l.kind) || (subs.length && l.track === subs[0]));
  if (odd) return no(`layer ${odd.kind} ${odd.id} on track ${odd.track} (captions on ${subs[0]})`);
  /* a clip that blends with what is under it is no picture of its own, for this renderer or the browser's */
  const blends = layers.find(l => l.kind !== 'page' && l.why?.some(w => w === 'blend' || w === 'backdrop-filter'));
  if (blends) return no(`clip ${blends.id} blends with what is under it`);
  const above = (p, q) => p.track < q.track || (p.track === q.track && p.order > q.order);
  /* on at one frame at least: a page that ends as a clip starts (to the last digit of a second or not) shares none */
  const both = (p, q) => frameFrom(p.at,fps) < frameFrom(q.end,fps) && frameFrom(p.end,fps) > frameFrom(q.at,fps);
  const clips = [], chains = [], ids = [], shots = [];
  /** the clips the browser draws, each with why */
  const drawn = new Map(layers.filter(l => l.kind === 'still').map(l => [l.id,'a photo']));
  for (const shot of videos) {
    const row = rows.get(shot.id);
    if (!row) return no(`clip ${shot.id}: no row`);
    const filter = lookFilter(shot.filter), position = positionOf(shot.position);
    /* a crop is this renderer's to make when it is a plain inset of the picture */
    const view = shot.view ? viewOf(shot.view,shot.w,shot.h) : null;
    /* how clear it is, is this renderer's to draw: read where it stands, and at each frame where it moves or fades */
    const why = shot.why.filter(w => !(w === 'object-view-box' && view) && !(w === 'opacity' && Number.isFinite(shot.opacity)));
    const moves = shot.busy.length ? shot.moves : [];
    let bad = subs.length && shot.track < subs[0] ? 'over the captions' : row.reverse ? 'reversed'
      : filter == null ? 'filter '+shot.filter : !position ? 'position '+shot.position
      : styleHasEffect(shot.style.replace(/--(?:pc|of)-flip-x\s*:[^;]*;?/g, '')) ? 'style '+shot.style
      : why.length ? why.join() : !moves ? 'moving '+shot.busy.join()
      : !(shot.w > 0 && shot.h > 0) || !['contain','fill','cover'].includes(shot.fit) || !Number.isFinite(shot.native)
        || !Number.isFinite(shot.at) || !Number.isFinite(shot.end) || !shot.rect.every(Number.isFinite)
        || !(shot.rect[2] > 0 && shot.rect[3] > 0) ? 'box' : unreadable.get(shot.id) ?? '';
    const a = frameFrom(shot.at,fps), b = Math.min(frames,frameFrom(shot.end,fps));
    if (b <= a) continue;
    /* played faster or slower: each frame of the film is that much further into the file */
    const cut = bad ? null : clipSpan(row, shot.native), speed = cut?.speed ?? 1;
    const want = cut ? cut.from + (a/fps - shot.at)*speed : 0;
    if (cut && (!(speed >= 1/16 && speed <= 16) || (shot.end-shot.at)*speed+cut.from > shot.native+.001)) bad = `speed ${speed} or past its end`;
    else if (want < -1e-6) bad = 'before its file';
    /* left to the browser: not one with a grade's LUT or an effect of its own (its background cut out, a face touched
       up): the browser shows those from copies the standard renderer makes first, which are not made here */
    const leave = why => {
      if (lutsOf(row).length) return `clip ${shot.id} is graded and not drawn here (${why})`;
      if (shot.why.includes('effect') || styleHasEffect(shot.style.replace(/--(?:pc|of)-flip-x\s*:[^;]*;?/g, ''))) return `clip ${shot.id} has an effect (${why})`;
      drawn.set(shot.id,why);
      return '';
    };
    if (bad) { const refused = leave(bad); if (refused) return no(refused); continue; }
    const mark = clips.length;
    const s = chains.push(lutsOf(row))-1;
    /* its stretches of frames that show it one way: all of it, or a frame at a time where it moves or fades */
    const moved = new Map(moves.map(m => [m[0],m]));
    const still = { rect: shot.rect, opacity: shot.opacity ?? 1, zoom: shot.zoom, flip: shot.flip };
    const keyOf = (now, alpha) => [now.rect,alpha,now.zoom,now.flip].join();
    const clear = v => Math.min(1,Math.max(0,v)), stood = keyOf(still,clear(still.opacity));
    let run = null;
    for (let f = a; f < b; f++) {
      const m = moved.get(f), gain = shot.fade ? fadeGain(f/fps-shot.at,shot.length,shot.fade) : 1;
      const now = m ? { rect: m.slice(1,5), opacity: m[5], zoom: m[6], flip: !!m[7] } : still;
      const alpha = clear(now.opacity*gain);
      const key = m || gain !== 1 ? keyOf(now,alpha) : stood;
      if (run && run.key === key) { run.b = f+1; continue; }
      run = null;
      /* nothing of it is seen: not drawn, not read */
      if (alpha < 1/510) continue;
      if (!now.rect.every(Number.isFinite) || !(now.rect[2] > 0 && now.rect[3] > 0)) { bad = `box at frame ${f}`; break; }
      const where = fitted({...shot,...now},position,view);
      /* the chip averages up to this many of the picture's pixels a side into one */
      if (shot.w > where.rect[2]*SMALLEST || shot.h > where.rect[3]*SMALLEST) { bad = `shown under a ${SMALLEST}th of its size`; break; }
      const [x,y,w,h] = where.rect, [bx,by,bw,bh] = where.box;
      run = {key,a:f,b:f+1,s,want:want+(f-a)/fps*speed,src:row.src,filter,...where,...(alpha < 1 ? {alpha} : {}),...(speed !== 1 ? {speed} : {}),track:shot.track,order:shot.order ?? 0,
        fills: alpha === 1 && Math.max(x,bx) <= 0 && Math.max(y,by) <= 0 && Math.min(x+w,bx+bw) >= size.w && Math.min(y+h,by+bh) >= size.h};
      clips.push(run);
    }
    /* not this renderer's after all, or never seen (clear all along): none of it is in the rows */
    if (bad || clips.length === mark) { clips.length = mark; chains.pop(); if (bad) { const refused = leave(bad); if (refused) return no(refused); } continue; }
    ids.push(shot.id);
    shots.push(shot);
  }
  if (!shots.length) return no('no clip this renderer reads'+(drawn.size ? ': '+[...drawn][0].join(' ') : ''));
  /* the browser's pictures (the pages, and the clips left to it) are three: the ones over the captions (`top`), the
     ones with a clip of this renderer's over them (`under`: laid under all the footage), and the rest, laid between
     the footage and the captions */
  const plates = layers.filter(l => l.kind === 'page' || drawn.has(l.id));
  const top = plates.filter(p => subs.length && p.track < subs[0]);
  const under = plates.filter(p => !top.includes(p) && shots.some(v => both(v,p) && above(v,p)));
  for (const p of under) {
    const low = shots.find(v => both(v,p) && above(p,v));
    if (low) return no(`${p.kind} ${p.id} between clips (over ${low.id})${drawn.has(p.id) ? ': left to the browser, '+drawn.get(p.id) : ''}`);
    const other = plates.find(q => !top.includes(q) && !under.includes(q) && both(q,p) && above(p,q));
    if (other) return no(`${p.kind} ${p.id} under a clip and over ${other.kind} ${other.id}`);
  }
  /* cut at every stretch's first and last frame: between two cuts the same ones are on */
  const edges = [...new Set([0,frames,...clips.flatMap(c => [c.a,c.b])])].sort((p,q) => p-q);
  const starts = new Map(), ends = new Map();
  clips.forEach((c,i) => { starts.set(c.a,[...(starts.get(c.a) ?? []),i]); ends.set(c.b,[...(ends.get(c.b) ?? []),i]); });
  const live = new Set(), out = [];
  let was = [];
  for (let i = 1; i < edges.length; i++) {
    const a = edges[i-1], b = edges[i];
    for (const k of ends.get(a) ?? []) live.delete(k);
    for (const k of starts.get(a) ?? []) live.add(k);
    let on = [...live].sort((p,q) => clips[q].track-clips[p].track || clips[p].order-clips[q].order);
    on = on.slice(Math.max(0,on.findLastIndex(k => clips[k].fills)));
    if (on.length > MOST) return no(`${on.length} clips at once at frame ${a}`);
    if (out.length && was.length === on.length && on.every((k,n) => was[n] === k)) { out.at(-1).b = b; continue; }
    was = on;
    out.push({a,b,layers:on.map(k => { const {key,a:from,b:_,track,order,fills,want,...c} = clips[k]; return {...c,want:want+(a-from)/fps*(c.speed ?? 1)}; })});
  }
  return { clips: out, chains, ids, drawn: [...drawn], bands: { top: top.map(p => p.id), under: under.map(p => p.id), clips: [...drawn.keys()] } };
}

/** A graded copy's kind, as seekable.mjs tags one (GRADED_TAGS): what a graded clip's CSS filter is learned over. */
const GRADED = lookKind({ codec_name:'h264', pix_fmt:'yuv420p', height:1080, color_space:'bt709', color_primaries:'bt709', color_transfer:'iec61966-2-1', color_range:'tv' });

/** A learned table (a .cube in looksDir, red fastest) as the helper reads one: float32 RGBA, kept beside it. */
function lookTable(cube) {
  const file = join(looksDir(), cube.replace(/\.cube$/, '') + '.rgba32f');
  const rows = readFileSync(join(looksDir(), cube), 'utf8').split('\n');
  const size = Number(/^LUT_3D_SIZE (\d+)/.exec(rows[0] ?? '')?.[1]);
  if (!(size >= 2 && size <= 129)) return null;
  if (existsSync(file)) return { file, size };
  const values = rows.slice(1).filter(r => r.trim());
  if (values.length !== size**3) return null;
  const out = new Float32Array(size**3*4);
  for (let i = 0; i < values.length; i++) {
    const v = values[i].trim().split(/\s+/).map(Number);
    if (v.length !== 3 || !v.every(Number.isFinite)) return null;
    out.set([v[0],v[1],v[2],1], i*4);
  }
  const part = file + '.part-' + process.pid;
  writeFileSync(part, Buffer.from(out.buffer));
  renameSync(part, file);
  return { file, size };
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
  const facts = await film.page.evaluate(pageLayers,{translate:true,fps:rate.fps,effects:EFFECTS_ON});
  if (!doc || facts.depth!=='none' || facts.picture!=='none') { trace('unsupported stage',facts.depth,facts.picture); return null; }
  const rgb = /^rgba?\((\d+), (\d+), (\d+)(?:, 1)?\)$/.exec(facts.ground);
  const ground = rgb ? rgb.slice(1,4).map(n => Number(n)/255) : facts.ground === 'rgba(0, 0, 0, 0)' ? [0,0,0] : null;
  if (!ground) { trace('unsupported ground',facts.ground); return null; }
  const say = why => { trace('unsupported layout:',why); return null; };
  let cuts = forwardCuts(facts.layers,doc,{w,h},rate.fps,frames,say);
  if (!cuts) return null;
  const resolve = name => fileOf(root,entry,srcHref(name));
  /* each file once: what it is, and whether its colors are the plain ones this renderer converts itself; `why`
     for one this renderer does not read */
  const sources = new Map();
  const sourceOf = async name => {
    if (sources.has(name)) return sources.get(name);
    const file = resolve(name);
    const stream = await probed(file);
    const kind = stream && lookKind(stream);
    /* a file that does not say its matrix is shown by the browser's guess, which no table made from a tagged file tells */
    const odd = !kind || !stream.color_space || stream.color_space === 'unknown' || stream.view_ids_available || Number(stream.tags?.alpha_mode) === 1
      || !['tv','pc',undefined,'unknown'].includes(stream.color_range) || lateStart(stream)
      || !(stream.width>=16 && stream.height>=16 && stream.width<=8192 && stream.height<=8192)
      || ![undefined,'1:1','N/A'].includes(stream.sample_aspect_ratio) || ![undefined,'unknown','progressive'].includes(stream.field_order);
    const plain = !odd && kind.depth===8 && stream.color_space==='bt709' && stream.color_transfer==='bt709' && stream.color_primaries==='bt709';
    const source = odd ? {why:`footage (${stream?.codec_name ?? 'unread'} ${stream?.pix_fmt ?? ''} ${stream?.color_space ?? 'untagged'})`}
      : {file,kind,plain,size:[stream.width,stream.height]};
    sources.set(name,source);
    return source;
  };
  const renderer = await film.gpu().catch(() => '');
  /* the browser's own colors for a kind of file through a filter, learned once per kind (it shows even a full-range
     BT.709 file a little off the plain matrix): a table, none where it shows the file's own, `why` when not learned */
  const looks = new Map();
  const lookOf = async (over,filter) => {
    const key = JSON.stringify([over,filter]);
    if (!looks.has(key)) {
      const cube = await learnedLook(probe.browser,over,filter,{renderer});
      const flat = cube && flatTable(cube), table = cube && !flat ? lookTable(cube) : null;
      trace('look',JSON.stringify(over),filter,!cube ? 'not learned' : flat ? 'flat' : table ? cube : 'unreadable');
      looks.set(key,!cube ? {why:'colors not learned'} : !flat && !table ? {why:'unreadable look'} : {table});
    }
    return looks.get(key);
  };
  /* what each clip is read from and colored by. A grade's files are made for plain BT.709 footage here, and a graded
     clip's filter is learned over a graded copy's kind, as the page shows one. A clip that can't be read or colored
     is the browser's to draw: the rows are made again without it */
  const kindOf = async cut => {
    const source = await sourceOf(cut.src);
    const graded = cuts.chains[cut.s].length > 0;
    if (source.why || (graded && !source.plain)) return {why:source.why ?? 'a grade over footage that is not plain BT.709'};
    const look = await lookOf(graded ? GRADED : source.kind,cut.filter);
    return look.why ? look : {source,look:look.table};
  };
  const unreadable = new Map();
  const seen = new Set();
  for (const row of cuts.clips) for (const cut of row.layers) {
    if (seen.has(cut.s)) continue;
    seen.add(cut.s);
    const {why} = await kindOf(cut);
    if (why) unreadable.set(cuts.ids[cut.s],why);
  }
  if (unreadable.size) cuts = forwardCuts(facts.layers,doc,{w,h},rate.fps,frames,say,unreadable);
  if (!cuts) return null;
  for (const [id,why] of cuts.drawn) trace('drawn by the browser:',id,why);
  const clips = [];
  for (const row of cuts.clips) {
    const layers = [];
    for (const cut of row.layers) {
      const {source,look,why} = await kindOf(cut);
      if (why) { trace('unsupported clip',cuts.ids[cut.s],why); return null; }
      const {src,filter,...where} = cut;
      layers.push({...where,file:source.file,size:source.size,full:source.kind.range==='pc',depth:source.kind.depth,matrix:source.kind.matrix,...(look?{look}:{})});
    }
    clips.push({a:row.a,b:row.b,layers});
  }
  const chains = cuts.chains.map(chain => chain.map(resolve));
  /* the files a picture of the film is made from: the ones read here, and the ones of the clips the browser draws */
  const rowOf = new Map(doc.tracks.flatMap(t => t.clips.map(c => [c.id,c])));
  const left = cuts.drawn.flatMap(([id]) => { try { const file = resolve(rowOf.get(id).src); return existsSync(file) ? [file] : []; } catch { return []; } });
  const files = [...new Set([...[...sources.values()].flatMap(s => s.file ? [s.file] : []),...left])];
  return {w,h,files,frames,gop,num:rate.num,den:rate.den,quality,ground,clips,chains,bands:cuts.bands};
}

/* what switches a video's own effects on, as the film reads them (vision-config.mjs videoEffects, hasVideoEffects) */
const EFFECTS_ON = [[VISION_PROPERTIES.cutout,.5],...BEAUTY_KEYS.map(key => [VISION_PROPERTIES[key],Number.MIN_VALUE])];

export class MacFallback extends Error {}

// Keep boundaries on whole seconds so the concat demuxer preserves PTS.
// Re-encoding a caption correction costs at most one section per affected part.
export function macParts({frames,num,den,w,h}) {
  const fps = num / den;
  if (!Number.isInteger(fps) || w*h > 1920*1080 || frames < fps*8) return [{a:0,b:frames}];
  /* a short film in two, cut on a whole second: the chip encodes two pictures at once */
  if (frames < fps*60) { const mid = Math.round(frames/fps/2)*fps; return [{a:0,b:mid},{a:mid,b:frames}]; }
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
    ...(step && row.want != null ? { want: row.want + Math.max(0,first-row.a)*step } : {}),
    ...(step && row.layers ? { layers: row.layers.map(l => ({ ...l, want: l.want + Math.max(0,first-row.a)*step*(l.speed ?? 1) })) } : {}),
  }));
}

/**
 * Several streams of pages' pictures, each whole frames from 0 without a gap, told as one: rows that say every
 * stream's picture over the same frames. `names[i]` is where stream i's picture goes in a row: 'over' is the row's
 * own (`file`, `x`, `y`), another is a picture of its own under that name, left out where the stream shows nothing.
 * Returns each stream's `emit`; a row is told once every stream has reached its end, and what `emit` answers for the
 * last row a stream's own row let through is answered to that stream (to wait on, when it is a promise).
 */
export function banded(names, emit) {
  const queues = names.map(() => []);
  let cursor = 0;
  return names.map((_, i) => row => {
    queues[i].push(row);
    /* what the last row told answers (a promise, when the one told asks the pages to wait) is this stream's to wait on */
    let said;
    while (queues.every(q => q.length)) {
      const b = Math.min(...queues.map(q => q[0].b));
      const out = { a: cursor, b, file: null, x: 0, y: 0 };
      names.forEach((name, k) => {
        const { file, x, y } = queues[k][0];
        if (name === 'over') Object.assign(out, { file, x, y }); else if (file) out[name] = { file, x, y };
        if (queues[k][0].b === b) queues[k].shift();
      });
      cursor = b;
      said = emit(out);
    }
    return said;
  });
}

export async function macExport(probe,plan,work,parts,opts,used) {
  const dir = mkdtempSync(join(work,'metal-'));
  const stop = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal,stop.signal]) : stop.signal;
  const {root,film,browser,site,entry} = probe;
  const {w,h,frames,chains,num,den} = plan;
  const inputs = {root,film,browser,site,entry,fps:num/den,frames,duration:film.meta.duration,size:{w,h},dir,signal};
  const files = new Set([...plan.files,...chains.flat()]);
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
    /* what is over the captions is laid over them here (the plan's `top`) */
    const captions = macCaptions({...inputs,over:true,progress:(upto,rows)=>{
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
    /* a section is keyed by the files its own clips read, each by its path and what it held: another file changed, or
       two that swapped places, does not pass for the same picture */
    const maker = cache && keyMaker(helper,'');
    const keyOf = maker && ((slice,plates) => maker({...slice,sources:[...new Set(slice.clips.flatMap(c=>c.layers.map(l=>l.file)))].map(file=>[file,used.get(file)])},plates));
    const progress = parts.map(()=>0);
    const plates=[];
    let cursor=0, next=0, ready=0;
    const available = parts.map(()=>Promise.withResolvers());
    const wake = () => available.forEach(item=>item.resolve());
    signal.addEventListener('abort',wake,{once:true});
    const feeds = new Set();
    /* the pages are not drawn further ahead of the encoders than the two sections being encoded need, and a little:
       a picture of a scene a script draws is half a megabyte, and a long film has tens of thousands (told faster
       than they are encoded, they were ten gigabytes waiting). `reached`: the first frame not encoded yet */
    const finished = parts.map(() => false);
    /* frames an encoder is let get past a picture before it is removed, and how often that is looked for */
    const RETIRE = 30, retired = parts.map(() => 0);
    /* the pictures on disk past which a stream ahead of the encoders waits (about half a gigabyte of them) */
    const WAITING = 1500;
    const longest = Math.max(...parts.map(part => part.b-part.a));
    const AHEAD = parts.length>1 ? 2*longest+150 : 1800;
    /** @type {{ at: number, go: () => void }[]} the streams of pages waiting, each at the frame it has drawn to */
    let held = [];
    const reached = () => { const k = finished.indexOf(false); return k<0 ? frames : parts[k].a+progress[k]; };
    const release = (all = false) => {
      if (!held.length) return;
      const limit = all || signal.aborted || spent.size <= WAITING ? Infinity : reached()+AHEAD;
      const go = held.filter(h => h.at <= limit);
      if (!go.length) return;
      held = held.filter(h => h.at > limit);
      for (const h of go) h.go();
    };
    signal.addEventListener('abort',() => release(true),{once:true});
    /* a stream of pages' pictures that waits where it is too far ahead, once the pictures waiting are many: each
       of several by itself (one that draws fast is not let run to the film's end because another is slow; one with
       few pictures, all at the film's end, is let reach them while the others draw) */
    const gated = sink => row => {
      const said = sink(row);
      return row.b > reached()+AHEAD && spent.size > WAITING && !signal.aborted ? new Promise(go => held.push({at:row.b,go:() => go(undefined)})) : said;
    };
    const emit = row => {
      signal.throwIfAborted();
      if (row.a!==cursor || !Number.isInteger(row.b) || row.b<=row.a || row.b>frames) throw new Error('Invalid overlay interval');
      if(!cursor) mark('first overlay');
      cursor=row.b;
      plates.push(row);
      for (const feed of feeds) feed();
      while (ready<parts.length && cursor>=parts[ready].b) available[ready++].resolve();
    };
    /* the film's pages drawn, and the clips left to the browser with them: all in one picture, or (one over the
       captions, or under a clip read here) each kind in its own, by pages of the film of its own, told as one stream */
    const {top=[],under=[],clips:left=[]} = plan.bands ?? {};
    /* a picture that is not told again (`once`: a frame of a scene a script draws, of a clip left to the browser;
       or one the pages say they have let go of: half a megabyte each, tens of thousands in a long film) is removed
       once every section it is in is done with it */
    /** @type {Map<string, { a: number, b: number, done: boolean }>} the pictures told, each over the frames it was told for; `done`: not told again */
    const spent = new Map();
    const strip = emit => row => { const {once:_,...rest} = row; return emit(rest); };
    const track = emit => row => {
      if (row.file) {
        /* told again for later frames (the same picture after another one): kept until those are done with too */
        const before = spent.get(row.file);
        if (before) { before.a = Math.min(before.a,row.a); before.b = Math.max(before.b,row.b); before.done ||= !!row.once; }
        else spent.set(row.file,{a:row.a,b:row.b,done:!!row.once});
      }
      return strip(emit)(row);
    };
    /* the pages say a picture a reading told is not told again (mac-pages `retire`) */
    const told = file => { const p = spent.get(file); if (p) { p.done = true; } };
    /* done with by a section: it is finished, or (no section kept for another export: nothing reads the picture
       again for its key) its encoder has written the frames the picture is on, and a second more */
    const past = (k,b) => finished[k] || (!cache && parts[k].a+progress[k] >= b+RETIRE);
    const retire = () => {
      for (const [file,{a,b,done}] of spent) {
        if (!done || parts.some((part,k) => part.a < b && part.b > a && !past(k,b))) continue;
        spent.delete(file);
        try { unlinkSync(file); } catch {}
      }
      release();
    };
    const finish = index => {
      finished[index] = true;
      release();
      retire();
    };
    /* `keep`: the pictures are the caller's to remove (a section drawn again, its frames counted from its own first) */
    const drawPages = async ({keep,emit,...how}) => {
      const via = keep ? strip : sink => track(gated(sink));
      /* where each page goes was seen to by the plan (`placed`) */
      const said = name => result => { mark(`pages ${name}: ${result.pictures} pictures, ${result.intervals} stretches, ${result.workers} tabs, ${Math.round(result.ms)} ms, ${Object.entries(result.spent ?? {}).map(([k,v]) => k+' '+Math.round(v)).join(' ')}`); return result; };
      const retire = keep ? undefined : told;
      if (!top.length && !under.length) return macPages({...inputs,...how,retire,emit:via(emit),pages:{clips:left,placed:true}}).then(said('all'));
      const names = ['over',...(top.length?['top']:[]),...(under.length?['under']:[])];
      const sinks = banded(names,emit);
      const quit = new AbortController();
      const done = await Promise.allSettled(names.map((name,i) => macPages({...inputs,...how,retire,signal:AbortSignal.any([signal,quit.signal]),
        dir:join(how.dir ?? dir,'pages-'+name),emit:via(sinks[i]),
        ...(name==='over' ? {pages:{skip:[...top,...under],clips:left,placed:true}} : {workers:2,pages:{only:name==='top'?top:under,clips:left,placed:true}}),
      }).then(said(name),error => { quit.abort(); release(true); throw error; })));
      /* the one that failed, not the others stopped for it */
      const bad = done.filter(r => r.status==='rejected');
      if (bad.length) throw (bad.find(r => r.reason?.message!=='cancelled') ?? bad[0]).reason;
      return {external:done.some(r => r.value.external)};
    };
    const prior = cache && opts.priorParts?.length===parts.length ? opts.priorParts : null;
    if(prior) mark('verified previous page inputs');
    const receipts = [];
    let external = false;
    const pages = prior ? Promise.resolve() : drawPages({emit}).then(result=>{
      external ||= result.external;
      if(cursor!==frames) throw new Error('Incomplete page stream');
      mark('overlays ready');
    });
    pending.push(pages);
    let hits=0;
    const worker = async () => {
      const tables=await grades;
      /* each clip with its grade's table; which clip of the film it is (`s`) is no part of the picture */
      const allClips=plan.clips.map(row=>({...row,layers:row.layers.map(({s,...l})=>tables[s]?{...l,grade:tables[s]}:l)}));
      while (next<parts.length) {
        const index=next++;
        const {a,b,out}=parts[index];
        const length=b-a;
        const report = n => {
          if(n<=progress[index] || n>length || !Number.isInteger(n)) return;
          progress[index]=n;
          release();
          if (!cache && spent.size && n-retired[index] >= RETIRE) { retired[index]=n; retire(); }
          opts.onProgress?.(progress.reduce((sum,k)=>sum+k,0),frames);
        };
        const titles=await titlesTo(b);
        signal.throwIfAborted();
        const slice={...plan,chains:undefined,files:undefined,bands:undefined,clips:partRows(allClips,a,b,den/num),
          frames:length,captions:partRows(titles,a,b)};
        const base=keyOf?.(slice,[]);
        const previous=prior?.[index];
        if(previous && previous.base===base && await cache.restore(previous.key,out)) {
          receipts[index]=previous;
          hits++;
          report(length);
          finish(index);
          continue;
        }
        let overlays, streamed=false, redrawn=null;
        if(prior) {
          // This section changed. Draw all of its pages, including animations
          // already in progress at its first frame.
          overlays=[];
          redrawn=mkdtempSync(join(dir,'redraw-'));
          const result=await drawPages({keep:true,first:a,frames:length,workers:2,
            dir:redrawn,emit:row=>{overlays.push(row);}});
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
          if(redrawn) rmSync(redrawn,{recursive:true,force:true});
          finish(index);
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
        if(cache && plan.files.every(file=>signature(file)===used.get(file))) await cache.save(key,out);
        if(redrawn) rmSync(redrawn,{recursive:true,force:true});
        finish(index);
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
