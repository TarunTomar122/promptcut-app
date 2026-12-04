/**
 * The records of where the person's files came from (`<file>.source.json`, beside each file of Saved: its title, its
 * maker, its licence, a piece of music's mood and length), read as the Library page shows them: a few at a time, each
 * once.
 */
import React from 'react';
import type { SourceRecord } from './app-library';

const read = new Map<string, SourceRecord | null>();
const pending = new Map<string, Promise<void>>();
let active = 0;
const waiting: (() => void)[] = [];
const next = () => { if (active < 6 && waiting.length) { active += 1; waiting.shift()!(); } };

function readRecord(path: string): Promise<void> {
  const known = pending.get(path);
  if (known) return known;
  const run = new Promise<void>((go) => { waiting.push(go); next(); }).then(async () => {
    try {
      const response = await fetch(`/api/saved/file?path=${encodeURIComponent(`${path}.source.json`)}`, { cache: 'no-store' });
      read.set(path, response.ok ? await response.json() as SourceRecord : null);
    } catch {
      read.set(path, null);
    } finally {
      active -= 1;
      next();
    }
  });
  pending.set(path, run);
  return run;
}

/** The records of `paths` (files of Saved by their `saved/` paths) read so far: those without one are not in it. */
export function useSourceRecords(paths: readonly string[]): ReadonlyMap<string, SourceRecord> {
  const [, redraw] = React.useReducer((n: number) => n + 1, 0);
  const key = paths.join('\n');
  React.useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /* drawn again a little after records come in, not after each one */
    const soon = () => { if (live) timer ??= setTimeout(() => { timer = undefined; if (live) redraw(); }, 90); };
    for (const path of paths) if (!read.has(path)) void readRecord(path).then(soon);
    return () => { live = false; clearTimeout(timer); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return React.useMemo(() => {
    const out = new Map<string, SourceRecord>();
    for (const path of paths) { const record = read.get(path); if (record) out.set(path, record); }
    return out;
  }, [key, read.size]); // eslint-disable-line react-hooks/exhaustive-deps
}
