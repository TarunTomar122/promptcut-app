import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { lstat } from 'node:fs/promises';
import { HttpError, library, writeAtomic } from 'promptcut/plugin-server';
import { recordingCache, readCache } from './recordings.mjs';
import { timelineDialogue } from './timeline-dialogue.mjs';

// The proposal is only a set of references into an existing transcript. Never
// accept ranges, paths or generated text as editing instructions from the cache.
const identity = report => createHash('sha256').update(JSON.stringify([report.rev, report.lines])).digest('hex');
const pathOf = async root => join(await recordingCache(root, 'dialogue-review'), 'suggestions.json');
const reject = message => { throw new HttpError(409, message); };
const compact = text => text.trim().replace(/\s+/g,' ');

export function resolveReview(report, cuts) {
  if (!Array.isArray(cuts) || cuts.length < 1 || cuts.length > 100) reject('Suggest between 1 and 100 cuts.');
  const words = report.lines.flatMap(l => l.words);
  const indices = new Map(words.map((word,i) => [word.id,i]));
  const rows = cuts.map(cut => {
    if (!cut || typeof cut !== 'object') reject('Give each suggestion word IDs, the quote and a reason.');
    const { from, through, text, reason } = cut;
    const first = indices.get(from), last = indices.get(through);
    if (first === undefined || last === undefined || first > last) reject('Choose word IDs in the order they appear in the current transcript.');
    const quote = compact(words.slice(first,last+1).map(w => w.text).join(' '));
    if (typeof text !== 'string' || !quote || compact(text) !== quote) reject('A quote changed. Read the timeline dialogue again.');
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 240) reject('Give a short reason for each suggestion.');
    return {first,last,reason:compact(reason)};
  }).sort((a,b) => a.first-b.first);
  if (rows.some((row,i) => i && row.first <= rows[i-1].last)) reject('Combine overlapping suggestions before sending them.');
  return rows;
}

export async function suggestCuts(root, {revision,cuts}, options = {}) {
  const film = await library('film');
  const current = await film.readProjectFilm(root);
  if (!current.value || revision !== current.rev) reject('The film changed. Read the timeline dialogue again.');
  const report = await timelineDialogue(root, {...options,current});
  const rows = resolveReview(report,cuts);
  if ((await film.readProjectFilm(root)).rev !== revision) reject('The film changed during review. Read the timeline dialogue again.');
  options.signal?.throwIfAborted();
  await writeAtomic(await pathOf(root), JSON.stringify({revision,key:identity(report),cuts}));
  return { revision, suggested:rows.length, applied:false, review:'Open Transcript, then Read timeline to review the cuts. This replaces the previous suggestions for this project.' };
}

export async function reviewedDialogue(root, options) {
  const saved = await pathOf(root).then(readCache).catch(() => null);
  // Suggestions are keyed to the full report, including measured cut handles.
  const report = await timelineDialogue(root, saved?.key ? { ...options, wordsOnly: false } : options);
  if (saved?.key && saved.key !== identity(report)) report.outdatedSuggestions = true;
  if (saved?.key === identity(report)) {
    try { report.suggestions = resolveReview(report,saved.cuts); }
    catch { /* A damaged or old suggestion file never disables manual editing. */ }
  }
  return report;
}


// Opening a project must neither run speech recognition nor create a cache.
// This count is a hint only. Reading and applying the cuts revalidates the full map.
export async function suggestionSummary(root) {
  try {
    let path = root;
    for (const part of ['.promptcut','cache','recordings','dialogue-review']) {
      path = join(path,part);
      if (!(await lstat(path)).isDirectory()) return null;
    }
    const file = join(path,'suggestions.json');
    const info = await lstat(file);
    if (!info.isFile() || info.size > 2 * 1024 * 1024) return null;
    const saved = await readCache(file);
    if (typeof saved?.revision !== 'string' || !Array.isArray(saved.cuts) || !saved.cuts.length || saved.cuts.length > 100) return null;
    return { revision:saved.revision, count:saved.cuts.length };
  } catch { return null; }
}
