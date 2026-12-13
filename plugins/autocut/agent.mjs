/**
 * The person's own AI agent on this computer, asked one question with no tools (or only reading the pictures it is given):
 * Claude Code's CLI first, then Codex's
 * (a usage limit or a missing sign-in on one falls to the other). Used where Promptcut needs judgment on a transcript
 * (B-roll spots, retakes). Each runs in an empty folder of its own, with only the prompt.
 */
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, copyFile, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';

const AGENT_TIMEOUT_MS = 300_000;

/** An agent's CLI on this computer, where the person's shell would find it. */
async function cli(name) {
  const own = process.env[`PROMPTCUT_${name.toUpperCase()}`];
  if (own) return own;
  const dirs = [...(process.env.PATH ?? '').split(delimiter), join(homedir(), '.local/bin'), join(homedir(), '.claude/local'), '/opt/homebrew/bin', '/usr/local/bin'];
  for (const dir of dirs) {
    if (!dir) continue;
    const file = join(dir, name);
    if (await access(file, constants.X_OK).then(() => true, () => false)) return file;
  }
  return null;
}

/** The CLI's environment: the person's, without what the app sets for its own processes. */
function agentEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(ELECTRON_|PROMPTCUT_|ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE|CODEX_)/.test(key)) delete env[key];
  env.PATH = [env.PATH, join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(delimiter);
  for (const [key, value] of Object.entries(extra)) {
    if (value == null) delete env[key];
    else env[key] = value;
  }
  return env;
}

function run(file, args, input, cwd, signal, extraEnv) {
  return new Promise((resolve, reject) => {
    let writeError;
    const child = execFile(file, args, { cwd, timeout: AGENT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, signal, env: agentEnv(extraEnv) },
      (error, stdout, stderr) => {
        const failure = error ?? writeError;
        if (failure) reject(Object.assign(failure, { detail: `${stderr}\n${stdout}`.trim().slice(-400) }));
        else resolve(stdout);
      });
    // A CLI can quit before reading the prompt. Its stdin is a separate
    // stream, so execFile's callback alone cannot handle a broken pipe.
    child.stdin.on('error', (error) => { writeError = error; });
    child.stdin.end(input);
  });
}

/** Claude Code's answer: its text, or why there is none. */
/**
 * The person's Claude Code accounts on this computer: the default one (~/.claude), then any other config folder of
 * theirs beside it (~/.claude_*, ~/.claude-*) that has signed in before. One at its usage limit falls to the next.
 */
async function claudeAccounts() {
  const home = homedir();
  const names = await readdir(home).catch(() => []);
  const others = [];
  for (const name of names.sort()) {
    if (!/^\.claude[-_][\w-]+$/.test(name) || /rotate|backup|bak/i.test(name)) continue;
    const dir = join(home, name);
    if (!(await stat(dir).then((info) => info.isDirectory(), () => false))) continue;
    const used = await Promise.all(['policy-limits.json', 'settings.json', 'projects'].map((f) => access(join(dir, f)).then(() => true, () => false)));
    if (used.some(Boolean)) others.push(dir);
  }
  return [process.env.CLAUDE_CONFIG_DIR || null, ...others.filter((dir) => dir !== process.env.CLAUDE_CONFIG_DIR)];
}

async function askClaude(prompt, cwd, signal, images = []) {
  const file = await cli('claude');
  if (!file) return { why: 'Claude Code is not installed' };
  /* pictures to look at: copied into its own empty folder, the only thing its one tool (Read) may open */
  const tools = images.length ? ['--tools', 'Read', '--allowedTools', 'Read'] : ['--tools', ''];
  const why = [];
  for (const account of await claudeAccounts()) {
    let out;
    try {
      out = JSON.parse(await run(file, ['-p', '--output-format', 'json', '--model', 'sonnet', ...tools, '--no-session-persistence', '--strict-mcp-config'],
        prompt, cwd, signal, { CLAUDE_CONFIG_DIR: account }));
    } catch (error) {
      if (signal?.aborted) throw error;
      /* a failed turn still prints its result (a usage limit, a sign-in), with a non-zero exit */
      const said = /"result":"([^"]*)"/.exec(error.detail ?? '')?.[1];
      why.push(`Claude Code${account ? ` (${account.split('/').pop()})` : ''}: ${said ?? error.message}`.slice(0, 200));
      continue;
    }
    if (!out.is_error) return { text: out.result };
    why.push(`Claude Code${account ? ` (${account.split('/').pop()})` : ''}: ${String(out.result ?? 'failed').slice(0, 160)}`);
  }
  return { why: why.join('; ') };
}

/** Codex's answer: its last message, or why there is none. */
async function askCodex(prompt, cwd, signal, images = []) {
  const file = await cli('codex');
  if (!file) return { why: 'Codex is not installed' };
  const answer = join(cwd, 'answer.txt');
  // Keep the CLI's login while leaving its configured tools and servers out of transcript requests.
  await run(file, ['exec', '--skip-git-repo-check', '-s', 'read-only', '--ephemeral', '--ignore-user-config',
    '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'apps', '-c', 'web_search="disabled"',
    ...images.flatMap((image) => ['-i', join(cwd, basename(image))]), '-o', answer, '-'], prompt, cwd, signal);
  return { text: await readFile(answer, 'utf8') };
}

/**
 * Ask the agents in turn until one gives an answer `accept` takes (it returns the parsed answer, or null to try the
 * next). `images` are pictures to look at (absolute paths; the prompt names them by file name). Returns
 * `{ value, by }`, or `{ why }` with what each said.
 */
export async function askAgent(prompt, accept, { signal, images = [] } = {}) {
  const why = [];
  for (const [name, ask] of [['Claude Code', askClaude], ['Codex', askCodex]]) {
    const cwd = await mkdtemp(join(tmpdir(), 'promptcut-agent-'));
    try {
      /* `images`: pictures the prompt names by their file name, put beside it */
      for (const image of images) await copyFile(image, join(cwd, basename(image)));
      const answer = await ask(prompt, cwd, signal, images);
      if (answer.why) { why.push(answer.why); continue; }
      const value = accept(answer.text);
      if (value != null) return { value, by: name };
      why.push(`${name} did not answer in the form asked`);
    } catch (error) {
      if (signal?.aborted) throw error;
      why.push(`${name}: ${error.message}`.slice(0, 200));
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
  return { why: why.join('; ') };
}
