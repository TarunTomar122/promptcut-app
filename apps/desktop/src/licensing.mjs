/**
 * The license gate of the packaged app (license.mjs has the rules): no key, or one that is no longer good, and the
 * license screen (license.html) shows instead of the app, saying why. It never touches the person's projects: a
 * license screen over an open app only hides the window, and anything running goes on.
 *
 * Dev and preview builds, and a build whose product has no `desktop.dodo`, have no gate.
 */
import { BrowserWindow, app, dialog, ipcMain, nativeTheme, shell } from 'electron';
import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LICENSE_WORDS, createDodo, createLicense, licenseFile } from './license.mjs';

/** how often the app asks itself whether a check is due (license.mjs: every 3 days, hourly while offline) */
const TICK_MS = 60 * 60_000;
/** how long a launch waits for the first check before it opens anyway (the check goes on behind it) */
const LAUNCH_WAIT_MS = 3000;
const here = (path) => fileURLToPath(new URL(path, import.meta.url));

/** The Mac's name as its owner set it (System Settings → General → Sharing), for Dodo's list of activations. */
function macName() {
  try { return execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2000 }).trim() || hostname(); } catch { return hostname(); }
}

/**
 * @param {{ required: boolean, dataDir: string, productName: string, dodo: { mode?: string, productId?: string, businessId?: string, buyUrl?: string } | null, supportUrl?: string,
 *           seal: (text: string) => Buffer, unseal: (data: Buffer) => string, getWindow: () => Electron.BaseWindow | null }} options
 */
export function startLicensing({ required, dataDir, productName, dodo, supportUrl = '', seal, unseal, getWindow }) {
  if (!required) return { required: false, ensure: async () => ({ ok: true, dismiss: () => {} }), credentials: () => null, show: null, close: () => {} };
  const license = createLicense({
    store: licenseFile({ file: join(dataDir, 'license.bin'), seal, unseal }),
    dodo: createDodo({ mode: dodo?.mode === 'test' ? 'test' : 'live', productId: dodo?.productId ?? '', businessId: dodo?.businessId ?? '' }),
  });
  const buyUrl = /^https:\/\//.test(dodo?.buyUrl ?? '') ? dodo.buyUrl : '';
  /* product.json's `desktop.supportUrl`: a page or a mailto: link, offered when a key is in use on another Mac */
  const support = /^(https:\/\/|mailto:)/.test(supportUrl) ? supportUrl : '';
  const say = (reason) => (LICENSE_WORDS[reason] ?? LICENSE_WORDS.failed).replaceAll('{name}', productName);

  /** the license screen while it is up, and who waits for a key */
  let screen = null;
  let shownFor = null;
  let activated = null;
  ipcMain.handle('license:activate', async (event, key) => {
    if (!screen || event.sender !== screen.webContents) return { ok: false };
    const result = await license.activate(key, macName());
    if (!result.ok) return { ok: false, message: say(result.reason), support: result.reason === 'limit' && Boolean(support) };
    activated?.(true);
    return { ok: true };
  });
  ipcMain.handle('license:buy', (event) => {
    if (screen && event.sender === screen.webContents && buyUrl) void shell.openExternal(buyUrl);
  });
  ipcMain.handle('license:support', (event) => {
    if (screen && event.sender === screen.webContents && support) void shell.openExternal(support);
  });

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
    void shown.loadFile(here('./license.html'), { query: { name: productName, reason: say(reason), buy: buyUrl ? '1' : '' } });
    shownFor = new Promise((done) => {
      activated = (ok) => { activated = null; shownFor = null; if (ok) shown.hide(); done(ok); };
      shown.on('closed', () => { screen = null; activated?.(false); });
    });
    return shownFor;
  }
  /* only once the app's window is there: the app is never without one, which would quit it */
  const dismiss = () => { if (getWindow() && screen && !screen.isDestroyed() && !screen.isVisible()) screen.destroy(); };

  /** A license that stopped being good while the app is open: its window hidden, the screen over it. */
  async function lock(reason) {
    getWindow()?.hide();
    const ok = await showScreen(reason);
    getWindow()?.show();
    /* closed without a key: quit, which asks first while Studio exports (that question needs the window) */
    if (ok) dismiss(); else app.quit();
  }
  const lockUnless = (result) => { if (!result.ok && !screen) void lock(result.reason); };
  const recheck = () => license.check().then(lockUnless);
  let timer = null;

  return {
    required: true,
    /**
     * At launch, before the window: `{ ok }` once there is a good license. The license is checked first; within the
     * grace period the app opens after LAUNCH_WAIT_MS at most (no answer yet: the check goes on, and locks the app if
     * it must). The screen shows when the license is not good. `dismiss` closes it once the app's own window is up.
     */
    async ensure() {
      /* a lock the person stepped past (they kept working rather than quit during an export) comes back */
      timer ??= setInterval(() => { if ((license.due() || license.state().locked) && !screen) void recheck(); }, TICK_MS);
      if (!license.state().locked) {
        const checking = license.check();
        const quick = await Promise.race([checking, new Promise((resolve) => setTimeout(resolve, LAUNCH_WAIT_MS, null))]);
        if (!quick) { void checking.then(lockUnless); return { ok: true, dismiss }; }
        if (quick.ok) return { ok: true, dismiss };
      } else if (license.state().locked !== 'none') {
        const result = await license.check();
        if (result.ok) return { ok: true, dismiss };
      }
      const ok = await showScreen(license.state().locked ?? 'none');
      return { ok, dismiss };
    },
    credentials: license.credentials,
    /** License… in the menu: the key, masked, and Deactivate this Mac. */
    async show() {
      const win = getWindow();
      const ask = (options) => (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
      const { key } = license.state();
      const { response } = await ask({
        type: 'info', title: 'License', message: `${productName} is activated on this Mac`, detail: `License key: ${key ?? '—'}`,
        buttons: ['Done', 'Deactivate this Mac…'], defaultId: 0, cancelId: 0,
      });
      if (response !== 1) return;
      const sure = await ask({
        type: 'warning', title: 'License', message: `Deactivate ${productName} on this Mac?`,
        detail: 'This frees your key for another Mac. You can activate it here again later. Your projects stay as they are.',
        buttons: ['Deactivate', 'Cancel'], defaultId: 1, cancelId: 1,
      });
      if (sure.response !== 0) return;
      const result = await license.deactivate();
      if (!result.ok) { await ask({ type: 'warning', title: 'License', message: 'Couldn’t deactivate', detail: say(result.reason), buttons: ['OK'] }); return; }
      void lock('none');
    },
    close() { clearInterval(timer); },
  };
}
