import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LANGUAGES, appLanguage } from './i18n/language.mjs';
import { MENU_WORDS } from './i18n/menu.mjs';
import { UPDATE_DIALOG_WORDS } from './i18n/update-dialogs.mjs';
import { applicationMenuTemplate } from './menu.mjs';
import { createManualUpdateCheck } from './update-menu.mjs';

function fixture(platform, packaged = true, updates = null) {
  let opened = 0;
  const noop = () => {};
  const menu = applicationMenuTemplate({
    productName: 'Promptcut', packaged, toggleChat: noop, openProject: noop,
    reload: noop, devTools: noop, openSettings: () => { opened++; },
    tabs: { open: noop, close: noop, reopen: noop, step: noop, pick: noop },
    updates,
  }, platform);
  return { menu, opened: () => opened };
}
for (const platform of ['darwin', 'win32', 'linux']) {
  for (const packaged of [true, false]) {
    test(`Settings is discoverable and has its native accelerator on ${platform}, packaged=${packaged}`, () => {
      const f = fixture(platform, packaged);
      const parent = f.menu.find((item) => item.label === (platform === 'darwin' ? 'Promptcut' : 'File'));
      const settings = parent.submenu.find((item) => item.label === 'Settings…');
      assert.equal(settings.accelerator, 'CmdOrCtrl+,');
      assert.notEqual(settings.enabled, false);
      settings.click();
      assert.equal(f.opened(), 1);
      assert.equal(f.menu.flatMap((item) => Array.isArray(item.submenu) ? item.submenu : []).filter((item) => item.label === 'Settings…').length, 1);
    });
  }
}

for (const updates of [null, { check: async () => {}, beta: false, setBeta: () => {} }]) {
  test(`macOS puts updates before Settings and Services after it, updates=${!!updates}`, () => {
    const { menu } = fixture('darwin', true, updates);
    const items = menu.find((item) => item.label === 'Promptcut').submenu;
    const settings = items.findIndex((item) => item.label === 'Settings…');
    const services = items.findIndex((item) => item.role === 'services');
    assert.equal(items[0].role, 'about');
    assert.equal(items[settings - 1].type, 'separator');
    assert.equal(items[settings + 1].type, 'separator');
    assert.equal(services, settings + 2);
    if (updates) {
      const check = items.findIndex((item) => item.label === 'Check for Updates…');
      const channel = items.findIndex((item) => item.type === 'checkbox');
      assert.ok(check > 0 && check < settings);
      assert.ok(channel > check && channel < settings);
    } else {
      assert.equal(settings, 2);
    }
  });
}

const noop = () => {};
const build = (language, platform, { packaged = false, updates = true } = {}) => applicationMenuTemplate({
  productName: 'Promptcut', packaged, language, toggleChat: noop, openProject: noop, reload: noop, devTools: noop, openSettings: noop,
  /* a build from source has neither updates nor a license */
  tabs: { open: noop, close: noop, reopen: noop, step: noop, pick: noop }, openLicense: updates ? noop : null,
  updates: updates ? { check: async () => {}, beta: false, setBeta: noop } : null,
}, platform);
/** every item the menu bar shows, submenus included (separators and the hidden ⌘1–⌘9 left out) */
const shown = (items) => items.flatMap((item) => (item.type === 'separator' || item.visible === false ? []
  : [item, ...(Array.isArray(item.submenu) ? shown(item.submenu) : [])]));

test('the menu speaks the page\'s language, else the system\'s as Studio picks it', () => {
  for (const [saved, system] of [['zh-CN', ['en-US']], [null, ['zh-Hans-CN']], ['ja', ['ko-KR']], [undefined, ['es-MX']]]) {
    assert.equal(appLanguage(saved, system), 'en');
  }
  const [app, file] = build('zh-CN', 'darwin');
  assert.ok(shown(app.submenu).some((item) => item.label === 'About Promptcut'));
  assert.equal(file.label, 'File');
});

test('every language names every item, Electron\'s role items too, on macOS and elsewhere', () => {
  const keys = Object.keys(MENU_WORDS.en).sort();
  assert.deepEqual(Object.keys(MENU_WORDS).sort(), [...LANGUAGES].sort());
  const used = new Set();
  for (const language of LANGUAGES) {
    const words = MENU_WORDS[language];
    assert.deepEqual(Object.keys(words).sort(), keys, language);
    for (const key of keys) assert.ok(words[key].trim(), `${language} ${key}`);
    const named = new Map(Object.entries(words).map(([key, text]) => [text.replaceAll('{name}', 'Promptcut'), key]));
    for (const platform of ['darwin', 'win32']) {
      const template = build(language, platform);
      if (platform === 'darwin') assert.equal(template[0].label, 'Promptcut');
      for (const item of shown(platform === 'darwin' ? template.slice(1) : template).concat(platform === 'darwin' ? shown(template[0].submenu) : [])) {
        assert.ok(named.has(item.label), `${language} ${platform}: "${item.label}" (${item.role ?? 'item'}) is not in its words`);
        used.add(named.get(item.label));
      }
    }
  }
  assert.deepEqual([...used].sort(), keys, 'every word is used');
});

test('Check for Updates is in the app menu on macOS, in Help elsewhere, and only in a packaged app\'s menu', () => {
  const labels = (template) => shown(template).map((item) => item.label);
  assert.ok(labels(build('ja', 'darwin')[0].submenu).includes('Check for Updates…'));
  assert.deepEqual(labels([build('ko', 'win32').at(-1)]), ['Help', 'Check for Updates…', 'Beta Updates', 'License…']);
  assert.ok(!labels(build('en', 'darwin', { updates: false })).includes('Check for Updates…'));
  assert.ok(!labels(build('en', 'win32', { updates: false })).includes('Help'));
  assert.ok(!labels(build('es', 'darwin', { packaged: true })).includes('Developer Tools'));
});

test('the update dialogs have every line in every language', async () => {
  const keys = Object.keys(UPDATE_DIALOG_WORDS.en).sort();
  const errors = Object.keys(UPDATE_DIALOG_WORDS.en.errors).sort();
  assert.deepEqual(Object.keys(UPDATE_DIALOG_WORDS).sort(), [...LANGUAGES].sort());
  for (const language of LANGUAGES) {
    const words = UPDATE_DIALOG_WORDS[language];
    assert.deepEqual(Object.keys(words).sort(), keys, language);
    assert.deepEqual(Object.keys(words.errors).sort(), errors, language);
  }
  const messages = [];
  const check = (state) => createManualUpdateCheck({
    controller: { check: async () => state, restart: async () => ({ ok: false, error: 'agent-busy' }) },
    showMessage: async (m) => { messages.push(m); return { response: 0 }; }, focusWindow: noop,
  });
  await check({ status: 'current', version: '0.2.3', channel: 'beta' })('zh-CN');
  await check({ status: 'downloading' })('ja');
  await check({ status: 'ready', availableVersion: '0.2.4' })('ko');
  await check({ status: 'error', error: 'offline' })('es');
  assert.deepEqual(messages.map((m) => m.message), [
    'Promptcut is up to date',
    'Downloading Promptcut',
    'Promptcut 0.2.4 is ready',
    'Not restarting yet',
    'Could not check for updates',
  ]);
  assert.equal(messages[0].detail, 'Version 0.2.3 (beta)');
  assert.deepEqual(messages[2].buttons, ['Restart', 'Later']);
  assert.equal(messages[3].detail, UPDATE_DIALOG_WORDS.en.errors['agent-busy']);
});

test('the paid app has License… beside About; updates with one channel have no Beta Updates', () => {
  const app = applicationMenuTemplate({
    productName: 'Promptcut', packaged: true, toggleChat: noop, openProject: noop, reload: noop, devTools: noop, openSettings: noop,
    tabs: { open: noop, close: noop, reopen: noop, step: noop, pick: noop }, openLicense: noop,
    updates: { check: async () => {}, beta: false, setBeta: null },
  }, 'darwin')[0];
  const labels = shown(app.submenu).map((item) => item.label);
  assert.deepEqual(labels.slice(0, 3), ['About Promptcut', 'License…', 'Check for Updates…']);
  assert.ok(!labels.includes('Beta Updates'));
});
