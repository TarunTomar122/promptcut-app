// Only trust receipts owned by this running Studio. A project cannot nominate
// an arbitrary output to copy. Any uncertain input means a normal render.
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { signature } from '../lib/render-resume.mjs';

async function stamp(path) {
  const info = await lstat(path, { bigint: true });
  if (!info.isFile()) throw new Error('Nonregular file');
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/');
}

// Include audio-only inputs (which need not be requested by a browser),
// LUTs, captions and new files. Skip volatile app state and validate the
// renderer's concrete dependencies separately, including missing paths.
export async function inputStamp(root, ask, timeline, omit = null) {
  if (!timeline || /(?:^|[\s/"'=(])\.(?:promptcut|git)\//i.test(timeline) || ask.kind !== 'video' || !['h264','hevc'].includes(ask.codec ?? 'h264') ||
      ask.clip || ask.cover || ask.sidecar || ask.burnSubtitles) return null;
  try {
    const { name, label, ...settings } = ask;
    const hash = createHash('sha256').update(JSON.stringify([root, settings, timeline]));
    let count = 0;
    const files = [];
    async function walk(dir) {
      const entries = await readdir(dir,{withFileTypes:true});
      for (const item of entries.sort((a,b)=>a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
        if (dir === root && (item.name === '.promptcut' || item.name === '.git')) continue;
        if (++count > 4000) throw new Error('Large project');
        const file = join(dir, item.name);
        if (item.isDirectory()) await walk(file);
        else if (item.isFile()) { if(file !== omit) files.push(file); }
        else throw new Error('Nonregular file');
      }
    }
    await walk(root);
    // These two app-managed inputs can change the picture or sound without
    // changing the timeline. Only descend through real directories.
    async function optionalStat(path) {
      return lstat(path).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
    }
    async function directory(path) {
      const info = await optionalStat(path);
      if (info && !info.isDirectory()) throw new Error('Nonregular directory');
      return !!info;
    }
    const state = join(root, '.promptcut');
    if (await directory(state)) {
      const links = join(state, 'media-links.json');
      if (await optionalStat(links)) files.push(links);
      const cache = join(state, 'cache'), masks = join(cache, 'matte');
      if (await directory(cache) && await directory(masks)) await walk(masks);
    }
    // Bound outstanding filesystem requests and keep the digest in traversal
    // order even if metadata for a later asset arrives first.
    for (let i = 0; i < files.length; i += 32) {
      const batch = files.slice(i, i + 32);
      const stats = await Promise.all(batch.map(stamp));
      batch.forEach((file, j) => hash.update(JSON.stringify([file, stats[j]])));
    }
    return hash.digest('hex');
  } catch { return null; }
}

export function recentExports() {
  const kept = new Map();
  const valid = async receipt => {
    try {
      for (const [path, before] of receipt.sources) if (signature(path) !== before) return false;
      for (const [file, before] of receipt.files) if (await stamp(file) !== before) return false;
      return true;
    } catch { return false; }
  };
  return {
    async get(key) {
      const receipt = key && kept.get(key);
      return receipt && await valid(receipt) ? receipt.job : null;
    },
    async remember(key, job, sources) {
      if (!key || !sources?.length || !job.outputs.length || sources.some(([,sig]) => !sig)) return;
      try {
        const files = await Promise.all(job.outputs.map(async file => [file, await stamp(file)]));
        const receipt = { job, sources, files };
        if (await valid(receipt)) {
          kept.set(key, receipt);
          if (kept.size > 16) kept.delete(kept.keys().next().value);
        }
      } catch { /* The user may have moved the finished file. */ }
    },
  };
}

// Only the latest render in this Studio can skip drawing unchanged overlays.
// Check the entire project and concrete dependencies again. The one omitted
// VTT file is always redrawn and each part includes its actual caption pixels.
export function captionReceipts() {
  let previous;
  return async (root, ask, timeline, src) => {
    if (typeof src !== 'string' || !/^captions\/[^/\\]+\.vtt$/i.test(src)) return null;
    const omit = join(root,src);
    const key = await inputStamp(root,ask,timeline,omit);
    if (!key) return null;
    const valid = entry => entry?.key===key && entry.sources.every(([file,was])=>was && signature(file)===was);
    const prior = valid(previous) ? previous : null;
    return {
      parts: prior?.parts,
      async remember(result) {
        if (!result.cacheable || !result.videoParts || !result.dependencySignatures) return;
        const inputs = new Map([...(prior?.sources ?? []), ...result.dependencySignatures]);
        inputs.delete(omit);
        const receipt = {key, sources:[...inputs], parts:result.videoParts};
        if (key===await inputStamp(root,ask,timeline,omit) && valid(receipt)) previous=receipt;
      }
    };
  };
}
