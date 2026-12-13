/* node scripts/chat-load-bench.mjs [dir]: 500 turns of ~50 KB; the main thread's longest stall and the whole load, loadChat vs loadChatAsync (cold and warm) */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { forgetLoadedChats, loadChat, loadChatAsync, saveSessions, saveTurn } from '../src/chat-store.mjs';

const dir = mkdtempSync(join(process.argv[2] ?? tmpdir(), 'chat-bench-'));
const filler = 'x'.repeat(48 * 1024);
saveSessions(dir, { sessions: [{ id: 's1', createdAt: 'x' }], last: 's1' });
for (let i = 0; i < 500; i++) saveTurn(dir, { turn: { id: `local:t${i}`, createdAt: new Date(1e12 + i * 1000).toISOString(), sessionId: 's1' }, items: [{ kind: 'text', text: filler }] });

async function measure(label, fn) {
  /* a ticker on each turn of the event loop: the longest gap between ticks is the longest the main thread was held */
  let last = performance.now(), worst = 0, run = true;
  const tick = () => { const t = performance.now(); worst = Math.max(worst, t - last); last = t; if (run) setImmediate(tick); };
  setImmediate(tick);
  const t0 = performance.now();
  const out = await fn();
  const total = performance.now() - t0;
  run = false;
  worst = Math.max(worst, performance.now() - last);
  if (label.includes('(sync)')) worst = total; /* a sync call holds the thread for all of it */
  console.log(`${label.padEnd(22)} total ${total.toFixed(1).padStart(7)} ms   longest stall ${worst.toFixed(1).padStart(7)} ms   turns ${out.turns.length}`);
}
for (let round = 0; round < 5; round++) {
  await measure('loadChat (sync)', async () => loadChat(dir));
  forgetLoadedChats();
  await measure('loadChatAsync cold', () => loadChatAsync(dir));
  await measure('loadChatAsync warm', () => loadChatAsync(dir));
}
forgetLoadedChats();
rmSync(dir, { recursive: true, force: true });
