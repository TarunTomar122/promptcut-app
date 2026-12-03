import { constants } from 'node:fs';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { inside, readable } from 'promptcut/plugin-server';

export const SOURCE_SUFFIX = '.source.json';

// The film only references files after every asset and sidecar has been installed.
export async function publishBrollAssets(root, pending, commit) {
  if (!pending.length) return commit();
  const installed = [];
  try {
    for (const { folder, path } of pending) {
      for (const rel of [path + SOURCE_SUFFIX, path]) {
        const source = readable(folder, rel);
        const destination = inside(root, rel);
        await mkdir(dirname(destination), { recursive: true });
        await copyFile(source, destination, constants.COPYFILE_EXCL);
        installed.push(destination);
      }
    }
    return await commit();
  } catch (error) {
    const cleanup = await Promise.allSettled(installed.reverse().map((file) => rm(file, { force: true })));
    if (cleanup.some(({ status }) => status === 'rejected')) {
      throw new Error('Could not remove some staged B-roll files after the edit failed.', { cause: error });
    }
    throw error;
  }
}
