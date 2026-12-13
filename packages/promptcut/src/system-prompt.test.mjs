import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { systemPrompt } from './system-prompt.mjs';
import { join } from 'node:path';
import { PLUGINS } from './plugins.mjs';
import { readManifest } from './plugin-manifest.mjs';
import { pluginsDir } from './plugins-dir.mjs';

test('the system prompt is a few lines: where the agent is, that skills say how, and in the app how to be with the person', () => {
  for (const where of ['terminal', 'app']) {
    const prompt = systemPrompt(where);
    assert.ok(prompt.split(/\s+/).length < (where === 'app' ? 800 : 400), `${where}: ${prompt.split(/\s+/).length} words`);
    /* an agent in a terminal is someone's own: how it talks with them is not Promptcut's to say */
    assert.equal(prompt.split('Reply in the language').length - 1, where === 'app' ? 1 : 0);
    assert.match(prompt, /`promptcut skill <name>` prints one\./);
    assert.ok(!prompt.includes('<!--'), 'the marks of the file are not part of it');
  }
});

test('it holds nothing of any one kind of work: no plugin\'s file, command or name, no command but the ones that reach the skills and Studio', () => {
  /* what the plugins here declare (their manifests): the files they open, their actions' command words, their ids */
  const said = PLUGINS.flatMap((p) => [`\`${p.id}\``, `promptcut ${p.id}`, ...(p.opens ?? []).filter((f) => !/[*?]/.test(f)),
    ...Object.entries(readManifest(join(pluginsDir(), p.id))?.manifest?.promptcut?.actions ?? {}).flatMap(([name, a]) => [`promptcut ${a?.command ?? name}`])]);
  for (const where of ['terminal', 'app']) {
    const prompt = systemPrompt(where);
    for (const word of said) {
      assert.ok(!prompt.includes(word), `${where}: ${word}`);
    }
    assert.deepEqual([...new Set(prompt.match(/`promptcut[^`]*`/g))].sort(), [
      ...(where === 'terminal' ? ['`promptcut <command> --help`', '`promptcut open <folder>`'] : []), '`promptcut skill <name>`',
    ].sort());
  }
});

test('an agent in a terminal is told how Studio is opened; one in the app, that it is open beside it', () => {
  assert.match(systemPrompt('terminal'), /`promptcut open <folder>` starts Studio on a project/);
  assert.ok(!systemPrompt('terminal').includes('already open beside this chat'));
  assert.match(systemPrompt('app'), /Studio is open beside this chat/);
  /* in the app Studio is never opened: not a word of how it is */
  assert.ok(!systemPrompt('app').includes('promptcut open'));
  assert.ok(!systemPrompt('app').includes('starts Studio on a project'));
  /* a text of another's with the same marks is read the same way */
  assert.equal(systemPrompt('app', 'A\n\n<!-- in a terminal -->\nT\n\n<!-- in the app -->\nP\n\n<!-- everywhere -->\nE\n'), 'A\n\nP\n\nE\n');
});

test('in the app it says how the person points at Studio and how to point back; what follows `#` is each skill\'s', () => {
  assert.match(systemPrompt('app'), /comes as numbered links after their message/);
  assert.match(systemPrompt('app'), /Point back with Markdown links to the project's files/);
  assert.ok(!systemPrompt('terminal').includes('numbered links'), 'a terminal has no chat to point in');
  for (const where of ['terminal', 'app']) assert.ok(!/#t=|xywh|#s\d/.test(systemPrompt(where)), `${where}: the film's links are the film skill's`);
});

test("`promptcut --help` in the app leaves out what is never run there: opening Studio", () => {
  const cli = fileURLToPath(new URL('../bin/promptcut.mjs', import.meta.url));
  const help = (agent) => spawnSync(process.execPath, [cli, '--help'], {
    encoding: 'utf8', env: { ...process.env, PROMPTCUT_AGENT: agent, PROMPTCUT_RUN: 'promptcut', PROMPTCUT_NO_UPDATE_CHECK: '1' },
  }).stdout;
  const app = help('app:c1'), terminal = help('');
  assert.ok(terminal.includes('promptcut open'));
  assert.ok(!app.includes('promptcut open'));
  assert.ok(!terminal.includes('promptcut update'));
  assert.ok(!terminal.includes('promptcut publish'));
  for (const text of [app, terminal]) {
    /* the film's and the media's words, theirs while a plugin on uses them (their actions' `command`) */
    assert.match(text, /promptcut look \[target\] +look at the film \(the film's\)/);
    assert.match(text, /promptcut get \[what\] \[term\] +get media \(the media's\)/);
    assert.ok(!/promptcut canvas|transition/.test(text), 'a plugin\'s actions are its own to say; no transitions');
  }
});

test('Plan first depends on the unresolved decision, including for edits with many steps', () => {
  const app = systemPrompt('app');
  assert.match(app, /Your instructions give this project's Plan first: `big changes` \(default\), `always` or `never`\./);
  assert.match(app, /Under `always`, plan before any edit. Under `never`, execute the request directly/);
  assert.match(app, /Once a plan is approved, carry it out without asking again/);
  assert.match(app, /Under `big changes`, do clear, reversible edits immediately, even across many clips/);
  assert.match(app, /Plan only when a major choice about an existing edit is unresolved/);
  assert.match(app, /first cut on a blank timeline.*assemble it directly unless `always`/);
  assert.match(app, /In every mode, ask before spending their money or throwing away hours of their work/);
  assert.match(app, /reply with only a plan between lines `\[\[plan\]\]` and `\[\[\/plan\]\]`/);
  assert.match(app, /at most 6 numbered steps in plain words, each where \(m:ss\) and what\. Change nothing until they say go ahead\./);
  assert.ok(!/don't present a plan/i.test(app), 'no rule against plans left over');
  /* a terminal has no card to show it in, nor a project setting */
  assert.ok(!systemPrompt('terminal').includes('[[plan]]'));
});
