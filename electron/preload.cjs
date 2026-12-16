/**
 * @fileoverview Electron preload bridge (`window.electronAPI`).
 *
 * Runs with `contextIsolation: true` and `nodeIntegration: false` so the React
 * renderer has zero direct Node.js or filesystem access. Every exposed method
 * maps 1-to-1 to an `ipcMain.handle` channel in `electron/main.cjs` and MUST
 * stay strictly in sync with `ElectronAPI` in `src/types/electron.d.ts`
 * (enforced by `tests/core/sdio.test.ts`).
 */

const { contextBridge, ipcRenderer } = require('electron');

/**
 * Helper to subscribe to a one-way main -> renderer IPC event channel and return
 * an unsubscribe callback suitable for React `useEffect` cleanup.
 */
function subscribeChannel(channel, callback) {
  const handler = (_event, data) => callback(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  platform: process.platform,

  // Hardware discovery & driver update installation
  scanPcDrivers: () => ipcRenderer.invoke('scan-pc-drivers'),
  installWindowsDrivers: (params) => ipcRenderer.invoke('install-windows-drivers', params),
  installLocalInf: (opts) => ipcRenderer.invoke('install-local-inf', opts),
  onPatchProgress: (callback) => subscribeChannel('patch-progress', callback),

  // Snappy Driver Installer Origin (SDIO) DriverPack management
  getSdioStatus: () => ipcRenderer.invoke('get-sdio-status'),
  setupSdio: (opts) => ipcRenderer.invoke('setup-sdio', opts),
  syncSdioIndexes: () => ipcRenderer.invoke('sync-sdio-indexes'),
  autoCheckSdio: () => ipcRenderer.invoke('auto-check-sdio'),
  selectSdioFolder: () => ipcRenderer.invoke('select-sdio-folder'),
  setSdioExpertMode: (enabled) => ipcRenderer.invoke('set-sdio-expert-mode', enabled),
  launchSdioExpert: () => ipcRenderer.invoke('launch-sdio-expert'),
  onSdioProgress: (callback) => subscribeChannel('sdio-progress', callback),

  // Safe external URLs & native Windows maintenance tools
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  openDeviceManager: () => ipcRenderer.invoke('open-device-manager'),
  openSystemProtection: () => ipcRenderer.invoke('open-system-protection'),
  runWingetUpgrade: (command) => ipcRenderer.invoke('run-winget-upgrade', command),

  // Section 2: Driver Health & Stability Diagnostics
  scanDriverHealth: (opts) => ipcRenderer.invoke('scan-driver-health', opts),
  restartPnpDevice: (deviceId) => ipcRenderer.invoke('restart-pnp-device', deviceId),

  // Section 3: Disk Usage & Safe Cleaner
  scanDiskUsage: (opts) => ipcRenderer.invoke('scan-disk-usage', opts),
  analyzeFolderUsage: (rootPath, opts) => ipcRenderer.invoke('analyze-folder-usage', rootPath, opts),
  runDiskCleanup: (request) => ipcRenderer.invoke('run-disk-cleanup', request),
  onDiskProgress: (callback) => subscribeChannel('disk-progress', callback),

  // Section 4: Installed Apps Manager
  scanInstalledApps: (opts) => ipcRenderer.invoke('scan-installed-apps', opts),
  uninstallApps: (request) => ipcRenderer.invoke('uninstall-apps', request),
  cleanAppLeftovers: (request) => ipcRenderer.invoke('clean-app-leftovers', request),
  onAppProgress: (callback) => subscribeChannel('app-progress', callback),

  // Section 5: Browser Cookie Cleaner
  scanBrowserCookies: () => ipcRenderer.invoke('scan-browser-cookies'),
  cleanBrowserCookies: (request) => ipcRenderer.invoke('clean-browser-cookies', request),
  onCookieProgress: (callback) => subscribeChannel('cookie-progress', callback),
});
