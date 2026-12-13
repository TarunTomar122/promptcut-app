// A preview can be watched inside Studio. Only files created by this queue
// in this session are addressable, never an input path supplied by a page.
import { constants, lstatSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

/** @param {import('node:fs').BigIntStats} s */
const identity = s => [s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join('/');

export function exportProofs() {
  /** @type {Map<string, {project:string, path:string, stamp:string}>} */
  const recorded = new Map();
  return {
    /** @param {{id:string,project:string,status:string,outputs:string[],label?:string,ask?:{kind:string,codec?:string,range?:number[]}}} job */
    record(job) {
      const a = job.ask, path = job.outputs[0];
      if (job.status !== 'done' || job.label !== 'Preview' || !path || a?.kind !== 'video' ||
          !['h264','hevc'].includes(a.codec ?? 'h264') || !a.range || !(a.range[1]-a.range[0] <= 5.001)) return;
      try {
        const s = lstatSync(path, {bigint:true});
        if (!s.isFile()) return;
        recorded.set(job.id,{project:job.project,path,stamp:identity(s)});
        if (recorded.size>128) recorded.delete(/** @type {string} */ (recorded.keys().next().value));
      } catch { /* The user moved it already. */ }
    },
    /** @param {string} id @param {string} project @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res */
    async send(id, project, req, res) {
      const proof = recorded.get(id);
      if (!proof || proof.project !== project) return false;
      const fd = await open(proof.path,constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0)).catch(()=>null);
      if (!fd) return false;
      try {
        const info = await fd.stat({bigint:true});
        if (!info.isFile() || identity(info)!==proof.stamp) return false;
        const size = Number(info.size);
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
        const start = range ? Number(range[1]) : 0;
        const end = range?.[2] ? Math.min(size-1,Number(range[2])) : size-1;
        if (start > end || (req.headers.range && !range)) {
          res.writeHead(416,{'Content-Range':'bytes */'+size}); res.end(); return true;
        }
        res.writeHead(range ? 206 : 200, {
          'Content-Type':'video/mp4','Cache-Control':'private, no-store','Content-Length':end-start+1,
          'Accept-Ranges':'bytes','X-Content-Type-Options':'nosniff',
          ...(range ? {'Content-Range':'bytes '+start+'-'+end+'/'+size} : {}),
        });
        await pipeline(fd.createReadStream({start,end,autoClose:false}),res).catch(()=>res.destroy());
        return true;
      } finally { await fd.close().catch(()=>{}); }
    },
  };
}
