import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LEARNINGS_MAX, LEARNING_CHARS, addRule, checkText, claimProposals, cleanText, dismissProposal, editRule, learningsNote, propose, readLearnings, removeRule, saveProposal } from './learnings.mjs';
import { learnCommand } from './learn-cli.mjs';

const fresh = (t) => { const dir = mkdtempSync(join(tmpdir(), 'pc-learnings-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

test('a rule is one line of at most 300 characters, its quotes and extra spaces gone', () => {
  assert.equal(cleanText('  "keep   the\nlaughs"  '), 'keep the laughs');
  assert.equal(cleanText('“captions always lowercase”'), 'captions always lowercase');
  assert.equal(cleanText("don't cut my breaths"), "don't cut my breaths");
  assert.deepEqual(checkText('   '), { ok: false, error: 'empty' });
  assert.deepEqual(checkText(null), { ok: false, error: 'empty' });
  assert.deepEqual(checkText('x'.repeat(LEARNING_CHARS)), { ok: true, text: 'x'.repeat(LEARNING_CHARS) });
  assert.deepEqual(checkText('x'.repeat(LEARNING_CHARS + 1)), { ok: false, error: 'long' });
  /* characters, not UTF-16 units: an emoji counts once */
  assert.equal(checkText('🎬'.repeat(LEARNING_CHARS)).ok, true);
});

test('nothing kept is no rules; an unreadable file is none, not a crash', (t) => {
  const dir = fresh(t);
  assert.deepEqual(readLearnings(dir), { rules: [], proposals: [] });
  writeFileSync(join(dir, 'learnings.json'), '{ not json');
  assert.deepEqual(readLearnings(dir), { rules: [], proposals: [] });
  writeFileSync(join(dir, 'learnings.json'), JSON.stringify({ rules: [{ id: 'a', text: 'ok' }, { id: 'b', text: '' }, { text: 'no id' }, 'junk', { id: 'c', text: 'y'.repeat(400) }] }));
  assert.deepEqual(readLearnings(dir).rules.map((r) => r.id), ['a']);
});

test('rules are added in order, edited in place and deleted; the file is in the folder given', (t) => {
  const dir = fresh(t);
  const a = addRule(dir, 'keep the laughs', { now: 1 });
  const b = addRule(dir, 'captions always lowercase', { now: 2 });
  assert.ok(a.ok && b.ok);
  assert.deepEqual(readLearnings(dir).rules.map((r) => r.text), ['keep the laughs', 'captions always lowercase']);
  assert.ok(existsSync(join(dir, 'learnings.json')));
  /* written whole: no temporary file left beside it */
  assert.deepEqual(readdirSync(dir), ['learnings.json']);

  const edited = editRule(dir, a.id, "keep the laughs, don't cut my breaths");
  assert.ok(edited.ok);
  assert.deepEqual(edited.learnings.rules.map((r) => r.text), ["keep the laughs, don't cut my breaths", 'captions always lowercase']);
  assert.equal(editRule(dir, 'nope', 'x').error, 'missing');
  assert.equal(editRule(dir, a.id, ' ').error, 'empty');
  assert.equal(editRule(dir, a.id, 'Captions always lowercase.').error, 'duplicate');

  assert.ok(removeRule(dir, b.id).ok);
  assert.equal(removeRule(dir, b.id).error, 'missing');
  assert.deepEqual(readLearnings(dir).rules.map((r) => r.id), [a.id]);
});

test('refused: empty, too long, the same rule twice (whatever its case or full stop), and past 50 rules', (t) => {
  const dir = fresh(t);
  assert.equal(addRule(dir, '').error, 'empty');
  assert.equal(addRule(dir, 'z'.repeat(LEARNING_CHARS + 1)).error, 'long');
  assert.ok(addRule(dir, 'No music under the intro').ok);
  assert.equal(addRule(dir, 'no music under the intro.').error, 'duplicate');
  for (let i = readLearnings(dir).rules.length; i < LEARNINGS_MAX; i++) assert.ok(addRule(dir, `rule ${i}`).ok);
  const over = addRule(dir, 'one more');
  assert.equal(over.ok, false);
  assert.equal(over.error, 'full');
  assert.equal(readLearnings(dir).rules.length, LEARNINGS_MAX);
  /* a file holding more (written by hand) is read as the first 50 */
  const raw = JSON.parse(readFileSync(join(dir, 'learnings.json'), 'utf8'));
  raw.rules.push({ id: 'extra', text: 'extra', at: 0 });
  writeFileSync(join(dir, 'learnings.json'), JSON.stringify(raw));
  assert.equal(readLearnings(dir).rules.length, LEARNINGS_MAX);
  assert.ok(!readLearnings(dir).rules.some((r) => r.id === 'extra'));
});

test('an agent proposes, never saves: its turn takes its proposals, and the person saves (edited) or dismisses each', (t) => {
  const dir = fresh(t);
  const p1 = propose(dir, { text: 'keep the laughs', agent: 'app:conv-1', now: 10 });
  const p2 = propose(dir, { text: 'captions always lowercase', agent: 'app:conv-1', now: 11 });
  const other = propose(dir, { text: 'no music under the intro', agent: 'app:conv-2', now: 12 });
  assert.ok(p1.ok && p2.ok && other.ok);
  assert.deepEqual(readLearnings(dir), { rules: [], proposals: [] }, 'nothing saved or shown until a turn ends');

  const taken = claimProposals(dir, { agent: 'app:conv-1', turnId: 'turn-a' });
  assert.deepEqual(taken.map((p) => [p.text, p.turnId]), [['keep the laughs', 'turn-a'], ['captions always lowercase', 'turn-a']]);
  assert.equal(readdirSync(join(dir, 'proposed')).length, 1, 'the other conversation\'s stays for its own turn');
  assert.deepEqual(claimProposals(dir, { agent: 'app:conv-1', turnId: 'turn-b' }), []);
  assert.equal(readLearnings(dir).rules.length, 0);

  const saved = saveProposal(dir, p1.id, 'keep the laughs and the breaths');
  assert.ok(saved.ok);
  assert.deepEqual(saved.learnings.rules.map((r) => r.text), ['keep the laughs and the breaths']);
  assert.deepEqual(saved.learnings.proposals.map((p) => p.id), [p2.id]);
  assert.equal(saveProposal(dir, p1.id).error, 'missing');
  assert.ok(dismissProposal(dir, p2.id).ok);
  assert.deepEqual(readLearnings(dir).proposals, []);
  assert.deepEqual(readLearnings(dir).rules.map((r) => r.text), ['keep the laughs and the breaths']);
});

test('no proposal of a rule kept already; at most 3 a turn; a day-old one no turn took is let go', (t) => {
  const dir = fresh(t);
  addRule(dir, 'keep the laughs');
  assert.deepEqual(propose(dir, { text: 'Keep the laughs', agent: 'app:c' }), { ok: false, error: 'duplicate' });
  for (const text of ['a', 'b', 'b', 'c', 'd']) assert.ok(propose(dir, { text, agent: 'app:c' }).ok);
  const taken = claimProposals(dir, { agent: 'app:c', turnId: 't1' });
  assert.equal(taken.length, 3);
  assert.equal(new Set(taken.map((p) => p.text)).size, 3, 'the same twice is one');
  /* one left by an agent long gone */
  const stale = propose(dir, { text: 'old', agent: 'app:gone' });
  const path = join(dir, 'proposed', `${stale.id}.json`);
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  utimesSync(path, old, old);
  claimProposals(dir, { agent: 'app:c', turnId: 't2' });
  assert.ok(!existsSync(path));
});

test('the agent is told the rules after the person\'s words, in their saved order, the message winning; none: nothing', () => {
  assert.equal(learningsNote([]), '');
  const note = learningsNote([{ text: 'keep the laughs' }, { text: 'captions always lowercase' }, { text: '   ' }]);
  assert.match(note, /^\n\n<standing_preferences>\n/);
  assert.match(note, /<\/standing_preferences>$/);
  assert.match(note, /the message wins/);
  assert.ok(note.indexOf('- keep the laughs') < note.indexOf('- captions always lowercase'), 'in the order saved');
  assert.ok(!note.includes('-  \n') && !/^- $/m.test(note), 'an empty one is left out');
  /* capped however many it is handed, each line within the limit */
  const many = Array.from({ length: LEARNINGS_MAX + 10 }, (_, i) => ({ text: `rule ${i}` }));
  const capped = learningsNote(many);
  assert.equal(capped.match(/^- /gm).length, LEARNINGS_MAX);
  assert.ok(capped.includes('- rule 0\n') && capped.includes(`- rule ${LEARNINGS_MAX - 1}\n`) && !capped.includes(`- rule ${LEARNINGS_MAX}\n`));
  assert.equal(learningsNote([{ text: 'q'.repeat(LEARNING_CHARS + 1) }]), '', 'one too long is not told');
});

test('`promptcut learn` only proposes, only in the app, and says why when it cannot', (t) => {
  const dir = fresh(t);
  const env = { PROMPTCUT_LEARNINGS: dir, PROMPTCUT_AGENT: 'app:conv' };
  const ok = learnCommand(['captions', 'always', 'lowercase'], 'promptcut', env);
  assert.equal(ok.ok, true);
  assert.match(ok.lines[0], /not saved yet/);
  assert.deepEqual(readLearnings(dir).rules, []);
  assert.equal(readdirSync(join(dir, 'proposed')).length, 1);
  assert.equal(learnCommand(['x'], 'promptcut', { PROMPTCUT_AGENT: 'app:conv' }).usage, true, 'no folder: not in the app');
  assert.equal(learnCommand(['x'], 'promptcut', { PROMPTCUT_LEARNINGS: dir }).usage, true, 'no agent of the app');
  assert.equal(learnCommand([], 'promptcut', env).usage, true);
  assert.equal(learnCommand(['y'.repeat(LEARNING_CHARS + 1)], 'promptcut', env).usage, true);
  addRule(dir, 'keep the laughs');
  const dup = learnCommand(['keep the laughs'], 'promptcut', env);
  assert.equal(dup.ok, true);
  assert.match(dup.lines[0], /Already saved/);
});

test('the command runs from the CLI: a proposal file for the app, exit 0; outside the app exit 2', (t) => {
  const dir = fresh(t);
  const bin = fileURLToPath(new URL('../bin/promptcut.mjs', import.meta.url));
  const run = (env) => spawnSync(process.execPath, [bin, 'learn', 'no music under the intro'], { env: { PATH: process.env.PATH, HOME: dir, ...env }, encoding: 'utf8', timeout: 30_000 });
  const inApp = run({ PROMPTCUT_LEARNINGS: dir, PROMPTCUT_AGENT: 'app:x', PROMPTCUT_PLUGIN: '1' });
  assert.equal(inApp.status, 0, inApp.stderr);
  assert.match(inApp.stdout, /Proposed/);
  const [file] = readdirSync(join(dir, 'proposed'));
  assert.equal(JSON.parse(readFileSync(join(dir, 'proposed', file), 'utf8')).text, 'no music under the intro');
  const outside = run({ PROMPTCUT_PLUGIN: '1' });
  assert.equal(outside.status, 2);
});
