import { createHash } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { HttpError, inside, library, writeAtomic } from 'promptcut/plugin-server';
import { sequenceWarnings } from 'promptcut/kernel/sequence-warnings';
import { balanceCaptions } from 'promptcut/kernel/balance-captions';
import { readVtt, writeVtt } from 'promptcut/kernel/webvtt';
import { recordingCache, recordingIdentity } from './recordings.mjs';
import { assemble, selectionFiles } from './assemble.mjs';
import { allFiles, directFile, layCutaways, splitCutaways } from './cutaways.mjs';
import { checkInventory, coverageOf, draftLines, parseInventory } from './coverage.mjs';

function requireBlank(current) {
  if (current.text.trim() && (!current.value || current.problems.length || current.value.tracks.length))
    throw new HttpError(409, 'This film already has tracks or could not be read. Make a draft without --apply and edit the current timeline directly.');
}

/** Assemble the agent's own selections. By default only the private assembly file is written.
 * With --apply, only start a blank film, against the revision and original media we read.
 * A selection may carry one `cutaway: { file, start, end, offset? }` (cutaways.mjs): a muted project video or still photo laid over
 * part of it, on a track above the main picture. The answer then has `cutaways`, each as placed.
 * An optional `inventory: [{ file, reason? }]` names the files considered (coverage.mjs); the answer carries `coverage`. Without it nothing changes. */
export async function firstCut(root, { apply = false, inventory: inventoryInput, ...input } = {}, options = {}) {
  if (typeof apply !== 'boolean') throw new HttpError(400, 'Use true or false for apply.');
  const inventory = parseInventory(inventoryInput);
  const { selections: withoutCutaways, cutaways } = splitCutaways(input.selections);
  const selections = withoutCutaways;
  const clean = Array.isArray(selections) ? selections.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const { expect, ...rest } = item;
    if (expect !== undefined && (typeof expect !== 'string' || !expect.trim()))
      throw new HttpError(400, 'Use a non-empty quote for expect.');
    if (expect !== undefined && item.words === undefined)
      throw new HttpError(400, 'expect checks the words of a words: [first, last] selection; a start and end selection has no quote to check.');
    return rest;
  }) : selections;
  const files = allFiles(selectionFiles({ ...input, selections: clean }), cutaways);
  for (const file of new Set(cutaways.map((c) => c.file))) await directFile(root, file);
  if (inventory) await checkInventory(root, inventory, options.signal);
  const { signal, onCommit, onHistory } = options;
  const film = await library('film');
  const current = await film.readProjectFilm(root);
  if (apply) requireBlank(current);
  signal?.throwIfAborted();
  const signature = async () => {
    const keys = [];
    for (const file of files) {
      signal?.throwIfAborted();
      keys.push((await recordingIdentity(root, file)).key);
    }
    return keys.join('\n');
  };
  const before = await signature();
  const draft = await assemble(root, { ...input, selections: clean }, options);
  if (cutaways.length) {
    const laid = await layCutaways(root, film, draft, cutaways, { signal });
    draft.html = laid.html;
    draft.cutaways = laid.cutaways;
    if (laid.cutaways.some(c => c.voice)) draft.warnings = draft.warnings.filter(w => w.code !== 'no-picture');
    draft.warnings.push(...laid.warnings);
  }
  for (const [i, { expect }] of selections.entries()) {
    if (expect !== undefined && expect !== draft.clips[i].text)
      throw new HttpError(409, 'The words in selection ' + (i+1) + ' do not match the requested quote. Read the current source transcript.');
  }
  if (draft.caption) {
    const vtt = readVtt(draft.caption.text);
    const changes = draft.clips.filter((c,i) => i && c.file !== draft.clips[i-1].file).map(c => Math.round(c.start*1000));
    draft.caption = { ...draft.caption, text: writeVtt({ ...vtt, cues: balanceCaptions(vtt.cues, undefined, changes) }) };
  }
  const { clips, duration, warnings, caption, html } = draft;
  for (const clip of clips) if (!clip.picture && !draft.cutaways?.some(c => c.voice && c.selection === clip.selection)) warnings.push({code:'audio-only',clip:clip.id,
    message:'Sound only at ' + clip.start + '–' + clip.end + 's. Supply a picture for this interval.'});
  const covers = new Map(draft.cutaways?.map(c => [c.selection, c]));
  const checks = sequenceWarnings(clips.map(c => {
    const shot = covers.get(c.selection);
    return { file:c.file, start:Math.round(c.in*1000), end:Math.round(c.out*1000), picture:c.picture, text:c.text,
      cutaway:shot && { start:Math.round(shot.in*1000), end:Math.round(shot.out*1000), offset:Math.round(shot.offset*1000), inset:shot.inset } };
  }));
  const details = { duration, clips, ...(draft.cutaways ? { cutaways: draft.cutaways } : {}), warnings: [...warnings, ...checks],
    ...(inventory ? { coverage: coverageOf(draftLines(draft), inventory) } : {}) };
  signal?.throwIfAborted();
  if (before !== await signature()) throw new HttpError(409,'Source media changed during assembly. Check the recordings again.');
  if (!apply) {
    const body = JSON.stringify(draft);
    const folder = await recordingCache(root, createHash('sha256').update(body).digest('hex').slice(0,24));
    const path = join(folder, 'assembly.json');
    signal?.throwIfAborted();
    await writeAtomic(path, body);
    return { applied: false, draft: relative(root,path).replaceAll('\\','/'), ...details };
  }
  const parsed = film.readFilmFile(html);
  if (!parsed.value || parsed.problems.length) throw new HttpError(409, 'The draft could not be read back.');
  let wrote;
  try {
    if (caption) {
      const path = inside(root, caption.path);
      await mkdir(dirname(path), {recursive:true});
      signal?.throwIfAborted();
      await writeFile(path, caption.text, {flag:'wx'});
      wrote = path;
    }
    const change = await film.changeProjectFilm(root, (_, latest) => {
      signal?.throwIfAborted();
      if (latest.rev !== current.rev) throw new HttpError(409, 'The film changed while assembling. Check it before trying again.');
      requireBlank(latest);
      onCommit?.();
      return {value:parsed.value};
    });
    wrote = undefined;
    onHistory?.({before:change.current, after:{text:change.text, rev:change.rev}});
    return { applied: true, revision: change.rev, captions: caption?.path, ...details };
  } catch (error) {
    if (wrote && await readFile(wrote,'utf8').catch(() => null) === caption.text) {
      const latest = await film.readProjectFilm(root).catch(() => null);
      if (latest && !latest.text.includes(caption.path)) await unlink(wrote).catch(() => {});
    }
    throw error;
  }
}
