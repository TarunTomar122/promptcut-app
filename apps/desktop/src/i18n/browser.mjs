/**
 * What the app's browser (browser.mjs) asks and says in the system's own dialogs and menus, where no page can draw
 * over it or answer for the person. `{host}` is the site's host, `{name}` a file's name.
 */
export const BROWSER_WORDS = {
  en: {
    ask: {
      camera: 'Let {host} use your camera?',
      microphone: 'Let {host} use your microphone?',
      'camera+microphone': 'Let {host} use your camera and microphone?',
      notifications: 'Let {host} show notifications?',
      'clipboard-read': 'Let {host} read what you copied?',
    },
    allow: 'Allow', deny: 'Don’t Allow', remember: 'Remember for this site',
    outside: 'Open this link in another app?', open: 'Open', cancel: 'Cancel',
    risky: '“{name}” can run programs on this computer', riskyDetail: 'Keep it only if you trust {host}.', keep: 'Keep', discard: 'Don’t Download',
    send: '{agent} wants to send a form on {host}', sendTo: 'To {address}', sendButton: 'By {button}', sendFields: 'What it sends:', sendYes: 'Send', sendNo: 'Don’t Send', agent: 'The agent',
    menu: { back: 'Back', forward: 'Forward', reload: 'Reload', openLink: 'Open Link in New Tab', copyLink: 'Copy Link', copyImage: 'Copy Image Address', cut: 'Cut', copy: 'Copy', paste: 'Paste' },
  },
};
