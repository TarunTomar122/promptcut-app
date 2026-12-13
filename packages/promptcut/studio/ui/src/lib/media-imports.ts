/** A missing reply does not tell us whether the server wrote a file. Don't offer to create a second copy. */
export class ImportUnconfirmed extends Error {}

type Request = {
  source: File | string;
  name: string;
  into: string;
  folder?: boolean;
  link?: boolean;
  send: (progress: (ratio: number) => void) => Promise<string | undefined>;
};

type Entry = Request & {
  id: string;
  state: 'queued' | 'running' | 'failed' | 'landed';
  ratio: number;
  landed?: string;
  error?: string;
  unconfirmed?: boolean;
};

/** One queue per project window, outside the drawer tabs. Each request owns just one file,
 * so a failure never drops later picks or requires re-sending the successful ones. */
export function createMediaImports(onSettled?: () => void) {
  let entries: Entry[] = [];
  const listeners = new Set<() => void>();
  let serial = 0;
  const publish = (next: Entry[]) => {
    entries = next;
    for (const notify of listeners) notify();
  };
  const patch = (id: string, change: Partial<Entry>) =>
    publish(entries.map(e => e.id === id ? { ...e, ...change } : e));

  let busy = false;
  async function drain() {
    if (busy) return;
    busy = true;
    let refresh = false;
    try {
      for (;;) {
        const next = entries.find(e => e.state === 'queued');
        if (!next) return;
        const { id, send } = next;
        patch(id, { state: 'running' });
        try {
          const landed = await send(ratio => patch(id, { ratio: Math.min(0.99, ratio) }));
          if (!landed) throw new ImportUnconfirmed();
          refresh = true;
          if (listeners.size) patch(id, { state: 'landed', landed, ratio: 1 });
          else publish(entries.filter(e => e.id !== id));
        } catch (error) {
          if (error instanceof ImportUnconfirmed) refresh = true;
          patch(id, { state: 'failed', error: error instanceof Error ? error.message : '', unconfirmed: error instanceof ImportUnconfirmed });
        }
      }
    } finally {
      busy = false;
      // One refresh after the batch, including a missing reply that might have written a file.
      if (refresh) onSettled?.();
    }
  }

  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    snapshot: () => entries,
    add(requests: Request[]) {
      const next = entries.slice();
      for (const item of requests) {
        // File names alone aren't identities. Two cameras may produce the same file name.
        if (next.some(e => (e.state === 'queued' || e.state === 'running') && e.source === item.source
            && e.into === item.into && e.link === item.link)) continue;
        next.push({ ...item, state: 'queued', id: 'import-' + ++serial, ratio: -1 });
      }
      if (next.length === entries.length) return;
      publish(next);
      void drain();
    },
    retry(id: string) {
      if (!entries.some(e => e.id === id && e.state === 'failed' && !e.unconfirmed)) return;
      patch(id, { state: 'queued', ratio: -1, error: undefined });
      void drain();
    },
    remove(ids: Set<string>) {
      const keep = entries.filter(e => e.state === 'running' || !ids.has(e.id));
      if (keep.length !== entries.length) publish(keep);
    },
  };
}

export type MediaImports = ReturnType<typeof createMediaImports>;

export type ImportProgress = (file: number, ratio: number, landed?: string) => void;

/** Preserve the destination from the drop, even after the user navigates to another folder. */
export function fileImports(files: File[], into: string, destination: string,
  onImport: (files: File[], folder: string, onProgress: ImportProgress) => Promise<unknown>): Request[] {
  return files.map(file => ({
    source: file, name: file.name, into,
    async send(progress) {
      let landed: string | undefined;
      await onImport([file], destination, (_, ratio, path) => {
        if (path) landed = path;
        else if (ratio < 1) progress(ratio);
      });
      return landed;
    },
  }));
}
