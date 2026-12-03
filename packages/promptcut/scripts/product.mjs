#!/usr/bin/env node
// @ts-check
/**
 * product.json configures desktop updates. The checkout and npm pack configurations both leave the feed empty.
 *
 *   node scripts/product.mjs official   (prepack) keeps product.json aside and writes the official one in its place
 *   node scripts/product.mjs restore    (postpack) puts the kept product.json back
 */
import { copyFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PRODUCT = join(ROOT, 'product.json');
const OFFICIAL = join(ROOT, 'product.official.json');
/* .dev/ is git-ignored and not in the package */
const KEPT = join(ROOT, '.dev', 'product.json.kept');

const step = process.argv[2];
if (step === 'official') {
  mkdirSync(join(ROOT, '.dev'), { recursive: true });
  /* a pack that stopped half-way left the checkout's own file aside: keep that one, not the official copy */
  if (!existsSync(KEPT)) copyFileSync(PRODUCT, KEPT);
  copyFileSync(OFFICIAL, PRODUCT);
  copyFileSync(join(ROOT, "../../LICENSE"), join(ROOT, "LICENSE"));

} else if (step === 'restore') {
  if (existsSync(KEPT)) renameSync(KEPT, PRODUCT);
} else {
  console.error('Usage: node scripts/product.mjs official | restore');
  process.exit(2);
}
