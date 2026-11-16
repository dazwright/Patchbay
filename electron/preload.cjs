const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  platform: process.platform,
  scanPcDrivers: () => ipcRenderer.invoke('scan-pc-drivers'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  openDeviceManager: () => ipcRenderer.invoke('open-device-manager'),
  openSystemProtection: () => ipcRenderer.invoke('open-system-protection'),
  runWingetUpgrade: (command) => ipcRenderer.invoke('run-winget-upgrade', command),
});
