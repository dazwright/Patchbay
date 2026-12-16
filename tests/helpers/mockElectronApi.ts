/**
 * @fileoverview Shared `window.electronAPI` mock factory for offline Vitest UI tests.
 *
 * Keeps every IPC method from `src/types/electron.d.ts` stubbed with safe,
 * deterministic defaults so React component tests never touch real WMI,
 * `pnputil.exe`, SDIO, or the Windows filesystem.
 */

import { vi } from 'vitest';
import type { ElectronAPI, SdioStatus } from '../../src/types/electron';

/** Baseline healthy SDIO status fixture reused across UI test suites. */
export const defaultMockSdioStatus: SdioStatus = {
  installed: true,
  sdioDir: 'C:\\SDIO',
  exePath: 'C:\\SDIO\\SDIO_x64_R891.exe',
  version: 'R891',
  expertMode: true,
  indexCount: 117,
  packCount: 4,
  packFiles: ['DP_Video_nVIDIA-NT_25010.7z'],
  indexesDir: 'C:\\SDIO\\indexes',
  driversDir: 'C:\\SDIO\\drivers',
  lastIndexSync: '2026-12-01T10:00:00.000Z',
};

/**
 * Creates a complete `ElectronAPI` test double with Vitest spies for every
 * IPC channel. Pass `overrides` to simulate specific scan results, failures,
 * or UAC cancellations.
 */
export function createMockElectronApi(overrides: Partial<ElectronAPI> = {}): ElectronAPI {
  return {
    isElectron: true,
    platform: 'win32',
    scanPcDrivers: vi.fn().mockResolvedValue({ drivers: [], pendingUpdates: [] }),
    installWindowsDrivers: vi.fn().mockResolvedValue({ success: true, results: [], logs: [] }),
    installLocalInf: vi.fn().mockResolvedValue({ success: true }),
    onPatchProgress: vi.fn().mockReturnValue(() => {}),
    getSdioStatus: vi.fn().mockResolvedValue(defaultMockSdioStatus),
    setupSdio: vi.fn().mockResolvedValue({ success: true, status: defaultMockSdioStatus }),
    syncSdioIndexes: vi.fn().mockResolvedValue({ success: true, status: defaultMockSdioStatus }),
    autoCheckSdio: vi.fn().mockResolvedValue({ success: true, status: defaultMockSdioStatus }),
    selectSdioFolder: vi.fn().mockResolvedValue({ success: true, status: defaultMockSdioStatus }),
    setSdioExpertMode: vi.fn().mockResolvedValue(defaultMockSdioStatus),
    launchSdioExpert: vi.fn().mockResolvedValue({ success: true }),
    onSdioProgress: vi.fn().mockReturnValue(() => {}),
    openExternal: vi.fn().mockResolvedValue(true),
    openDeviceManager: vi.fn().mockResolvedValue(true),
    openSystemProtection: vi.fn().mockResolvedValue(true),
    runWingetUpgrade: vi.fn().mockResolvedValue(true),
    scanDriverHealth: vi.fn().mockResolvedValue({
      scannedAt: '2026-12-12T10:00:00.000Z',
      lookbackDays: 30,
      status: 'ok',
      warnings: [],
      summary: {
        stabilityScore: 100,
        status: 'healthy',
        faultingDeviceCount: 0,
        crashEventCount: 0,
        tdrResetCount: 0,
        minidumpCount: 0,
        scoreDeductions: [],
      },
      faultingDevices: [],
      crashEvents: [],
      minidumps: [],
    }),
    restartPnpDevice: vi.fn().mockResolvedValue({
      success: true,
      deviceId: 'PCI\\VEN_10DE&DEV_2704',
      message: 'Device restarted.',
    }),
    scanDiskUsage: vi.fn().mockResolvedValue({
      scannedAt: '2026-12-12T10:00:00.000Z',
      status: 'ok',
      volumes: [],
      categories: [],
      totalReclaimableBytes: 0,
      warnings: [],
    }),
    analyzeFolderUsage: vi.fn().mockResolvedValue(null),
    runDiskCleanup: vi.fn().mockResolvedValue({
      success: true,
      dryRun: true,
      totalBytesFreed: 0,
      totalItemsRemoved: 0,
      totalSkippedLocked: 0,
      outcomes: [],
      logs: [],
    }),
    onDiskProgress: vi.fn().mockReturnValue(() => {}),
    scanInstalledApps: vi.fn().mockResolvedValue({
      scannedAt: '2026-12-13T09:30:00.000Z',
      status: 'ok',
      apps: [],
      totalInstalledCount: 0,
      bloatwareCount: 0,
      protectedHiddenCount: 0,
      totalEstimatedBytes: 0,
      wingetAvailable: true,
      warnings: [],
    }),
    uninstallApps: vi.fn().mockResolvedValue({
      success: true,
      outcomes: [],
      leftovers: [],
      logs: [],
    }),
    cleanAppLeftovers: vi.fn().mockResolvedValue({
      success: true,
      dryRun: false,
      totalBytesFreed: 0,
      totalItemsRemoved: 0,
      totalSkippedLocked: 0,
      outcomes: [],
      logs: [],
    }),
    onAppProgress: vi.fn().mockReturnValue(() => {}),
    scanBrowserCookies: vi.fn().mockResolvedValue({
      scannedAt: '2026-12-16T15:40:00.000Z',
      status: 'ok',
      profiles: [],
      sites: [],
      totalSites: 0,
      totalCookies: 0,
      trackerSiteCount: 0,
      staleSiteCount: 0,
      runningBrowsers: [],
      warnings: [],
    }),
    cleanBrowserCookies: vi.fn().mockResolvedValue({
      success: true,
      dryRun: true,
      mode: 'all',
      totalSitesCleaned: 0,
      totalCookiesRemoved: 0,
      totalSkippedRunning: 0,
      totalSkippedLocked: 0,
      outcomes: [],
      logs: [],
    }),
    onCookieProgress: vi.fn().mockReturnValue(() => {}),
    ...overrides,
  };
}
