export interface WuaPendingDriverUpdate {
  UpdateID: string;
  Title: string;
  Description?: string;
  DriverClass?: string;
  DriverManufacturer?: string;
  DriverModel?: string;
  DriverProvider?: string;
  DriverVerDate?: string;
  DriverHardwareID?: string;
  MaxDownloadSize?: number;
  MsrcSeverity?: string;
  RebootRequired?: boolean;
  SupportUrl?: string;
  KBArticleIDs?: string[];
}

export interface CatalogDriverMatch {
  queryKey: string;
  updateId: string;
  title: string;
  products: string;
  classification: string;
  lastUpdated: string;
  version: string;
  size: string;
}

export interface ElectronScanPayload {
  hostname?: string;
  os?: string;
  osBuildNumber?: number;
  cpu?: string;
  memoryGb?: number;
  gpu?: string;
  motherboard?: string;
  bios?: string;
  drivers?: Record<string, unknown>[];
  pendingUpdates?: WuaPendingDriverUpdate[];
  wuaStatus?: 'ok' | 'unavailable';
  wuaError?: string;
  catalogMatches?: CatalogDriverMatch[];
  catalogStatus?: 'ok' | 'partial' | 'unavailable';
  catalogCheckedCount?: number;
}

export interface PatchProgressEvent {
  type: 'step' | 'node' | 'log';
  target?: string;
  status?: string;
  message: string;
}

export interface InstallTargetSpec {
  id: string;
  name: string;
  source: 'windows_update' | 'ms_catalog';
  updateId: string;
}

export interface DriverInstallOutcome {
  updateId: string;
  title: string;
  resultCode: number;
  hresult?: string;
  rebootRequired: boolean;
  status: 'done' | 'reboot_required' | 'failed';
  message: string;
}

export interface InstallDriversResult {
  success: boolean;
  canceledByUser?: boolean;
  restorePointStatus?: 'created' | 'recent_exists' | 'skipped' | 'failed';
  restorePointMessage?: string;
  rebootRequired?: boolean;
  results: DriverInstallOutcome[];
  logs: string[];
  error?: string;
}

export interface InstallInfResult {
  success: boolean;
  canceledByUser?: boolean;
  infPath?: string;
  output?: string;
  error?: string;
}

export interface ElectronAPI {
  isElectron: boolean;
  platform: string;
  scanPcDrivers: () => Promise<ElectronScanPayload>;
  installWindowsDrivers: (params: {
    targets: InstallTargetSpec[];
    createRestorePoint: boolean;
  }) => Promise<InstallDriversResult>;
  installLocalInf: () => Promise<InstallInfResult>;
  onPatchProgress: (cb: (event: PatchProgressEvent) => void) => () => void;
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
