import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEGACY_BRAND } from 'promptcut/kernel/brand-compat';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeEnvFile, commandScript, commandScriptWindows, installPromptcutCommand, promptcutCommand } from './promptcut-command.mjs';

test("the promptcut command alone has the app's ffmpeg first and its browser; the agent's PATH is left as it is", () => {
  const node = { command: '/app/node', env: {} };
  const sh = commandScript(node, '/app/promptcut.mjs', { ffmpeg: '/app/ffmpeg', env: { PLAYWRIGHT_BROWSERS_PATH: '/app/pw' } });
  assert.match(sh, /^#!\/bin\/sh\n/);
  assert.match(sh, /PLAYWRIGHT_BROWSERS_PATH='\/app\/pw' PATH='\/app\/ffmpeg':"\$PATH" PROMPTCUT_NO_UPDATE_CHECK=1 exec '\/app\/node' '\/app\/promptcut.mjs' "\$@"\n$/);
  assert.doesNotMatch(commandScript(node, '/c'), /PATH=/);
  const cmd = commandScriptWindows({ command: 'C:\\app\\node.exe', env: {} }, 'C:\\app\\promptcut.mjs', { ffmpeg: 'C:\\app\\ffmpeg', env: { PLAYWRIGHT_BROWSERS_PATH: 'C:\\pw' } });
  assert.match(cmd, /setlocal\r\nset "PLAYWRIGHT_BROWSERS_PATH=C:\\pw"\r\nset "PATH=C:\\app\\ffmpeg;%PATH%"\r\nset PROMPTCUT_NO_UPDATE_CHECK=1\r\n"C:\\app\\node.exe" /);
});

test("the installed app's command runs on its own Node, never on the app run as Node; from source, on Electron as Node", () => {
  assert.doesNotMatch(commandScript({ command: '/Promptcut.app/Contents/Resources/runtime/node/node', env: {} }, '/c'), /ELECTRON_RUN_AS_NODE/);
  assert.doesNotMatch(commandScriptWindows({ command: 'C:\\Promptcut\\resources\\runtime\\node\\node.exe', env: {} }, 'C:\\c'), /ELECTRON_RUN_AS_NODE/);
  assert.match(commandScript({ command: '/Electron Helper', env: { ELECTRON_RUN_AS_NODE: '1' } }, '/c'), /ELECTRON_RUN_AS_NODE='1' PROMPTCUT_NO_UPDATE_CHECK=1 exec '\/Electron Helper' '\/c' "\$@"\n$/);
  assert.match(commandScriptWindows({ command: 'C:\\electron.exe', env: { ELECTRON_RUN_AS_NODE: '1' } }, 'C:\\c'), /set "ELECTRON_RUN_AS_NODE=1"\r\nset PROMPTCUT_NO_UPDATE_CHECK=1\r\n/);
});

test('the installed command prints itself as the agent types it (PROMPTCUT_RUN, set by its session), and runs by its whole path, a space in it too', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'promptcut app '));
  try {
    /* stands in for the app's Node: says what the CLI would be run with */
    const node = join(dir, 'node');
    writeFileSync(node, '#!/bin/sh\nprintf %s "$PROMPTCUT_RUN"\n');
    chmodSync(node, 0o755);
    const bin = installPromptcutCommand(dir, { node: { command: node, env: {} } });
    const env = (run) => ({ ...process.env, PROMPTCUT_RUN: run });
    for (const name of ['promptcut', LEGACY_BRAND]) {
      assert.equal(execFileSync(join(bin, name), { encoding: 'utf8', env: env('promptcut') }), 'promptcut');
    }
    assert.equal(execFileSync('/bin/sh', ['-c', `${promptcutCommand(bin)} --version`], { encoding: 'utf8', env: env(promptcutCommand(bin)) }), promptcutCommand(bin), 'runs as the agent types it');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Claude Code's env file puts the app's promptcut first on the PATH, after the person's own file", { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'promptcut app '));
  try {
    const bin = join(dir, 'bin');
    const theirs = join(dir, 'their env.sh');
    writeFileSync(theirs, 'export PATH=/theirs:"$PATH"\nexport THEIRS=1\n');
    const mine = claudeEnvFile(bin, undefined, 'darwin');
    assert.equal(execFileSync('/bin/sh', ['-c', `. "$F"; printf %s "$PATH"`], { encoding: 'utf8', env: { ...process.env, F: mine, PATH: '/usr/bin:/bin' } }), `${bin}:/usr/bin:/bin`);
    const both = claudeEnvFile(bin, theirs, 'darwin');
    assert.equal(execFileSync('/bin/sh', ['-c', `. "$F"; printf '%s|%s' "$PATH" "$THEIRS"`], { encoding: 'utf8', env: { ...process.env, F: both, PATH: '/usr/bin:/bin' } }), `${bin}:/theirs:/usr/bin:/bin|1`);
    assert.equal(claudeEnvFile(bin, undefined, 'win32'), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a script run after as-node.mjs is the main module, with its arguments, and no ELECTRON_RUN_AS_NODE', () => {
  const dir = mkdtempSync(join(tmpdir(), 'promptcut-as-node-'));
  try {
    const script = join(dir, 'show.mjs');
    writeFileSync(script, "console.log(JSON.stringify({ main: import.meta.main, argv: process.argv.slice(1), runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null }));\n");
    const asNode = new URL('./as-node.mjs', import.meta.url).href;
    const out = JSON.parse(execFileSync(process.execPath, ['--import', asNode, script, '--flag', 'x'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' }));
    assert.deepEqual(out, { main: true, argv: [script, '--flag', 'x'], runAsNode: null });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a Windows command doubles % and leaves & alone in env, ffmpeg and the node and CLI paths', () => {
  const cmd = commandScriptWindows({ command: 'C:\\R&D%\\node.exe', env: {} }, 'C:\\R&D%\\promptcut.mjs', {
    ffmpeg: 'C:\\R&D\\ffmpeg',
    env: { PLAYWRIGHT_BROWSERS_PATH: 'C:\\Promptcut\\R&D%\\pw' },
  });
  assert.match(cmd, /set "PLAYWRIGHT_BROWSERS_PATH=C:\\Promptcut\\R&D%%\\pw"\r\n/);
  assert.match(cmd, /set "PATH=C:\\R&D\\ffmpeg;%PATH%"\r\n/, 'the appended %PATH% stays one expansion');
  assert.match(cmd, /"C:\\R&D%%\\node\.exe" "C:\\R&D%%\\promptcut\.mjs" %\*\r\n$/, 'the node and CLI come from the same folder');
});

test('the generated .cmd keeps % and & literal when cmd.exe runs it', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'promptcut-cmd-'));
  try {
    /* stands in for the app's Node: prints back what the command set for it */
    const show = join(dir, 'show.cmd');
    writeFileSync(show, '@echo off\r\nset PLAYWRIGHT_BROWSERS_PATH\r\nset PATH\r\n');
    const script = join(dir, 'promptcut.cmd');
    writeFileSync(script, commandScriptWindows({ command: show, env: {} }, join(dir, 'promptcut.mjs'), {
      ffmpeg: 'C:\\R&D\\ffmpeg',
      env: { PLAYWRIGHT_BROWSERS_PATH: 'C:\\Promptcut\\R&D%\\pw' },
    }));
    const out = execFileSync('cmd', ['/c', script], { encoding: 'utf8' });
    assert.match(out, /PLAYWRIGHT_BROWSERS_PATH=C:\\Promptcut\\R&D%\\pw/);
    assert.match(out, /^Path=C:\\R&D\\ffmpeg;/im, 'cmd prints the variable as Path');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
