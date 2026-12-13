import { HttpError, readJson } from 'promptcut/plugin-server';
import { clipKind } from 'promptcut/kernel/media-kind';
import { rushesSpeech } from './rushes-speech.mjs';

// Source time, never timeline time. Leave a little room to hear consonants, bounded by
// the surrounding words. The original remains trimmable on the timeline.
function excerpt(words, first, last, duration) {
  const start = words[first].start;
  const end = words[last].end;
  const left = first ? Math.min(start, (start + words[first - 1].end) / 2) : 0;
  const right = words[last + 1] ? Math.min(duration, Math.max(end, (end + words[last + 1].start) / 2)) : duration;
  return {
    start: Math.max(0, Math.round((words[first].cutBefore ?? Math.max(left, start - .12)) * 1000)),
    end: Math.round((words[last].cutAfter ?? Math.min(right, end + .15)) * 1000),
    text: words.slice(first, last + 1).map(w => w.word).join(' '),
  };
}

export function passages({ files, takes }) {
  const entries = files.map(({ file, status, words, duration }) => {
    let first = 0;
    const lines = [];
    for (const [i, word] of words.entries()) {
      const next = words[i + 1];
      if (next && next.start - word.end < .7 && i - first < 29 && !/[.!?。！？]["’”')]*$/.test(word.word)) continue;
      const row = excerpt(words, first, i, duration);
      if (row.end > row.start) {
        // Expose the same excerpt handles for a script that starts inside this line.
        const timed = words.slice(first, i + 1).map((_, k) => excerpt(words, first + k, first + k, duration));
        lines.push({ ...row, words: timed });
      }
      first = i + 1;
    }
    return { file, status, lines };
  });
  const byPath = new Map(files.map(f => [f.file, f]));
  const groups = takes.map(({ confidence, alternatives }) => ({
    confidence,
    lines: alternatives.map(a => {
      const f = byPath.get(a.file);
      return { file: a.file, ...excerpt(f.words, a.words[0], a.words[1], f.duration) };
    }).filter(line => line.end > line.start),
  })).filter(g => g.lines.length > 1);
  return { files: entries, groups };
}

// Stream progress on this request only. Closing the dialog disconnects it and stops
// speech recognition. Nothing is queued and no edit is made.
export async function reviewLines(root, req, res) {
  const { timeline, files, levels, wordsOnly } = await readJson(req, 1 << 20) ?? {};
  if (levels === true && (timeline != null || files != null)) throw new HttpError(400, 'Measure the timeline separately.');
  if (timeline === true && files != null) throw new HttpError(400, 'Choose the timeline or the recordings.');
  if (levels !== true && timeline !== true && (!Array.isArray(files) || !files.length || files.length > 200 || new Set(files).size !== files.length ||
      files.some(f => typeof f !== 'string' || !f || f.length > 4096 || f.includes('\0') || !['video', 'sound'].includes(clipKind(f)))))
    throw new HttpError(400, 'Choose up to 200 video or audio recordings from the project.');
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (res.destroyed) return;
  res.once('close', stop);
  res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
  const send = event => { if (!controller.signal.aborted) res.write(JSON.stringify(event) + '\n'); };
  try {
    const options = {
      signal: controller.signal,
      progress: ({ status, message }) => send({ progress: { file: status, message } }),
    };
    if (levels === true) {
      const { reviewLevels } = await import('./review-levels.mjs');
      send({ result: await reviewLevels(root, options) });
    } else if (timeline === true) {
      const { reviewedDialogue } = await import('./dialogue-review.mjs');
      const report = await reviewedDialogue(root, { ...options, wordsOnly: wordsOnly === true });
      send({ result: report });
    } else {
      send({ result: passages(await rushesSpeech(root, files, options)) });
    }
  } catch {
    send({ error: levels === true ? 'Couldn’t measure the voices. Check your media and try again.' : 'Couldn’t read the recordings. Check the files and try again.' });
  } finally {
    res.off('close', stop);
    if (!res.destroyed) res.end();
  }
}
