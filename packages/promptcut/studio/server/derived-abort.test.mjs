import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { frame } from './derived.mjs';
import { TOOL_DIR } from './projects.mjs';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

/** The ffmpeg runs reading this file (its path is in their arguments). */
function runsOn(path) {
  try { return execFileSync('pgrep', ['-f', path], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length; } catch { return 0; }
}

test('a frame no longer wanted stops its ffmpeg, leaves its queue and keeps nothing; the next frame is cut as before', { timeout: 120_000, skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'pc-frame-abort-'));
  try {
    /* a frame deep in one long group of pictures: every frame before it is decoded first, which takes a while */
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=40', '-g', '1200', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(root, 'long.mp4')]);
    const abs = join(root, 'long.mp4');
    const frames = join(root, TOOL_DIR, 'cache', 'frames');

    /* asked for and let go of at once: never begun */
    const before = new AbortController();
    before.abort();
    await assert.rejects(frame(root, 'long.mp4', 39_000, 320, null, before.signal), (e) => e.status === 499);

    /* more asked for than run at once (some wait their turn), all let go of while they run or wait */
    const asks = Array.from({ length: 8 }, (_, i) => {
      const gone = new AbortController();
      return { gone, done: frame(root, 'long.mp4', 38_000 + i * 100, 320, null, gone.signal).then(() => 'made', (e) => e.status) };
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.ok(runsOn(abs) > 0, 'ffmpeg is cutting the frames');
    const started = Date.now();
    for (const ask of asks) ask.gone.abort();
    assert.deepEqual(await Promise.all(asks.map((ask) => ask.done)), Array(8).fill(499));
    assert.ok(Date.now() - started < 1500, 'they end at once, not when their frames would have been cut');
    for (let i = 0; i < 20 && runsOn(abs) > 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(runsOn(abs), 0, 'no ffmpeg is left running');
    assert.deepEqual(existsSync(frames) ? await readdir(frames) : [], [], 'nothing is kept of them');

    /* One timeline leaving must not cancel a second view of the same thumbnail. */
    const first = new AbortController();
    const read = (signal) => frame(root, 'long.mp4', 35_000, 320, null, signal);
    const leaving = read(first.signal).then(() => 'made', (e) => e.status);
    const remaining = Promise.all([read(), read(new AbortController().signal)]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(runsOn(abs), 1, 'the three readers share a single ffmpeg process');
    first.abort();
    assert.equal(await leaving, 499);
    const [a, b] = await remaining;
    assert.deepEqual(a, b);
    assert.equal(a[0], 0xff);
    assert.equal((await readdir(frames)).length, 1);

    /* the slots are free again: a frame asked for and waited on is cut and kept */
    const bytes = await frame(root, 'long.mp4', 1000, 320, null, new AbortController().signal);
    assert.equal(bytes[0], 0xff);
    assert.equal(bytes[1], 0xd8);
    assert.equal((await readdir(frames)).length, 2);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
