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

export interface SdioDriverCandidate {
  packName: string;
  packCached: boolean;
  infPath: string;
  infName: string;
  version: string;
  date: string;
  provider: string;
  catalogFile: string;
  displayName?: string;
  matchedHwid: string;
  matchTier: 'exact_hwid' | 'base_hwid' | 'compatible_id';
  verCmp: number;
}

export interface SdioExpertDeviceInfo {
  deviceStatus?: string;
  scoreHex?: string;
  signature?: string;
  installedInfFull?: string;
  allHardwareIds: string[];
  compatibleIds: string[];
  candidates: SdioDriverCandidate[];
}

export interface SdioStatus {
  installed: boolean;
  sdioDir: string | null;
  exePath: string | null;
  version: string | null;
  expertMode: boolean;
  indexCount: number;
  packCount: number;
  packFiles: string[];
  indexesDir: string | null;
  driversDir: string | null;
  lastIndexSync: string | null;
}

export interface SdioSetupResult {
  success: boolean;
  canceledByUser?: boolean;
  newPacksFound?: boolean;
  updatedIndexFiles?: string[];
  status: SdioStatus;
  logs?: string[];
  error?: string;
}

export interface SdioProgressEvent {
  type: 'step' | 'log';
  message: string;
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
  sdioStatus?: SdioStatus;
  sdioScanRan?: boolean;
  sdioMatchesByDeviceKey?: Record<string, SdioDriverCandidate>;
  sdioExpertByDeviceKey?: Record<string, SdioExpertDeviceInfo>;
  sdioMatchedCount?: number;
  sdioUpdateCount?: number;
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
  source: 'windows_update' | 'ms_catalog' | 'sdio_pack';
  updateId: string;
  packName?: string;
  infPath?: string;
}

export interface DriverInstallOutcome {
  updateId: string;
  title: string;
  resultCode: number;
  hresult?: string;
  rebootRequired: boolean;
  status: 'done' | 'reboot_required' | 'failed';
  sha256?: string;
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
  sha256?: string;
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
  getSdioStatus: () => Promise<SdioStatus>;
  setupSdio: (opts?: { syncIndexes?: boolean }) => Promise<SdioSetupResult>;
  syncSdioIndexes: () => Promise<SdioSetupResult>;
  autoCheckSdio: () => Promise<SdioSetupResult>;
  selectSdioFolder: () => Promise<SdioSetupResult>;
  setSdioExpertMode: (enabled: boolean) => Promise<SdioStatus>;
  launchSdioExpert: () => Promise<{ success: boolean; error?: string } | boolean>;
  onSdioProgress: (cb: (event: SdioProgressEvent) => void) => () => void;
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
