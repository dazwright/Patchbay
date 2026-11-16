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
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  openDeviceManager: () => ipcRenderer.invoke('open-device-manager'),
  openSystemProtection: () => ipcRenderer.invoke('open-system-protection'),
  runWingetUpgrade: (command) => ipcRenderer.invoke('run-winget-upgrade', command),
});
