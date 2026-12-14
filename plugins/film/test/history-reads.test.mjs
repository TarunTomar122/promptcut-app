import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, utimesSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/* history status runs the kernel's history with the plugins on: they are read from a home of the test's own */
const home = mkdtempSync(join(tmpdir(), 'pc-history-reads-home-'));
process.env.HOME = home;
process.env.TMPDIR = home;

const { filmSnapshot, heldSnapshot } = await import('../server/snapshot.mjs');
const { history } = await import('../history.mjs');
const kernel = await import('../../../packages/promptcut/studio/server/history.mjs');

const clip = (/** @type {number} */ i, at = i * 2) => `  <video id="c${i}" src="a${i % 3}.mp4#t=0,2"${at ? ` at="${at}"` : ''} muted></video>`;
const film = (/** @type {string[]} */ clips) => `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=640, height=360">
</head>
<body>
<section>
${clips.join('\n')}
</section>
</body>
</html>
`;
const base = film([0, 1, 2, 3].map((i) => clip(i)));
const OTHER = film([clip(9)]);
/* whatever filmSnapshot holds now is let go: it holds this one instead */
const forget = () => filmSnapshot(OTHER);

test('heldSnapshot gives only the view held for exactly that text, never parses, never replaces it', () => {
  forget();
  assert.equal(heldSnapshot(base), null, 'not read yet');
  const view = filmSnapshot(base);
  assert.equal(heldSnapshot(base), view);
  assert.equal(heldSnapshot(base.replace('at="2"', 'at="3"')), null, 'one character differs: not the same film');
  assert.equal(heldSnapshot(OTHER), null);
  assert.equal(heldSnapshot(base), view, 'asking for another text let nothing go');
  assert.ok(Object.isFrozen(view.doc));
});

const SUMMARY_CASES = {
  'a clip moved': [base, base.replace('at="2"', 'at="3"'), ['film.html']],
  'a clip added': [base, film([0, 1, 2, 3, 4].map((i) => clip(i))), ['film.html']],
  'a clip removed': [base, film([0, 1, 3].map((i) => clip(i))), ['film.html']],
  'a clip file changed, film.html the same': [base, base, ['a1.mp4']],
  'a page file changed, film.html the same': [base, base, ['lib/look.css']],
  'no film before': ['', base, ['film.html']],
  'film gone': [base, '', ['film.html']],
  'film that does not read': [base, '<!doctype html><html><body><script>1</script></body></html>', ['film.html']],
};

test('history summary says the same whether the film was read already or not', async () => {
  for (const [name, [was, now, paths]] of Object.entries(SUMMARY_CASES)) {
    const ask = async () => {
      const links = [];
      const said = await history.summary({ before: async () => was || null, after: async () => now || null, paths,
        link: (/** @type {string} */ path, /** @type {string} */ to) => links.push([path, to]) });
      const plain = await history.summary({ before: async () => was || null, after: async () => now || null, paths });
      return { said, plain, links };
    };
    forget();
    const fresh = await ask();
    if (now) filmSnapshot(now);
    const afterHeld = await ask();
    if (was) filmSnapshot(was);
    const beforeHeld = await ask();
    assert.deepEqual(afterHeld, fresh, `${name}: after held`);
    assert.deepEqual(beforeHeld, fresh, `${name}: before held`);
  }
  forget();
  const moved = await history.summary({ before: async () => base, after: async () => SUMMARY_CASES['a clip moved'][1], paths: ['film.html'] });
  assert.equal(moved?.scenes.edited, 1);
  const fileOnly = await history.summary({ before: async () => base, after: async () => base, paths: ['a1.mp4'] });
  assert.equal(fileOnly?.scenes.edited, 1, 'the clip whose file changed is edited');
});

test('status follows the folder: edits from outside, put back, written meanwhile, asked at once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-history-reads-'));
  try {
    for (const i of [0, 1, 2]) writeFileSync(join(root, `a${i}.mp4`), `video ${i}`);
    writeFileSync(join(root, 'film.html'), base);
    await kernel.saveVersion(root, { message: 'base' });
    assert.equal((await kernel.status(root)).changes, null, 'saved: nothing changed');

    /* an edit from outside, with the size and time of the file as they were */
    const file = join(root, 'film.html');
    const { atime, mtime } = statSync(file);
    const moved = base.replace('at="2"', 'at="4"');
    assert.equal(moved.length, base.length);
    writeFileSync(file, moved);
    utimesSync(file, atime, mtime);
    let st = await kernel.status(root);
    assert.equal(st.changes?.count, 1);
    assert.deepEqual(st.changes?.summary.scenes, { added: 0, removed: 0, edited: 1 });

    /* another edit right after: a clip added */
    writeFileSync(file, film([0, 1, 2, 3, 4].map((i) => clip(i))));
    st = await kernel.status(root);
    assert.deepEqual(st.changes?.summary.scenes, { added: 1, removed: 0, edited: 0 });

    /* put back as the version has it: nothing changed */
    writeFileSync(file, base);
    assert.equal((await kernel.status(root)).changes, null);

    /* only a clip's file changed */
    writeFileSync(join(root, 'a1.mp4'), 'video 1 again');
    st = await kernel.status(root);
    assert.deepEqual(st.changes?.summary.scenes, { added: 0, removed: 0, edited: 1 }, 'c1 uses a1.mp4');
    writeFileSync(join(root, 'a1.mp4'), 'video 1');

    /* asked at once, with a write between: each answer is the folder as it was when that one ran (queued) */
    const first = kernel.status(root);
    writeFileSync(file, moved);
    const [a, b] = await Promise.all([first, kernel.status(root)]);
    assert.deepEqual(a, b);
    assert.deepEqual(b.changes?.summary.scenes, { added: 0, removed: 0, edited: 1 });

    /* saved, then the version before it checked out: the film is the version's again */
    await kernel.saveVersion(root, { message: 'moved' });
    assert.equal((await kernel.status(root)).changes, null);
    const { versions } = await kernel.log(root, { limit: 5 });
    await kernel.checkoutVersion(root, versions[1].commit);
    assert.equal(readFileSync(file, 'utf8'), base);
    assert.equal((await kernel.status(root)).changes, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.after(() => rmSync(home, { recursive: true, force: true }));
