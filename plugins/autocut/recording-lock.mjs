import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export async function processStart(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;
  try {
    const { stdout } = await exec('/bin/ps', ['-p', String(pid), '-o', 'lstart=', '-o', 'state='], {
      timeout: 3000, env: { ...process.env, LC_ALL: 'C' },
    });
    const fields = stdout.trim().split(/\s+/);
    if (!fields.length || fields.pop()?.startsWith('Z')) return null;
    return fields.join(' ') || null;
  } catch (error) {
    if (error.code === 1) return null;
    throw error;
  }
}

let thisStart;

/** Publish a lock directory containing a unique owner file in one rename. */
export async function withRecordingLock(media, signal, run, onWait = () => {}) {
  signal?.throwIfAborted();
  const lock = join(media.dir, 'index.lock');
  const staged = await mkdtemp(join(media.dir, '.lock-owner-'));
  let held = false, waiting = false;
  try {
    const start = await (thisStart ??= processStart(process.pid));
    if (!start) throw new Error('Could not verify the recording indexer process.');
    const owner = `${basename(staged)}.json`;
    await writeFile(join(staged, owner), JSON.stringify({ pid: process.pid, start }), { flag: 'wx' });
    for (;;) {
      signal?.throwIfAborted();
      try {
        await rename(staged, lock);
        held = true;
        try {
          signal?.throwIfAborted();
          return await run();
        } finally {
          await unlink(join(lock, owner));
          await rmdir(lock).catch((error) => { if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error; });
        }
      } catch (error) {
        if (held || !['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
      }
      const owners = await readdir(lock).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return [];
      });
      if (!owners.length) continue;
      if (owners.length !== 1 || !/^\.lock-owner-[a-z0-9]{6}\.json$/i.test(owners[0]))
        throw new Error('The recording index lock has an invalid owner.');
      const marker = join(lock, owners[0]);
      const current = await readFile(marker, 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (current === null) continue;
      const existing = JSON.parse(current);
      if (!existing?.start || await processStart(existing.pid) !== existing.start) {
        // Only the contender that removes this exact owner may remove its now-empty directory.
        const removed = await unlink(marker).then(() => true, (error) => {
          if (error.code !== 'ENOENT') throw error;
          return false;
        });
        if (removed) await rmdir(lock).catch((error) => { if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error; });
        continue;
      }
      if (!waiting) { onWait(); waiting = true; }
      await delay(300, undefined, { signal });
    }
  } finally {
    if (!held) await rm(staged, { recursive: true, force: true });
  }
}
