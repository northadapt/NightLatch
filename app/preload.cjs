const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('macApp', {
  setTheme: (name) => ipcRenderer.send('theme', name),
  setLocked: (locked) => ipcRenderer.send('locked', locked),
  // main asks, the page answers
  onQuick: (fn) => ipcRenderer.on('quick', async (_e, n, ask) => {
    let answer;
    try { answer = await fn(ask); } catch (e) { answer = { error: e.message }; }
    ipcRenderer.send('quick-answer', n, answer);
  }),
  onCommand: (fn) => ipcRenderer.on('command', (_e, name) => fn(name)),
});
