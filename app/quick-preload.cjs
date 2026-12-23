const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('quick', {
  ask: (what) => ipcRenderer.invoke('quick-ask', what),
  height: (n) => ipcRenderer.send('quick-height', n),
  hide: () => ipcRenderer.send('quick-hide'),
  unlock: () => ipcRenderer.send('quick-unlock'),
  onShow: (fn) => ipcRenderer.on('quick-show', () => fn()),
});
