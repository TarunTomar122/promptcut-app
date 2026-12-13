import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chatDir, forgetLoadedChats, loadChat, loadChatAsync, saveSessions, saveTurn } from './chat-store.mjs';

const turn = (id, createdAt, items = [{ kind: 'text', text: id }]) => ({ turn: { id, createdAt, sessionId: 's1' }, items });
const fresh = () => { forgetLoadedChats(); return mkdtempSync(join(tmpdir(), 'chat-load-')); };

test('loadChatAsync gives what loadChat gives: every turn, sessions, same order (ties by id)', async () => {
  const dir = fresh();
  try {
    assert.deepEqual(await loadChatAsync(dir), loadChat(dir));
    saveSessions(dir, { sessions: [{ id: 's1', createdAt: 'x' }, { id: 's2', createdAt: 'y' }], last: 's2', planFirst: 'always' });
    for (let i = 0; i < 40; i++) saveTurn(dir, turn(`local:t${String(39 - i).padStart(2, '0')}`, i % 3 ? `2026-10-07T00:00:${String(i % 7).padStart(2, '0')}Z` : '2026-10-07T00:00:00Z'));
    writeFileSync(join(chatDir(dir), 'turns', 'broken.json'), '{"turn":');
    writeFileSync(join(chatDir(dir), 'turns', 'notaturn.json'), '{"x":1}');
    const a = await loadChatAsync(dir);
    assert.deepEqual(a, loadChat(dir));
    assert.equal(a.turns.length, 40);
    assert.equal(a.planFirst, 'always');
    assert.deepEqual(await loadChatAsync(dir), a, 'a second (cached) load is the same');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('no stale answer: a turn saved again, written by someone else, added or taken away shows at once', async () => {
  const dir = fresh();
  try {
    saveTurn(dir, turn('t1', '2026-10-07T00:00:01Z'));
    saveTurn(dir, turn('t2', '2026-10-07T00:00:02Z'));
    await loadChatAsync(dir);
    saveTurn(dir, turn('t1', '2026-10-07T00:00:01Z', []));
    assert.deepEqual((await loadChatAsync(dir)).turns.find((t) => t.turn.id === 't1').items, []);
    /* written in place (an editor, a sync), same size even */
    const file = join(chatDir(dir), 'turns', 't2.json');
    writeFileSync(file, JSON.stringify(turn('t2', '2026-10-07T00:00:02Z', [{ kind: 'text', text: 'T2' }])));
    assert.equal((await loadChatAsync(dir)).turns.find((t) => t.turn.id === 't2').items[0].text, 'T2');
    rmSync(file);
    saveTurn(dir, turn('t3', '2026-10-07T00:00:03Z'));
    assert.deepEqual((await loadChatAsync(dir)).turns.map((t) => t.turn.id), ['t1', 't3']);
    assert.deepEqual(await loadChatAsync(dir), loadChat(dir));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a caller changing what it was given changes nothing kept', async () => {
  const dir = fresh();
  try {
    saveTurn(dir, turn('t1', '2026-10-07T00:00:01Z'));
    const first = await loadChatAsync(dir);
    first.turns[0].turn.undoable = true;
    assert.equal((await loadChatAsync(dir)).turns[0].turn.undoable, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('loads at once for the same project agree, and leave no temporary files', async () => {
  const dir = fresh();
  try {
    for (let i = 0; i < 30; i++) saveTurn(dir, turn(`t${i}`, `2026-10-07T00:00:${String(i).padStart(2, '0')}Z`));
    const [a, b] = await Promise.all([loadChatAsync(dir), loadChatAsync(dir)]);
    assert.deepEqual(a, b);
    assert.equal(a.turns.length, 30);
    assert.ok(readdirSync(join(chatDir(dir), 'turns')).every((n) => n.endsWith('.json')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
