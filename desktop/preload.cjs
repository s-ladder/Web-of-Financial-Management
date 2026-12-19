const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fencunDesktop', {
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke('desktop:get-info'),
  switchMode: (mode) => ipcRenderer.invoke('desktop:switch-mode', mode),
  openDataDir: () => ipcRenderer.invoke('desktop:open-data-dir'),
  setTitleBarTheme: (theme) => ipcRenderer.send('desktop:set-titlebar-theme', theme),
});

function markDesktopDocument() {
  if (process.platform === 'win32' && document.documentElement) {
    document.documentElement.dataset.desktop = 'windows';
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', markDesktopDocument, { once: true });
} else {
  markDesktopDocument();
}
