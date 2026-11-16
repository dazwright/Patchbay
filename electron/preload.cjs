const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  platform: process.platform,
  scanPcDrivers: () => ipcRenderer.invoke('scan-pc-drivers'),
  installWindowsDrivers: (params) => ipcRenderer.invoke('install-windows-drivers', params),
  installLocalInf: () => ipcRenderer.invoke('install-local-inf'),
  onPatchProgress: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('patch-progress', handler);
    return () => ipcRenderer.removeListener('patch-progress', handler);
  },
  getSdioStatus: () => ipcRenderer.invoke('get-sdio-status'),
  setupSdio: (opts) => ipcRenderer.invoke('setup-sdio', opts),
  syncSdioIndexes: () => ipcRenderer.invoke('sync-sdio-indexes'),
  autoCheckSdio: () => ipcRenderer.invoke('auto-check-sdio'),
  selectSdioFolder: () => ipcRenderer.invoke('select-sdio-folder'),
  setSdioExpertMode: (enabled) => ipcRenderer.invoke('set-sdio-expert-mode', enabled),
  launchSdioExpert: () => ipcRenderer.invoke('launch-sdio-expert'),
  onSdioProgress: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('sdio-progress', handler);
    return () => ipcRenderer.removeListener('sdio-progress', handler);
  },
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  openDeviceManager: () => ipcRenderer.invoke('open-device-manager'),
  openSystemProtection: () => ipcRenderer.invoke('open-system-protection'),
  runWingetUpgrade: (command) => ipcRenderer.invoke('run-winget-upgrade', command),
});
