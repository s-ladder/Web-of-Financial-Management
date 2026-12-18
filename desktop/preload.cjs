const { contextBridge, ipcRenderer } = require('electron');

if (process.platform === 'win32') {
  document.documentElement.dataset.desktop = 'windows';
}

contextBridge.exposeInMainWorld('fencunDesktop', {
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke('desktop:get-info'),
  switchMode: (mode) => ipcRenderer.invoke('desktop:switch-mode', mode),
  openDataDir: () => ipcRenderer.invoke('desktop:open-data-dir'),
  setTitleBarTheme: (theme) => ipcRenderer.send('desktop:set-titlebar-theme', theme),
});
