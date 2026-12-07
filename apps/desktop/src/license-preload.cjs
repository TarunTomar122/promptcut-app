/** The license screen's (license.html, licensing.mjs): activate a key, open the page to buy one. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('license', {
  /* → { ok } | { ok: false, message, support }: `support`, offer the support link (a key in use on another Mac) */
  activate: (key) => ipcRenderer.invoke('license:activate', String(key ?? '')),
  /* the key already on this Mac, validated again → { ok } | { ok: false, message } */
  recheck: () => ipcRenderer.invoke('license:recheck'),
  buy: () => ipcRenderer.invoke('license:buy'),
  support: () => ipcRenderer.invoke('license:support'),
});
