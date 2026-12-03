import { basename, extname } from 'node:path';
import { listAssetSources } from 'promptcut/kernel/server/asset-sources';
import { brollOccupied, makeBrollClips } from './broll.mjs';
import { isFiller, keptWords, round } from './planner.mjs';

const token = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const STOP = new Set('a an and are as at be by can do for from has have he her i in is it my of on or our she so than that the them then this to us was we were will with you your about actually again because before better could doing during every first going gonna having instead little maybe might never other people really right should something sounds still their there these thing things think those through trying until using where which while would'.split(' '));

function phrases(words, start, stop) {
  const available = words.filter((word) => word.start >= start && word.start < stop && !isFiller(word.text));
  const clause = /[,.:;!?]$/;
  const determiner = new Set(['a', 'an', 'the', 'our', 'their', 'my', 'your', 'its', 'this']);
  return available.flatMap((word, i) => {
    const term = token(word.text);
    if (!/^[\p{L}]{4,}$/u.test(term) || STOP.has(term)) return [];
    const prior = available[i - 1];
    const next = available[i + 1];
    const connected = prior && word.start - prior.end < .32 && !clause.test(prior.text);
    const proper = connected && /^\p{Lu}\p{Ll}/u.test(word.text);
    const noun = connected && determiner.has(token(prior.text));
    const hasNext = next && next.start - word.end < .32 && !clause.test(word.text);
    const nextWord = hasNext ? token(next.text) : '';
    const nounSuffix = /(?:tion|sion|ment|ness|ity|ship|ware|ers|ors)$/;
    const pair = nextWord && !STOP.has(nextWord) && (proper || /ing$/.test(term) && nounSuffix.test(nextWord));
    const label = (pair ? `${word.text} ${next.text}` : word.text).replace(/[,.:;!?]$/, '');
    const score = (proper ? 6 : 0) + (noun ? 3 : 0) + (nounSuffix.test(term) ? 2 : 0) + (pair ? 1 : 0);
    return [{ word, term, label, score }];
  }).sort((a, b) => b.score - a.score || a.word.start - b.word.start);
}

export async function autoBroll(root, value, original, prepared, module, { signal, get, staged, report = () => {} } = {}) {
  const offset = original.at ?? 0;
  const words = keptWords(prepared.analysis.words ?? [], prepared.plan).map((word) => ({
    ...word, start: round(offset + word.start), end: round(offset + word.end),
  }));
  const end = round(offset + prepared.plan.kept.reduce((sum, item) => sum + item.end - item.start, 0));
  const interval = module.amount === 'lots' ? 8 : 22;
  const enabled = new Set(module.sources);
  const folder = enabled.has('folder') ? (await listAssetSources(root)).filter(({ kind, path }) =>
    kind === 'image' && /\.(?:png|jpe?g|webp|avif|svg)$/i.test(path)) : [];
  const clips = [], pending = [];
  const seen = new Set();
  for (let start = offset; start + 2.2 <= end && clips.length < 30; start += interval) {
    signal?.throwIfAborted();
    const slotEnd = Math.min(start + interval, end);
    const candidates = phrases(words, start, slotEnd - 2.2).filter(({ word, term }) =>
      !seen.has(term) && !brollOccupied(value, word.start, Math.min(word.start + 4, slotEnd)));
    if (!candidates.length) continue;
    let batch;
    // Match the source title or file name to a spoken noun before using a project photo.
    for (const candidate of candidates) {
      const match = folder.find(({ path, source }) => token(source?.title ?? basename(path, extname(path))).split(' ').includes(candidate.term));
      if (!match) continue;
      batch = await attempt(slotEnd, candidate, { template: 'screenshot-zoom', assets: [match.path] });
      if (batch) break;
    }
    // Only use public, keyless stock here. Short spoken terms keep searches anchored to the selection.
    const candidate = candidates[0];
    if (!batch && enabled.has('web')) {
      batch = await attempt(slotEnd, candidate, { template: 'meme-cut', fetch: [{ verb: 'image-search', term: candidate.term, via: 'openverse' }] }, true);
    }
    if (!batch && enabled.has('generated')) {
      for (const choice of candidates) {
        batch = await attempt(slotEnd, choice, { template: 'sticker-title', label: choice.label });
        if (batch) break;
      }
    }
    if (batch) {
      clips.push(...batch.clips);
      pending.push(...batch.pending);
    }
  }
  return { clips, pending };

  async function attempt(slotEnd, { word, term }, props, checkSearchTitle = false) {
    const start = word.start;
    const stop = round(Math.min(start + 4, slotEnd));
    const length = round(stop - start);
    try {
      const occupied = { ...value, tracks: [...value.tracks, { clips }] };
      const timeout = checkSearchTitle ? AbortSignal.timeout(8_000) : null;
      const taskSignal = timeout && signal ? AbortSignal.any([signal, timeout]) : timeout ?? signal;
      const batch = await makeBrollClips(root, occupied, [{ ...props, start, end: stop, length, accent: Math.min(.35, length - 2) }], { signal: taskSignal, get, staged });
      if (checkSearchTitle && !token(batch.assets[0]?.source?.title ?? '').split(' ').includes(term)) return null;
      seen.add(term);
      return batch;
    } catch (error) {
      signal?.throwIfAborted();
      report(error.message);
      return null;
    }
  }
}
