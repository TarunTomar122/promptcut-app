/**
 * What the dialogs of "Check for Updates…" say (update-menu.mjs), in each of Studio's languages. `errors` has one
 * line for each code of the update controller's `error`; Studio's top bar has its own words (its i18n, `update`).
 */
export const UPDATE_DIALOG_WORDS = {
  en: {
    title: 'Check for Updates', ok: 'OK', restart: 'Restart', later: 'Later',
    upToDate: '{name} is up to date', version: 'Version {version}', betaVersion: 'Version {version} (beta)',
    ready: '{name} {version} is ready', readyDetail: 'Restart now to update, or it installs when you quit and opens as the new version next time.',
    notRestarting: 'Not restarting yet',
    available: '{name} {version} is available', availableDetail: 'Update now? {name} restarts when it’s done.', update: 'Update',
    updatingDetail: 'Keep working. {name} restarts by itself when it’s ready.',
    downloading: 'Downloading {name} {version}', downloadingDetail: 'It downloads in the background: keep working. A Restart button appears at the top left when it is ready.',
    failed: 'Could not check for updates', failedDetail: '{error} {name} also tries again by itself.',
    errors: {
      offline: 'Could not reach the update service. Check your connection and try again.',
      paused: 'Updates are paused for a bit. Your app keeps working.',
      unsure: 'Couldn’t tell if {name} is busy. Finish or save your work, then try again.',
      unavailable: 'Updates are unavailable right now. Please try again later.',
      failed: 'Could not complete the update. Please try again later.',
      'agent-busy': 'An agent is still working. Restart when it has finished.',
      exporting: 'An export is running. Restart when it has finished.',
      'install-failed': 'Could not install the update. Quit {name} and open it again to install it.',
    },
  },
};
