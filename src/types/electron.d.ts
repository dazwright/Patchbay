export interface ElectronScanPayload {
  hostname?: string;
  os?: string;
  cpu?: string;
  memoryGb?: number;
  gpu?: string;
  motherboard?: string;
  bios?: string;
  drivers?: Record<string, unknown>[];
}

export interface ElectronAPI {
  isElectron: boolean;
  platform: string;
  scanPcDrivers: () => Promise<ElectronScanPayload>;
  openExternal: (url: string) => Promise<boolean>;
  openDeviceManager: () => Promise<boolean>;
  openSystemProtection: () => Promise<boolean>;
  runWingetUpgrade: (command: string) => Promise<boolean>;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}
