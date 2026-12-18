// Keep only complete, silent H.264 parts. Rebuild the caption pixels on each
// export. Pages are drawn again too unless Studio has checked the dependencies
// of its previous render in this session (repeat-export.mjs).
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, readFileSync } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, rename, rm, statfs, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { settingsOf } from './render-resume.mjs';

const limit = 768 * 2**20;
const match = /^([a-f0-9]{64})-([a-f0-9]{64})\.mp4$/;
const hash = data => createHash('sha256').update(data).digest('hex');

async function digest(path, signal) {
  const h = createHash('sha256');
  for await (const block of createReadStream(path, {signal, highWaterMark: 1024*1024})) h.update(block);
  return h.digest('hex');
}

export function keyMaker(helper, source) {
  const encoder = hash(readFileSync(helper));
  const images = new Map();
  const image = row => {
    if (!row.file) return row;
    if (!images.has(row.file)) images.set(row.file, hash(readFileSync(row.file)));
    return {...row,file:images.get(row.file)};
  };
  return (manifest, plates) => hash(settingsOf({
    encoder, source, ...manifest,
    clips:manifest.clips.map(c => ({...c,layers:c.layers.map(l => ({...l,...(l.grade?{grade:image(l.grade)}:{}),...(l.look?{look:image(l.look)}:{})}))})),
    captions:manifest.captions.map(image),
    /* a row of pages: the picture over the footage, and the ones over the captions (`top`) and under the footage */
    plates:plates.map(row => ({...image(row),...(row.top?{top:image(row.top)}:{}),...(row.under?{under:image(row.under)}:{})})),
  }));
}

export async function partCache(root,signal) {
  let dir = root;
  for (const item of ['.promptcut','cache','video-parts']) {
    dir = join(dir,item);
    try { await mkdir(dir); } catch (error) { if(error.code!=='EEXIST') throw error; }
    if (!(await lstat(dir)).isDirectory()) throw new Error('Invalid render cache');
  }
  const names = (await readdir(dir)).filter(name=>match.test(name));
  return {
    /** No section saved for this project: a lookup cannot hit. */
    get empty() { return !names.length; },
    async restore(key,out) {
      const name=names.find(n=>n.startsWith(key+'-'));
      if (!name) return false;
      const path=join(dir,name);
      try {
        const info=await lstat(path);
        if (!info.isFile() || !info.size || info.size>limit) return false;
        await copyFile(path,out,constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
        if (await digest(out,signal) === name.match(match)[2]) {
          const now=new Date();
          await utimes(path,now,now).catch(()=>{});
          return true;
        }
        await rm(path,{force:true});
      } catch { /* Miss, potentially another export pruning its cache. */ }
      await rm(out,{force:true});
      signal.throwIfAborted();
      return false;
    },
    async save(key,file) {
      const tmp=join(dir,randomUUID()+'.part');
      try {
        const {bavail,bsize}=await statfs(dir);
        if (bavail*bsize < 2**31 || (await lstat(file)).size>limit) return;
        const sum=await digest(file,signal);
        await copyFile(file,tmp,constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
        await rename(tmp,join(dir,key+'-'+sum+'.mp4'));
      } catch { /* The cache is optional, including on non-cloning volumes. */ }
      finally { await rm(tmp,{force:true}).catch(()=>{}); }
    },
    async trim() {
      const rows=[];
      for (const name of await readdir(dir)) {
        if (!match.test(name)) continue;
        const path=join(dir,name), info=await lstat(path).catch(()=>null);
        if (info?.isFile()) rows.push({path,size:info.size,at:info.mtimeMs});
      }
      let size=0;
      for(const row of rows.sort((a,b)=>b.at-a.at)) {
        size+=row.size;
        if(size>limit) await rm(row.path,{force:true}).catch(()=>{});
      }
    },
  };
}
