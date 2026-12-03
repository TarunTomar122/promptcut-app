// @ts-check
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { studioHomeDir } from './locations.mjs';

/** A readable directory for CLI output, independent of the package's internal installation path. @param {string} directory */
export function runtimeDirectory(directory) {
  if (!/(?:^|[/\\])promptcut(?:[/\\-]|$)/i.test(directory)) return directory;
  const cache = join(studioHomeDir(), 'cache', 'runtime-files');
  const alias = join(cache, createHash('sha256').update(directory).digest('hex').slice(0, 16));
  try {
    mkdirSync(cache, { recursive: true });
    try { symlinkSync(directory, alias, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error) { if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error; }
    return realpathSync(alias) === realpathSync(directory) ? alias : null;
  } catch {
    return null;
  }
}
