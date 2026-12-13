/**
 * Updates, for the packaged app only, from one of two places:
 *
 * - electron-updater, reading the feed written into the app when it was built (scripts/release.mjs: the product's
 *   `desktop.updates`), on the channel chosen here (update-channel.mjs). It downloads a new version in the background,
 *   Studio's top bar offers Restart once it is ready (shell/bridge.ts `update`), and quitting installs it too. On macOS
 *   the next launch makes sure of it (update-launch.mjs).
 * - Promptcut's release server (product.json `desktop.updatesUrl`, `updatesUrl` here), for a licensed app Squirrel.Mac
 *   cannot update (not Apple-signed yet), with release-update.mjs as the feed. It looks at most once every 6 hours,
 *   across launches, and never retries sooner (the server stays in its free allowance); a click looks at once. Nothing
 *   downloads until the person clicks Update (`restart`): download and check it (its progress in the top bar) → wait
 *   while an agent works or Studio exports → swap the app's bundle for the new one → open again as the new version.
 *   Any failure says so and leaves the app as it was. The page's state has `ask: true` (Update, not Restart) and
 *   `failed` (the last click did not work).
 *
 * Either way update-controller.mjs says where it is, update-schedule.mjs when to look, and the menu's "Check for
 * Updates…" answers with a dialog (update-menu.mjs). logs/updates.log has what happened, state and versions only: no
 * URLs, no messages from the feed's host.
 */
import { BrowserWindow, app, autoUpdater as nativeUpdater, nativeTheme, powerMonitor, shell } from 'electron';
import electronUpdater from 'electron-updater';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUpdateController } from './update-controller.mjs';
import { HAND_OFF_SCRIPT, appBundle, clearPendingUpdate, installLanguage, installWords, pendingUpdate, readyToInstall, writePendingUpdate } from './update-launch.mjs';
import { UPDATE_CHANNELS, readUpdateChannel, useUpdateChannel, writeUpdateChannel } from './update-channel.mjs';
import { createManualUpdateCheck } from './update-menu.mjs';
import { scheduleUpdateChecks } from './update-schedule.mjs';
import { createReleaseFeed, replaceable, swapApp } from './release-update.mjs';

const { autoUpdater } = electronUpdater;
/** how often an Update waiting on an agent or an export looks again */
const BUSY_RETRY_MS = 5000;

/**
 * @param {{ updatesUrl?: string, bundleId?: string, credentials?: () => { key: string, instance: string, token?: string | null } | null,
 *           dataDir: string, productName: string, getWindow: () => Electron.BaseWindow | null,
 *           showMessage: (options: Electron.MessageBoxOptions) => Promise<{ response: number }>, onState: (state: object) => void,
 *           prepareRestart: () => Promise<{ ok: true } | { ok: false, error: string }>,
 *           beforeInstall: () => Promise<void> }} options
 * `prepareRestart` refuses a restart that would lose work; `beforeInstall` stops what quitting would otherwise stop,
 * so the quit that installs goes straight through.
 */
export function startUpdates({ updatesUrl = '', bundleId = '', credentials = () => null, dataDir, productName, getWindow, showMessage, onState, prepareRestart, beforeInstall }) {
  const server = Boolean(updatesUrl);
  /* run from source, or built with no update feed (electron-builder writes app-update.yml only with one) */
  if (!app.isPackaged || (!server && !existsSync(join(process.resourcesPath, 'app-update.yml')))) {
    /* `off`: this build never updates (Settings → About says so) */
    const off = { status: 'off', version: app.getVersion(), channel: 'stable', availableVersion: null, progress: 0, checkedAt: null, error: null };
    return {
      packaged: false, snapshot: () => off, check: async () => off, restart: async () => ({ ok: false, error: 'not-ready' }), manualCheck: null,
      installAtLaunch: async () => ({ installing: false, dismiss: () => {} }),
      channel: () => 'stable', setChannel: null, close: () => {},
    };
  }
  let channel = server ? 'stable' : readUpdateChannel(dataDir);
  const feed = server ? createReleaseFeed({ url: updatesUrl, credentials, version: app.getVersion(), bundleId, dir: join(dataDir, 'update') }) : autoUpdater;
  if (!server) {
    autoUpdater.logger = null;
    useUpdateChannel(autoUpdater, channel);
  }
  /** the last Update did not work (release server) */
  let failed = false;
  /* a new check starts clean: registered before the controller's, so the state it publishes says so */
  feed.on('checking-for-update', () => { failed = false; });
  const shown = (state) => (server ? { ...state, ask: true, failed, notes: state.availableVersion ? feed.notes().slice(0, 2000) : '' } : state);

  const logFile = join(dataDir, 'logs', 'updates.log');
  let logged = '';
  /** who else is told of each change (a launch that installs waits on it) */
  const listeners = new Set();
  const controller = createUpdateController({
    updater: feed,
    /* Squirrel.Mac's second step: only macOS has one */
    nativeUpdater: !server && process.platform === 'darwin' ? nativeUpdater : null,
    version: app.getVersion(),
    channel,
    onChange: (state) => {
      onState(shown(state));
      for (const listener of listeners) listener(state);
      /* the next launch on macOS checks that quitting installed it (update-launch.mjs) */
      if (!server && state.status === 'ready' && state.availableVersion && process.platform === 'darwin') writePendingUpdate(dataDir, state.availableVersion);
      /* a line when something changes, not one per percent downloaded */
      const entry = { status: state.status, version: state.version, target: state.availableVersion, channel: state.channel, error: state.error, failed };
      const line = JSON.stringify(entry);
      if (line === logged || state.status === 'downloading') return;
      logged = line;
      void appendFile(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`).catch(() => {});
    },
    prepareRestart,
    install: server ? async () => {
      const bundle = appBundle(process.execPath);
      /* the swap first: should it fail, nothing was stopped and the app goes on as it was, and the next Update
         downloads again (the swap undone has used the download up) */
      await swapApp({ current: bundle, next: /** @type {string} */ (feed.staged()), trash: (path) => shell.trashItem(path) })
        .catch((error) => { feed.unstage(); throw error; });
      await beforeInstall();
      /* opened again by the system once this process is gone (update-launch.mjs), from the new bundle */
      spawn('/bin/sh', ['-c', HAND_OFF_SCRIPT, 'promptcut-update', String(process.pid), bundle], { detached: true, stdio: 'ignore' }).unref();
      app.quit();
    } : async () => {
      await beforeInstall();
      try {
        autoUpdater.quitAndInstall();
      } catch {
        /* Studio and the agents are already stopped: a plain quit, which installs the update if it can (autoInstallOnAppQuit) */
        app.quit();
      }
    },
  });

  let updating = null;
  /** Update, clicked (release server): download it if it is not yet, then install once nothing would be lost. */
  function update() {
    updating ??= (async () => {
      failed = false;
      if (!(await replaceable(appBundle(process.execPath)))) {
        await showMessage({
          type: 'info', title: productName, message: `Move ${productName} to Applications to update`,
          detail: `Drag ${productName} into the Applications folder, open it from there, and click Update again.`, buttons: ['OK'],
        });
        return { ok: false, error: 'move' };
      }
      const { status, availableVersion } = controller.snapshot();
      if (availableVersion && !feed.staged()) {
        /* after a swap that failed it says 'ready': back to available, so the download shows its progress */
        if (status === 'ready') feed.emit('update-available', { version: availableVersion });
        try { await feed.downloadUpdate(); } catch (error) { failed = true; feed.emit('error', error); return { ok: false, error: 'failed' }; }
      }
      for (;;) {
        const result = await controller.restart();
        if (result.ok || !['agent-busy', 'exporting'].includes(result.error ?? '')) return result;
        await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS));
        if (controller.snapshot().status !== 'ready') return result;
      }
    })().finally(() => { updating = null; });
    return updating;
  }

  /* the release server's: at most every 6 hours, across launches too (update-checked.json); only a click looks sooner */
  const checkedFile = join(dataDir, 'update-checked.json');
  let last = 0;
  if (server) try { last = Number(JSON.parse(readFileSync(checkedFile, 'utf8')).at) || 0; } catch { /* never checked */ }
  const schedule = scheduleUpdateChecks({
    controller, quiet: server, last,
    onCheck: (at) => { if (server) try { writeFileSync(checkedFile, JSON.stringify({ at })); } catch { /* checked again sooner */ } },
  });
  const wake = () => schedule.wake();
  powerMonitor.on('resume', wake);

  const focus = () => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };

  return {
    packaged: true,
    snapshot: () => shown(controller.snapshot()),
    /** Check now, quietly (Settings → About shows what it finds); the menu's check answers with a dialog */
    check: controller.check,
    restart: server ? update : controller.restart,
    manualCheck: createManualUpdateCheck({
      controller: server ? { check: controller.check, restart: update } : controller, productName, showMessage, focusWindow: focus,
      offer: server ? {
        notes: feed.notes,
        present: () => {
          const win = getWindow();
          if (!win || win.isDestroyed()) return false;
          onState({ ...shown(controller.snapshot()), showOffer: true });
          return true;
        },
      } : null,
    }),
    channel: () => channel,
    /**
     * At launch, before the window (macOS, electron-updater): an update quitting should have installed and did not is
     * installed now, in a small window that says so, and the app opens again as the new version (`installing`). Not
     * ready again soon enough, the launch goes on as it is (its update downloads as usual): `dismiss` closes the window
     * once the app's own is up, so the app never has no window and quits.
     * @param {{ language?: string | null }} [options] the language Studio was last shown in
     */
    async installAtLaunch({ language = null } = {}) {
      const nothing = { installing: false, dismiss: () => {} };
      const version = !server && process.platform === 'darwin' ? pendingUpdate(dataDir, app.getVersion()) : null;
      if (!version) return nothing;
      const words = installWords(installLanguage(language, app.getPreferredSystemLanguages()), { name: productName, version });
      const window = new BrowserWindow({
        width: 380, height: 120, show: false, frame: false, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
        title: productName, backgroundColor: nativeTheme.shouldUseDarkColors ? '#111114' : '#e9e9eb',
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      window.once('ready-to-show', () => window.show());
      void window.loadFile(fileURLToPath(new URL('./installing.html', import.meta.url)), { query: words });
      const ready = await readyToInstall({ controller, subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } });
      if (ready && (await controller.restart()).ok) return { installing: true, dismiss: () => {} };
      /* tried once: from here it is the usual update, and the next ready one is noted again */
      try { clearPendingUpdate(dataDir); } catch { /* tried again next launch */ }
      window.hide();
      return { installing: false, dismiss: () => { if (!window.isDestroyed()) window.destroy(); } };
    },
    /**
     * Move to another channel and look there at once (electron-updater; the release server has one channel). Moving to
     * stable never downgrades: a beta build stays until stable passes it, and one already downloaded still installs.
     */
    setChannel: server ? null : (next) => {
      if (!UPDATE_CHANNELS.includes(next) || next === channel) return;
      channel = next;
      try { writeUpdateChannel(dataDir, channel); } catch { /* chosen for this run only */ }
      useUpdateChannel(autoUpdater, channel);
      controller.setChannel(channel);
      void controller.check();
    },
    close() {
      schedule.stop();
      powerMonitor.removeListener('resume', wake);
    },
  };
}
