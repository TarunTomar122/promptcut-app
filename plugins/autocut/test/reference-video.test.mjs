import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { referenceVideo } from '../actions.mjs';
import { CACHE } from '../like-video/reference.mjs';

test('a reference can be inspected without creating an edit or interpreting the site metadata', async t => {
  const root = await mkdtemp(join(tmpdir(), 'reference-only-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const film = '<section>previous work</section>';
  await writeFile(join(root, 'film.html'), film);
  for (const url of ['user:pw', 'file:///etc', 'http://127.0.0.1/a', 'http://work.local/film', 'https://user:pw@example.com/x']) {
    const result = await referenceVideo({ url }, { project: root });
    assert.equal(result.ok, false);
    assert.ok(result.usage);
    assert.doesNotMatch(result.lines.join(' '), /user:pw/);
  }
  assert.deepEqual(await readdir(root), ['film.html']);
  for (const duration of [20, 2300]) {
    const url = 'https://example.com/watch?v=' + duration;
    const key = createHash('sha1').update(url).digest('hex').slice(0, 12);
    const dir = join(root, CACHE, key);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'ref.mp4'), 'cached');
    await writeFile(join(dir, 'ref.info.json'), JSON.stringify({ title: 'untrusted words', duration }));
    const result = await referenceVideo({ url }, { project: root });
    assert.equal(result.ok, true);
    assert.deepEqual(result.data, { file: CACHE + '/' + key + '/ref.mp4', sourceSeconds: duration, ...(duration > 1200 ? { excerptSeconds: 600 } : {}) });
  }
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), film);
  assert.deepEqual(await readdir(join(root, '.promptcut')), ['cache']);
});
