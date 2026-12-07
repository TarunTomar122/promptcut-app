/**
 * The license gate of the packaged app (license.mjs has the rules): no key, or one that is no longer good, and the
 * license screen (license.html) shows instead of the app, saying why. At launch it comes before Studio starts; a
 * license that stops being good while the app is open hides the window and stops Studio (`onLock`, once no export
 * runs), and a key entered starts it again (`onUnlock`). The person's projects are never touched.
 *
 * Dev and preview builds have no gate. A packaged release whose product.json has no Dodo product ids opens for no key,
 * kept or typed (license.mjs `broken`).
 */
import { BrowserWindow, app, ipcMain, nativeTheme, shell } from 'electron';
import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LICENSE_WORDS, createDodo, createLicense, licenseFile } from './license.mjs';

/** how often the app asks itself whether a check is due (license.mjs: every 3 days, or the clock went back) */
const TICK_MS = 60 * 60_000;
const here = (path) => fileURLToPath(new URL(path, import.meta.url));

/** This Mac's hardware id, which the kept license is signed with (license.mjs `licenseFile`). */
function machineId() {
  try {
    const out = execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8', timeout: 3000 });
    return /"IOPlatformUUID" = "([^"]+)"/.exec(out)?.[1] ?? hostname();
  } catch { return hostname(); }
}

/**
 * @param {{ required: boolean, dataDir: string, productName: string, dodo: { mode?: string, productId?: string, businessId?: string, buyUrl?: string } | null,
 *           supportUrl?: string, updatesUrl?: string, seal: (text: string) => Buffer, unseal: (data: Buffer) => string,
 *           getWindow: () => Electron.BaseWindow | null, showMessage: (options: Electron.MessageBoxOptions) => Promise<{ response: number }>,
 *           onLock?: (stillLocked: () => boolean) => Promise<void>, onUnlock?: () => Promise<void> }} options
 */
export function startLicensing({ required, dataDir, productName, dodo, supportUrl = '', updatesUrl = '', seal, unseal, getWindow, showMessage, onLock = async () => {}, onUnlock = async () => {} }) {
  if (!required) return { ensure: async () => ({ ok: true, dismiss: () => {} }), credentials: () => null, show: null, close: () => {} };
  const license = createLicense({
    store: licenseFile({ file: join(dataDir, 'license.bin'), seal, unseal, machineId: machineId() }),
    dodo: createDodo({
      mode: dodo?.mode === 'test' ? 'test' : 'live', productId: dodo?.productId ?? '', businessId: dodo?.businessId ?? '',
      activateUrl: updatesUrl ? `${updatesUrl.replace(/\/+$/, '')}/activate` : '',
    }),
  });
  const buyUrl = /^https:\/\//.test(dodo?.buyUrl ?? '') ? dodo.buyUrl : '';
  /* product.json's `desktop.supportUrl`: a page or a mailto: link, offered when a key is in use on another Mac */
  const support = /^(https:\/\/|mailto:)/.test(supportUrl) ? supportUrl : '';
  const say = (reason) => (LICENSE_WORDS[reason] ?? LICENSE_WORDS.failed).replaceAll('{name}', productName);

  /** the license screen while it is up, and who waits for a key */
  let screen = null;
  let shownFor = null;
  let activated = null;
  const fromScreen = (event) => Boolean(screen) && event.sender === screen.webContents;
  ipcMain.handle('license:activate', async (event, key) => {
    if (!fromScreen(event)) return { ok: false };
    const result = await license.activate(key, hostname());
    if (!result.ok) return { ok: false, message: say(result.reason), support: result.reason === 'limit' && Boolean(support) };
    activated?.(true);
    return { ok: true };
  });
  /* "Check again": the kept key and instance validated with Dodo (never a new activation); only Dodo's yes opens */
  ipcMain.handle('license:recheck', async (event) => {
    if (!fromScreen(event)) return { ok: false };
    const result = await license.check();
    if (!result.ok || result.offline) return { ok: false, message: say(result.ok ? 'offline' : result.reason) };
    activated?.(true);
    return { ok: true };
  });
  ipcMain.handle('license:buy', (event) => { if (fromScreen(event) && buyUrl) void shell.openExternal(buyUrl); });
  ipcMain.handle('license:support', (event) => { if (fromScreen(event) && support) void shell.openExternal(support); });

  /**
   * Show the license screen with `reason`; resolves true once a key is activated (the screen is hidden, and
   * destroyed by `dismiss`, so the app is never without a window), false when it is closed without one.
   */
  function showScreen(reason) {
    if (screen && shownFor) { screen.show(); return shownFor; }
    screen = new BrowserWindow({
      width: 440, height: 300, show: false, resizable: false, maximizable: false, fullscreenable: false, title: productName,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#111114' : '#f4f4f5',
      webPreferences: { preload: here('./license-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const shown = screen;
    shown.once('ready-to-show', () => shown.show());
    const recheck = reason !== 'none' && license.state().key ? '1' : '';
    void shown.loadFile(here('./license.html'), { query: { name: productName, reason: say(reason), buy: buyUrl ? '1' : '', recheck } });
    shownFor = new Promise((done) => {
      activated = (ok) => { activated = null; shownFor = null; if (ok) shown.hide(); done(ok); };
      shown.on('closed', () => { screen = null; activated?.(false); });
    });
    return shownFor;
  }
  /* only once the app's window is there: the app is never without one, which would quit it */
  const dismiss = () => { if (getWindow() && screen && !screen.isDestroyed() && !screen.isVisible()) screen.destroy(); };

  /** A license that stopped being good while the app is open: its window hidden and Studio stopped, the screen over it. */
  async function lock(reason) {
    getWindow()?.hide();
    let ok = null;
    /* `stillLocked`: false once a key is in (or the screen closed), so a wait for an export ends */
    const stopping = onLock(() => ok === null);
    ok = await showScreen(reason);
    await stopping;
    if (!ok) { app.quit(); return; }
    await onUnlock();
    getWindow()?.show();
    dismiss();
  }
  const recheck = () => license.check().then((result) => { if (!result.ok && !screen) void lock(result.reason); });
  let timer = null;

  return {
    /**
     * At launch, before the window and Studio: `{ ok }` once there is a good license. A kept license within its 14 days
     * opens at once (a check that is due runs behind it, and locks the app if it must); a locked one is checked first,
     * and the screen shows when it is still not good. `dismiss` closes the screen once the app's own window is up.
     */
    async ensure() {
      timer ??= setInterval(() => { license.tick(); if (license.due() && !screen) void recheck(); }, TICK_MS);
      let { locked } = license.state();
      /* locked stays locked until Dodo says yes (not reaching it is no yes) */
      if (locked && locked !== 'none') {
        const result = await license.check();
        if (result.ok && !result.offline) locked = null;
      }
      if (!locked) {
        if (license.due()) void recheck();
        return { ok: true, dismiss };
      }
      return { ok: await showScreen(locked === 'none' ? 'none' : license.state().locked ?? 'offline'), dismiss };
    },
    credentials: license.credentials,
    /** License… in the menu: the key, masked, and Deactivate this Mac. */
    async show() {
      const { key } = license.state();
      const { response } = await showMessage({
        type: 'info', title: 'License', message: `${productName} is activated on this Mac`, detail: `License key: ${key ?? '—'}`,
        buttons: ['Done', 'Deactivate this Mac…'], defaultId: 0, cancelId: 0,
      });
      if (response !== 1) return;
      const sure = await showMessage({
        type: 'warning', title: 'License', message: `Deactivate ${productName} on this Mac?`,
        detail: 'This frees your key for another Mac. You can activate it here again later. Your projects stay as they are.',
        buttons: ['Deactivate', 'Cancel'], defaultId: 1, cancelId: 1,
      });
      if (sure.response !== 0) return;
      const result = await license.deactivate();
      if (!result.ok) { await showMessage({ type: 'warning', title: 'License', message: 'Couldn’t deactivate', detail: say(result.reason), buttons: ['OK'] }); return; }
      void lock('none');
    },
    close() { clearInterval(timer); },
  };
}
