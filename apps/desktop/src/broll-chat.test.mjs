import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { openProject } from 'promptcut/kernel/server/projects';
import { startStudio } from 'promptcut/server';
import { directionPath, selectedDirection, withDirection } from 'promptcut/kernel/broll-direction';
import { filmHtml } from '../../../plugins/film/lib/film-doc.mjs';
import { loadChat, readSessions, saveSessions } from './chat-store.mjs';
import { fakeNative } from './chat-window.fixture.mjs';

const shell = fileURLToPath(new URL('../shell/dist/', import.meta.url));
const options = {
  timeout: 90000, skip: !existsSync(join(shell, 'index.html')) && 'build the desktop shell first',
};

async function chatWindow(t, { checking = false } = {}) {
  const tmp = await mkdtemp(join(tmpdir(), 'pc-chat-directions-'));
  const saved = new Map();
  let studio, browser;
  t.after(async () => {
    await browser?.close();
    await studio?.close();
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(tmp, { recursive: true, force: true });
  });
  for (const name of ['HOME', 'SHARED_HOME', 'LIBRARY', 'SAVED', 'EXPORTS', 'TRASH_DIR']) {
    const key = 'PROMPTCUT_' + name;
    saved.set(key, process.env[key]);
    process.env[key] = join(tmp, name.toLowerCase());
  }
  const root = join(process.env.PROMPTCUT_LIBRARY, 'Study');
  await mkdir(root, { recursive: true });
  const film = filmHtml({ stage: { w: 720, h: 1280 }, tracks: [] });
  await writeFile(join(root, 'film.html'), film);
  const project = await openProject(root);
  studio = await startStudio({ port: 0, openBrowser: () => {}, editorDir: shell });
  browser = await chromium.launch({ headless: true, executablePath: process.env.PROMPTCUT_CHROME });
  const page = await browser.newPage({ viewport: { width: 1040, height: 680 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => [studio.origin, studio.pagesOrigin, studio.pluginOrigin].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  await page.exposeFunction('readChat', () => loadChat(root));
  await page.exposeFunction('keepChat', (sessions, last) => saveSessions(root, { sessions, last }));
  await page.addInitScript(`window.promptcutNative = (${fakeNative.toString()})();
    {
      const native = window.promptcutNative;
      native.conversations.onSelect = cb => { window.selectChat = cb; return () => {}; };
      if (${checking}) {
        native.chat.load = window.readChat;
        native.chat.saveSessions = async (_project, sessions, last) => {
          await window.keepChat(sessions, last);
          window.saved = sessions;
        };
        if (sessionStorage.ready) window.connectTestAgent();
        else native.agents.list = async () => [{id: 'codex', name: 'Codex', shown: true, status: 'checking', models: []}];
      } else window.connectTestAgent();
      const bridge = window.promptcutNative.localAgents;
      bridge.onEvent = handler => { window.emit = handler; return () => {}; };
      bridge.prompt = async (key, text, meta) => {
        window.sent.push({ text, broll: meta.turn.broll });
        if (window.reply) {
          const content = { type: 'text', text: window.reply };
          window.reply = '';
          window.emit({ kind: 'update', key, update: { sessionUpdate: 'agent_message_chunk', content } });
        }
        if (window.hold) await new Promise(resolve => { window.release = resolve; window.hold = false; });
        return { ok: true, stopReason: 'end_turn' };
      };
    }`);
  const open = () => page.goto(studio.origin + '/projects/' + project.id + '?key=' + studio.key);
  return { page, open, film, root, errors, projectId: project.id };
}

test('chat carries the selected B-roll direction through plans, queues and project changes', options, async t => {
  const { page, open, root, film, errors } = await chatWindow(t);
  await open();
  const chip = page.locator('[data-chat-style]');
  const panel = page.locator('.bd-dialog');
  const editor = page.locator('[data-prompt-shell] [contenteditable=true]').first();
  async function pick(name, action = 'Set for project') {
    await chip.press('Enter');
    await panel.locator('.bd-item').filter({ hasText: name }).click();
    await panel.getByRole('button', { name: action, exact: true }).click();
    await panel.waitFor({ state: 'hidden' });
    await chip.filter({ hasText: name }).waitFor();
  }
  async function type(text) {
    await editor.click();
    await page.keyboard.insertText(text);
    await editor.press('Enter');
  }
  async function received(index, name) {
    await page.waitForFunction(i => window.sent.length > i, index);
    const msg = await page.evaluate(i => window.sent[i], index);
    assert.equal(msg.broll?.style?.name ?? 'Auto', name);
    assert.doesNotMatch(JSON.stringify(msg.broll), /thumbnail|images|base64/);
    return withDirection(msg.text, root, undefined, msg.broll);
  }

  await chip.filter({ hasText: 'Auto' }).waitFor();
  await pick('Model Notes');
  await pick('Little Moments', 'This message only');
  await page.evaluate(() => { window.reply = '[[plan]]\n1. 0:00 Show the family photos.\n[[/plan]]'; });
  await type('Illustrate this passage');
  assert.match(await received(0, 'Little Moments'), /Little Moments/);
  const approve = page.getByRole('button', { name: 'Go ahead', exact: true });
  await approve.waitFor();
  await pick('Tech Punchline', 'This message only');
  await editor.click();
  await page.keyboard.insertText('My separate request');
  await approve.click();
  assert.match(await received(1, 'Little Moments'), /Little Moments/);
  assert.match(await chip.innerText(), /Tech Punchline/);
  assert.match(await editor.innerText(), /My separate request/);
  await page.evaluate(() => { window.hold = true; });
  await editor.press('Enter');
  await received(2, 'Tech Punchline');
  await type('Illustrate the next one');
  await pick('Sunday Paper');
  assert.match(await page.getByRole('list', { name: 'Next' }).innerText(), /B-roll · Model Notes/);
  await page.evaluate(() => window.release());
  assert.match(await received(3, 'Model Notes'), /Model Notes/);
  await pick('Auto', 'This message only');
  await type('One more');
  assert.match(await received(4, 'Auto'), /choose the direction freely/);
  assert.equal((await selectedDirection(root)).name, 'Sunday Paper');
  await pick('Little Moments', 'This message only');
  await page.evaluate(() => { window.reply = '[[plan]]\n1. 0:00 Try a new opening.\n[[/plan]]'; });
  await type('Try another intro');
  await received(5, 'Little Moments');
  await page.getByRole('button', { name: 'Change it', exact: true }).click();
  await chip.filter({ hasText: 'Little Moments' }).waitFor();
  assert.match(await editor.innerText(), /Try a new opening/);
  await page.getByRole('button', { name: 'Use project default', exact: true }).click();
  await chip.filter({ hasText: 'Sunday Paper' }).waitFor();

  // A temporary lookup failure can be retried from the composer. Keep the actual saved choice.
  await page.route('**/directions/current*', route => route.fulfill({ status: 503, body: '{}' }), { times: 1 });
  await page.reload();
  await chip.filter({ hasText: 'Retry' }).waitFor();
  await chip.click();
  await panel.getByRole('button', { name: 'Done' }).click();
  await chip.filter({ hasText: 'Sunday Paper' }).waitFor();
  // A damaged preference should not block opening a project or silently replace the saved file.
  await writeFile(directionPath(root), '{');
  await page.reload();
  await chip.filter({ hasText: 'Retry' }).waitFor();
  await chip.click();
  await panel.getByText(/Couldn’t read the project style/).waitFor();
  assert.equal(await readFile(directionPath(root), 'utf8'), '{');
  await panel.getByRole('button', { name: 'Reset to Auto' }).click();
  await chip.filter({ hasText: 'Auto' }).waitFor();
  assert.equal(await selectedDirection(root), null);
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), film);
  assert.deepEqual(errors, []);
});

test('a finished edit in chat opens the actual timeline inspector, even when file changes are hidden', options, async t => {
  const { page, root, open, errors } = await chatWindow(t);
  await writeFile(join(root, 'lettering.html'), '<!doctype html><h1 id="chapter">Before sunrise</h1>');
  await writeFile(join(root, 'film.html'), filmHtml({ stage: { w: 960, h: 540 }, tracks: [
    { clips: [{ src: 'lettering.html', id: 'opening', time: [0, 3] }] },
  ] }));
  await page.addInitScript(() => {
    const native = window.promptcutNative;
    native.prefs.get = async () => ({ onboardingDone: true, developer: false, changes: false });
    native.chat.snapshot = async () => ({ ok: true });
    native.chat.changes = async () => ({ files: [{
      path: 'lettering.html', change: 'changed',
      links: ['film.html#opening', 'film.html#gone', 'film.html#opening', 'https://example.invalid/'],
    }] });
  });
  await open();
  await page.locator('[data-block-id*=lettering]').first().waitFor();
  const box = page.locator('[data-prompt-shell] [contenteditable=true]').first();
  await box.click();
  await page.keyboard.insertText('Make a title.');
  await box.press('Enter');
  const clip = page.locator('[data-turn-clip]');
  await clip.first().waitFor();
  assert.equal(await clip.count(), 1);
  assert.equal(await page.getByText(/File changes ·/).count(), 0);
  await clip.press('Enter');
  const chapter = page.getByRole('textbox', { name: 'Chapter', exact: true });
  assert.equal(await chapter.inputValue(), 'Before sunrise');
  await chapter.fill('After sunrise');
  await chapter.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-section=properties] button[aria-label*="Reset"]'));
  assert.match(await readFile(join(root, 'film.html'), 'utf8'), /After sunrise/);
  assert.deepEqual(errors, []);
});

test('a project closed while checking the agent reopens with the brief and waits for Send', options, async t => {
  const { page, open, root, errors, projectId } = await chatWindow(t, { checking: true });
  const request = 'Match the pacing of assets/reference.mp4. Keep my own speech from assets/my-take.mp4.';
  const start = () => page.evaluate(data => window.selectChat(data), { projectId, sessionId: null, message: request });
  const held = page.locator('[data-unsent-request]');
  await open();
  await page.waitForFunction(() => window.selectChat);
  await start();
  await page.getByText('Checking your AI connection…').waitFor();
  await page.waitForFunction(() => window.saved?.some(s => s.pendingStart));
  const before = readSessions(root);
  assert.equal(before.sessions[0].pendingStart, request);
  assert.equal(before.sessions[0].turns, 0);
  assert.equal(before.sessions[0].id, before.last);
  await page.evaluate(() => { sessionStorage.ready = 'yes'; });
  await page.reload();
  const send = page.getByRole('button', { name: 'Send request' });
  await send.waitFor();
  assert.ok((await held.innerText()).includes(request));
  assert.deepEqual(await page.evaluate(() => window.sent), []);
  await send.press('Enter');
  await page.waitForFunction(() => window.sent.length && window.saved?.some(s => s.turns && !s.pendingStart));
  const sent = await page.evaluate(() => window.sent);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes(request));
  assert.equal(readSessions(root).sessions[0].id, before.last);

  // Dismissing the next request during startup disarms its automatic send, too.
  await page.evaluate(() => { delete sessionStorage.ready; });
  await page.reload();
  await page.waitForFunction(() => window.selectChat);
  await start();
  await page.getByText('Checking your AI connection…').waitFor();
  await page.locator('[role=status]').filter({ has: held }).getByRole('button', { name: 'Close' }).click();
  await page.evaluate(() => window.connectTestAgent());
  await page.waitForFunction(() => window.saved?.every(s => !s.pendingStart));
  assert.equal(await held.count(), 0);
  assert.deepEqual(await page.evaluate(() => window.sent), []);
  assert.deepEqual(errors, []);
});

for (const reason of ['Stop', 'Connection failure']) {
  test(reason + ' before dispatch keeps the original direction and pauses dependent messages', options, async t => {
    const { page, open, errors } = await chatWindow(t);
    await open();
    const editor = page.locator('[data-prompt-shell] [contenteditable=true]').first();
    const chip = page.locator('[data-chat-style]');
    await chip.filter({ hasText: 'Auto' }).waitFor();
    await page.evaluate(fail => {
      const bridge = window.promptcutNative.localAgents;
      const start = bridge.start;
      bridge.start = async (...args) => {
        bridge.start = start;
        await new Promise(resolve => { window.finishStart = resolve; });
        return fail ? { ok: false, error: 'Connection refused by test agent' } : start(...args);
      };
    }, reason !== 'Stop');
    const panel = page.locator('.bd-dialog');
    await chip.click();
    await panel.locator('.bd-item').filter({ hasText: 'Sunday Paper' }).click();
    await panel.getByRole('button', { name: 'This message only' }).click();
    await editor.fill('Create a title for the opening.');
    await editor.press('Enter');
    await page.waitForFunction(() => !!window.finishStart);
    await editor.fill('Move that title above my head.');
    await editor.press('Enter');
    const sendNext = page.getByRole('button', { name: 'Send now', exact: true });
    await sendNext.waitFor();
    if (reason === 'Stop') await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await page.evaluate(() => window.finishStart());
    await page.waitForFunction(() => window.sent.length || document.body.innerText.includes('Queue paused'));
    assert.deepEqual(await page.evaluate(() => window.sent), []);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.waitForFunction(() => window.sent.length);
    const [first] = await page.evaluate(() => window.sent);
    assert.match(first.text, /Create a title/);
    assert.equal(first.broll.style.name, 'Sunday Paper');
    await sendNext.click();
    await page.waitForFunction(() => window.sent.length === 2);
    const [, second] = await page.evaluate(() => window.sent);
    assert.match(second.text, /Move that title/);
    assert.equal(second.broll.style, null);
    assert.deepEqual(errors, []);
  });
}

test('a group of cutaways stays editable in Chat after selecting, clearing and reopening the inspector', options, async t => {
  const { page, root, open, errors } = await chatWindow(t);
  const clips = Array.from({ length: 12 }, (_, i) => ({ src: 'card.html', id: 'card-' + i, time: [0, 3], at: i * 3 }));
  await writeFile(join(root, 'card.html'), '<!doctype html><h1>Interlude</h1>');
  const film = filmHtml({ stage: { w: 960, h: 540 }, tracks: [{ clips }] });
  await writeFile(join(root, 'film.html'), film);
  await page.setViewportSize({ width: 1280, height: 820 });
  await open();
  const editor = page.locator('[data-prompt-editor]').first();
  const pills = editor.locator('[data-pill-kind]');
  const expectCount = (selector, n) => page.waitForFunction(([s, count]) => document.querySelectorAll(s).length === count, [selector, n]);
  const choose = async () => {
    await page.locator('[data-block-id*=card]').nth(1).click();
    await page.locator('[data-inspector-in-chat]').waitFor();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    await expectCount('[data-block-frame]', clips.length);
    // Every token is in the draft. Controls for the group can wait until the tab opens.
    await expectCount('[data-prompt-editor] [data-lexical-decorator]', clips.length);
    assert.ok(await pills.count() <= 1);
  };
  await choose();
  await page.keyboard.press('Escape');
  await expectCount('[data-prompt-editor] [data-lexical-decorator]', 0);
  await choose();
  await page.locator('[data-chat-side-tab="chat"]').click();
  await expectCount('[data-prompt-editor] [data-pill-kind]', clips.length);
  await pills.first().locator('button').click();
  await expectCount('[data-prompt-editor] [data-pill-kind]', clips.length - 1);
  await editor.focus();
  await page.keyboard.insertText('Shorten these cutaways');
  const written = await editor.textContent();
  assert.match(written, /Shorten these cutaways/);
  await page.locator('[data-chat-side-tab="settings"]').click();
  await page.keyboard.press('Escape');
  await expectCount('[data-block-frame]', 0);
  assert.equal(await pills.count(), clips.length - 1);
  assert.equal(await editor.textContent(), written);
  assert.deepEqual(await page.evaluate(() => window.sent), []);
  assert.equal(await readFile(join(root, 'film.html'), 'utf8'), film);
  assert.deepEqual(errors, []);
});

test('a timeline clip sends a bounded B-roll request with the chosen sound policy', options, async t => {
  const { page, open, root, errors } = await chatWindow(t);
  const { execFileSync } = await import('node:child_process');
  await mkdir(join(root,'assets'), { recursive:true });
  execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','testsrc2=s=180x320:r=15:d=8','-c:v','libx264',join(root,'assets','test.mp4')]);
  await writeFile(join(root,'film.html'), filmHtml({ stage:{w:720,h:1280}, tracks:[{clips:[
    {id:'take',src:'assets/test.mp4',at:1,time:[2,7]}
  ]}]}));
  await open();
  const clip = page.locator('[data-block-kind="video"]').first();
  await clip.waitFor({state:'visible'});
  for (const [i, label] of ['Picture only','With sound effects'].entries()) {
    await page.locator('[data-chat-style]').waitFor(); await clip.click({ button:'right',position:{x:50,y:20} });
    await page.getByText('Make B-roll',{exact:true}).last().hover();
    await page.getByText(label,{exact:true}).last().click();
    await page.waitForFunction(n=>window.sent.length === n, i+1);
    const text = await page.evaluate(() => window.sent.at(-1).text);
    assert.match(text, i === 0 ? /Picture only/ : /with subtle sound effects/);
    assert.match(text, /broll-animation/);
    assert.match(text, /Keep edits inside this section/);
    assert.match(text, /film\.html#t=1,6.*keep edits inside this section/);
  }
  await page.waitForTimeout(450);
  const ruler = page.locator('[role=slider][data-zoom-layer=content]').first();
  const box = await ruler.boundingBox(), block = await clip.boundingBox();
  const y = box.y + box.height/2;
  await page.mouse.move(block.x+block.width*.2,y);
  await page.mouse.down();
  await page.mouse.move(block.x+block.width*.6,y,{steps:8});
  await page.mouse.up();
  await page.waitForTimeout(300);
  await page.mouse.click(block.x+block.width*.4, y, {button:'right'});
  await page.getByText('Make B-roll for range',{exact:true}).last().hover();
  await page.getByText('Picture only',{exact:true}).last().click();
  await page.waitForFunction(()=>window.sent.length === 3);
  const text = await page.evaluate(()=>window.sent.at(-1).text);
  const [,start,end] = text.match(/film\.html#t=([\d.]+),([\d.]+)/);
  assert.ok(Math.abs(Number(start)-2)<.1 && Math.abs(Number(end)-4)<.1, text);
  assert.deepEqual(errors,[]);
});
