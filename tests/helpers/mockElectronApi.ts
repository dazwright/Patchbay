import { vi } from 'vitest';
import type { ElectronAPI, SdioStatus } from '../../src/types/electron';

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
    ...overrides,
  };
}
