/**
 * Updates from Promptcut's release server (product.json `desktop.updatesUrl`), for a licensed app that Squirrel.Mac
 * cannot update (it is not Apple-signed yet; updates.mjs is kept for when it is). The same controller, schedule and
 * menu check as updates.mjs, with release-update.mjs as the feed. By itself it looks at most once every 6 hours, across
 * launches, and never retries sooner (the server stays in its free allowance); a click looks at once. Nothing
 * downloads until the person clicks Update in the top bar or the menu's dialog (`restart`), which
 *
 *   downloads and checks the release (its progress in the top bar) → waits while an agent works or Studio exports →
 *   swaps the app's bundle for the new one → opens again as the new version.
 *
 * Any failure says so in the top bar and leaves the app as it was. The state the page gets has `ask: true` (shown as
 * Update, not Restart) and `failed` (the last click did not work). logs/updates.log as in updates.mjs.
 */
import { app, dialog, powerMonitor, shell } from 'electron';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createUpdateController } from './update-controller.mjs';
import { HAND_OFF_SCRIPT, appBundle } from './update-launch.mjs';
import { createManualUpdateCheck } from './update-menu.mjs';
import { scheduleUpdateChecks } from './update-schedule.mjs';
import { createReleaseFeed, swapApp } from './release-update.mjs';

/** how often a click waiting on an agent or an export looks again */
const BUSY_RETRY_MS = 5000;

/**
 * @param {{ updatesUrl: string, dataDir: string, productName: string, bundleId: string,
 *           credentials: () => { key: string, instance: string } | null, getWindow: () => Electron.BaseWindow | null,
 *           onState: (state: object) => void, prepareRestart: () => Promise<{ ok: true } | { ok: false, error: string }>,
 *           beforeInstall: () => Promise<void> }} options
 */
export function startLicensedUpdates({ updatesUrl, dataDir, productName, bundleId, credentials, getWindow, onState, prepareRestart, beforeInstall }) {
  const feed = createReleaseFeed({ url: updatesUrl, credentials, version: app.getVersion(), bundleId, dir: join(dataDir, 'update') });
  let failed = false;
  /* a new check starts clean: registered before the controller's, so the state it publishes says so */
  feed.on('checking-for-update', () => { failed = false; });

  const logFile = join(dataDir, 'logs', 'updates.log');
  let logged = '';
  const controller = createUpdateController({
    updater: feed,
    version: app.getVersion(),
    onChange: (state) => {
      onState({ ...state, ask: true, failed });
      const entry = { status: state.status, version: state.version, target: state.availableVersion, error: state.error, failed };
      const line = JSON.stringify(entry);
      if (line === logged || state.status === 'downloading') return;
      logged = line;
      void appendFile(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`).catch(() => {});
    },
    prepareRestart,
    install: async () => {
      const bundle = appBundle(process.execPath);
      /* the swap first: should it fail, nothing was stopped and the app goes on as it was */
      await swapApp({ current: bundle, next: /** @type {string} */ (feed.staged()), trash: (path) => shell.trashItem(path) });
      await beforeInstall();
      /* opened again by the system once this process is gone (update-launch.mjs), from the new bundle */
      spawn('/bin/sh', ['-c', HAND_OFF_SCRIPT, 'promptcut-update', String(process.pid), bundle], { detached: true, stdio: 'ignore' }).unref();
      app.quit();
    },
  });
  const publishFailure = (error) => { failed = true; feed.emit('error', error); };

  let updating = null;
  /** Update, clicked: download it if it is not yet, then install once nothing would be lost. */
  async function update() {
    updating ??= (async () => {
      failed = false;
      const { status, availableVersion } = controller.snapshot();
      if (status === 'available' || (status === 'error' && availableVersion)) {
        try { await feed.downloadUpdate(); } catch (error) { publishFailure(error); return { ok: false, error: 'failed' }; }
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

  /* at most every 6 hours, across launches too (update-checked.json): only a click looks sooner */
  const checkedFile = join(dataDir, 'update-checked.json');
  let last = 0;
  try { last = Number(JSON.parse(readFileSync(checkedFile, 'utf8')).at) || 0; } catch { /* never checked */ }
  const schedule = scheduleUpdateChecks({
    controller, quiet: true, last,
    onCheck: (at) => { try { writeFileSync(checkedFile, JSON.stringify({ at })); } catch { /* checked again sooner */ } },
  });
  const wake = () => schedule.wake();
  powerMonitor.on('resume', wake);
  const showMessage = (options) => {
    const win = getWindow();
    return win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);
  };
  const focus = () => {
    const win = getWindow();
    if (win && !win.isDestroyed()) { win.show(); win.focus(); }
  };

  return {
    packaged: true,
    snapshot: () => ({ ...controller.snapshot(), ask: true, failed }),
    check: controller.check,
    restart: update,
    manualCheck: createManualUpdateCheck({ controller: { check: controller.check, restart: update }, productName, showMessage, focusWindow: focus, offer: { notes: feed.notes } }),
    installAtLaunch: async () => ({ installing: false, dismiss: () => {} }),
    channel: () => 'stable',
    /* one channel: no Beta Updates */
    setChannel: null,
    close() {
      schedule.stop();
      powerMonitor.removeListener('resume', wake);
    },
  };
}
