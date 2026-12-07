import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pluginsDir } from '../../src/plugins-dir.mjs';

const real = pluginsDir();
/** a plugins folder with these plugins (their real manifests, test server code) */
function pluginsWith(code) {
  const dir = mkdtempSync(join(tmpdir(), 'plugins-'));
  for (const [id, text] of Object.entries(code)) {
    mkdirSync(join(dir, id));
    for (const file of ['plugin.json', 'package.json']) cpSync(join(real, id, file), join(dir, id, file));
    writeFileSync(join(dir, id, 'server.mjs'), text);
  }
  return dir;
}

/* two plugins on from the start (film, then cut): film's busy check throws */
test('a plugin that is busy wins over one that could not say; that one alone is unknown', async () => {
  const home = mkdtempSync(join(tmpdir(), 'home-'));
  const busy = { film: 'export const busy = () => { throw new Error("no"); };', cut: 'export const busy = () => (process.env.CUT_BUSY ? { error: "exporting" } : null);' };
  process.env.PROMPTCUT_PLUGINS = pluginsWith(busy);
  const { busyInPlugins } = await import('./plugin-hooks.mjs');
  process.env.CUT_BUSY = '1';
  assert.deepEqual(await busyInPlugins(undefined, home), { error: 'exporting', code: 'busy' });
  delete process.env.CUT_BUSY;
  assert.deepEqual(await busyInPlugins(undefined, home), { error: 'a plugin could not say whether it is busy', code: 'unknown' });
});
