/** The license screen's (license.html, licensing.mjs): activate a key, open the page to buy one. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('license', {
  /* → { ok } | { ok: false, message } */
  activate: (key) => ipcRenderer.invoke('license:activate', String(key ?? '')),
  buy: () => ipcRenderer.invoke('license:buy'),
});
