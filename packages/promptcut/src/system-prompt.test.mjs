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
      ...(where === 'terminal' ? ['`promptcut <command> --help`', '`promptcut open <folder>`'] : ['`promptcut learn "<the rule>"`']), '`promptcut skill <name>`',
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

test("`promptcut --help` in the app leaves out what is never run there: opening Studio and updating it", () => {
  const cli = fileURLToPath(new URL('../bin/promptcut.mjs', import.meta.url));
  const help = (agent) => spawnSync(process.execPath, [cli, '--help'], {
    encoding: 'utf8', env: { ...process.env, PROMPTCUT_AGENT: agent, PROMPTCUT_RUN: 'promptcut', PROMPTCUT_NO_UPDATE_CHECK: '1' },
  }).stdout;
  const app = help('app:c1'), terminal = help('');
  for (const command of ['promptcut open', 'promptcut update']) {
    assert.ok(terminal.includes(command), `terminal: ${command}`);
    assert.ok(!app.includes(command), `app: ${command}`);
  }
  for (const text of [app, terminal]) {
    /* the film's and the media's words, theirs while a plugin on uses them (their actions' `command`) */
    assert.match(text, /promptcut look \[target\] +look at the film \(the film's\)/);
    assert.match(text, /promptcut get \[what\] \[term\] +get media \(the media's\)/);
    assert.ok(!/promptcut canvas|transition/.test(text), 'a plugin\'s actions are its own to say; no transitions');
  }
});
