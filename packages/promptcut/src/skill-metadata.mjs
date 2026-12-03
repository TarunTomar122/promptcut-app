// @ts-check
import { LEGACY_METADATA } from './brand-compat.mjs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const SKILL_METADATA = 'promptcut.json';

/** Read older skill folders as well as the current format. @param {string} folder */
export function skillMetadataFile(folder) {
  const current = join(folder, SKILL_METADATA);
  return existsSync(current) ? current : join(folder, LEGACY_METADATA);
}
