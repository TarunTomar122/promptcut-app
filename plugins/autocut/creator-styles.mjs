/** Project-independent creator studies. Keep a small card, never a library of downloaded videos. */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sharedHome } from 'promptcut/kernel/locations';
import { ensureYtDlp } from 'promptcut/kernel/yt-dlp';
import { HttpError, writeAtomic } from 'promptcut/plugin-server';
import { fetchVideo, studyVideo, describeStudy, runTool } from './like-video/reference.mjs';
import { localStyle } from './visual.mjs';
import { ffmpegBytes } from './reel/media.mjs';

const directory = () => join(sharedHome(), 'creator-styles');
const key = link => 'saved-' + createHash('sha256').update(link).digest('hex').slice(0, 24);
const fileName = /^saved-[0-9a-f]{24}\.json$/;
const videoId = /^[\w-]{11}$/;
const youtube = id => ({ id, url: 'https://www.youtube.com/shorts/' + id });
const invalid = 'Paste a public YouTube channel, Short, video or Instagram Reel link.';

export function creatorLink(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > 2048) throw new HttpError(400, invalid);
  const text = input.trim();
  const link = URL.parse(/^https?:\/\//i.test(text) ? text : 'https://' + text);
  if (!link || link.port || link.username || link.password) throw new HttpError(400, invalid);
  const host = link.hostname.replace(/^(www|m)\./, '');
  const path = link.pathname.replace(/\/$/, '');
  if (host === 'youtube.com' || host === 'youtu.be') {
    const id = host === 'youtu.be' ? path.slice(1) : path === '/watch' ? link.searchParams.get('v') : path.match(/^\/(?:shorts|embed|live)\/([\w-]+)$/)?.[1];
    if (id && videoId.test(id)) return youtube(id);
    let channel;
    try { channel = decodeURIComponent(path).replace(/\/(?:shorts|videos|featured)$/, ''); } catch {}
    if (host === 'youtube.com' && /^\/(?:@|channel\/|c\/|user\/)[\p{L}\p{M}\p{N}_.-]{1,100}$/u.test(channel ?? '')) {
      return { channel: true, url: 'https://www.youtube.com' + channel + '/shorts' };
    }
  }
  if (host === 'instagram.com') {
    const reel = path.match(/^\/(?:[\w.]+\/)?reels?\/([\w-]{5,32})$/)?.[1];
    if (reel) return { id: 'ig-' + reel, url: 'https://www.instagram.com/reel/' + reel + '/' };
  }
  throw new HttpError(400, invalid);
}

async function shorts(url, signal) {
  try {
    const out = await runTool(await ensureYtDlp(), ['--ignore-config', '--flat-playlist', '--playlist-end', '2',
      '--print', '%(id)s', '--', url], { signal, timeout: 40000 });
    return [...new Set(out.trim().split(/\s+/).filter(id => videoId.test(id)))].slice(0, 2).map(youtube);
  } catch {
    signal.throwIfAborted();
    throw new HttpError(422, 'Couldn’t read this channel. Try a link to one of their public Shorts.');
  }
}

function observation(study, vision) {
  const lengths = [0, ...study.cuts, study.seconds].slice(1).map((t,i) => t - (study.cuts[i-1] ?? 0));
  const first = lengths.slice(0, 6).map(n => n.toFixed(2)).join(', ');
  const c = vision?.captions;
  return [describeStudy(study).replace(/\n/g, ' '), 'Opening shot lengths in seconds: ' + first + '.',
    c && c.style !== 'none' && 'Likely captions: ' + [c.style, c.position, c.color, c.perWord && 'short bursts'].filter(Boolean).join(', ') + '.',
    vision?.screenShare && 'Screen inserts in about ' + Math.round(vision.screenShare * 100) + '% of sampled frames.',
  ].filter(Boolean).join(' ');
}

const label = s => String(s || '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 80);
async function sample(root, ref, signal) {
  const info = await fetchVideo(root, ref.url, { signal });
  signal.throwIfAborted();
  const data = await studyVideo(info.file, root, { signal });
  const vision = await localStyle(data, {}, signal).catch(() => null);
  signal.throwIfAborted();
  const bytes = await ffmpegBytes(['-ss', String(Math.min(1.25, data.seconds * 0.2)), '-i', info.file,
    '-frames:v', '1', '-vf', 'scale=288:512:force_original_aspect_ratio=increase,crop=288:512',
    '-q:v', '5', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'], { signal, max: 256 << 10 });
  const poster = bytes.length ? 'data:image/jpeg;base64,' + bytes.toString('base64') : undefined;
  return { name: label(info.uploader), rate: data.cutsPerMinute, example: {
    ...ref, poster, title: label(info.title) || 'Original video', observation: observation(data, vision),
  }};
}

export async function studyCreator(input, { signal = AbortSignal.timeout(180000), recent = shorts, measure = sample, dir = directory() } = {}) {
  signal.throwIfAborted();
  const source = creatorLink(input);
  const refs = source.channel ? await recent(source.url, signal) : [source];
  if (!refs.length) throw new HttpError(422, 'No public Shorts found. Try a direct link to a video.');
  const results = [];
  let failure;
  for (const ref of refs) {
    signal.throwIfAborted();
    const root = await mkdtemp(join(tmpdir(), 'promptcut-creator-'));
    try { results.push(await measure(root, ref, signal)); }
    catch (error) { failure = error; }
    finally { await rm(root, { recursive: true, force: true }); }
  }
  signal.throwIfAborted();
  if (!results.length) throw failure;
  const rate = Math.round(results.reduce((sum,s) => sum + s.rate, 0) / results.length);
  const card = { id: key(source.url), saved: true, source: source.url, updated: Date.now(),
    name: results.find(s => s.name)?.name || 'Saved creator',
    line: results.length + (results.length > 1 ? ' videos' : ' video') + ' · ' + rate + ' cuts/min',
    examples: results.map(s => s.example) };
  await mkdir(dir, { recursive: true });
  signal.throwIfAborted();
  await writeAtomic(join(dir, card.id + '.json'), JSON.stringify(card));
  return card;
}

export async function savedCreators(dir = directory()) {
  const names = await readdir(dir).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  const styles = [];
  for (const name of names.filter(n => fileName.test(n))) {
    try {
      const c = JSON.parse(await readFile(join(dir, name), 'utf8'));
      if (c.saved !== true || c.id + '.json' !== name || key(creatorLink(c.source).url) !== c.id ||
          typeof c.name !== 'string' || typeof c.line !== 'string' || !Array.isArray(c.examples) || ![1,2].includes(c.examples.length)) continue;
      if (c.examples.every(e => {
        const ref = creatorLink(e.url);
        return ref.id && ref.id === e.id && ref.url === e.url && typeof e.observation === 'string' &&
          typeof e.title === 'string' && (!e.poster || /^data:image\/jpeg;base64,[\w+/=]+$/.test(e.poster));
      })) styles.push(c);
    } catch { /* One damaged file must not hide the other saved creators. */ }
  }
  return styles.sort((a,b) => a.updated - b.updated);
}

export async function removeCreator(id, dir = directory()) {
  if (!fileName.test(id + '.json')) throw new HttpError(400, 'Select a saved creator.');
  await rm(join(dir, id + '.json'), { force: true });
  return { removed: true };
}
