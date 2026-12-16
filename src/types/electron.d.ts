/**
 * @fileoverview Shared TypeScript definitions for the `window.electronAPI` IPC bridge.
 *
 * Every property on {@link ElectronAPI} must match `electron/preload.cjs`
 * (verified automatically by `tests/core/sdio.test.ts`).
 */

import type { DriverHealthScanPayload, RestartDeviceResult } from './health';
import type {
  DiskCleanupRequest,
  DiskCleanupResult,
  DiskProgressEvent,
  DiskScanPayload,
  FolderUsageNode,
} from './disk';
import type {
  AppLeftoverCleanupRequest,
  AppLeftoverCleanupResult,
  AppProgressEvent,
  AppUninstallRequest,
  AppUninstallResult,
  InstalledAppsScanPayload,
} from './apps';
import type {
  CookieCleanupRequest,
  CookieCleanupResult,
  CookieProgressEvent,
  CookieScanPayload,
} from './cookies';

/** Pending driver update entry returned by the Windows Update Agent (WUA) COM API. */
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

/** Compatible newer driver package resolved from Microsoft Update Catalog search results. */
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

/** Single candidate driver entry matched inside an SDIO DriverPack index. */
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
  /** Version comparison against installed driver: `1` newer, `0` equal, `-1` older. */
  verCmp: number;
}

/** Deep Expert Mode device diagnostics exported by SDIO's `writedevicelist`. */
export interface SdioExpertDeviceInfo {
  deviceStatus?: string;
  scoreHex?: string;
  signature?: string;
  installedInfFull?: string;
  allHardwareIds: string[];
  compatibleIds: string[];
  candidates: SdioDriverCandidate[];
}

/** Installation and index readiness snapshot for local SDIO integration. */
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

/** Result returned by SDIO setup, index sync, auto-check, or folder selection IPC handlers. */
export interface SdioSetupResult {
  success: boolean;
  canceledByUser?: boolean;
  newPacksFound?: boolean;
  updatedIndexFiles?: string[];
  status: SdioStatus;
  logs?: string[];
  error?: string;
}

/** Streaming progress message emitted on the `sdio-progress` IPC channel. */
export interface SdioProgressEvent {
  type: 'step' | 'log';
  message: string;
}

/** Combined payload returned by `scan-pc-drivers` (WMI + WUA + MS Catalog + SDIO). */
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

/** Streaming status update emitted on `patch-progress` during elevated installs. */
export interface PatchProgressEvent {
  type: 'step' | 'node' | 'log';
  target?: string;
  status?: string;
  message: string;
}

/** Normalized installation specification sent from renderer to `install-windows-drivers`. */
export interface InstallTargetSpec {
  id: string;
  name: string;
  source: 'windows_update' | 'ms_catalog' | 'sdio_pack';
  updateId: string;
  packName?: string;
  infPath?: string;
}

/** Per-driver outcome reported after an elevated installation pass finishes. */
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

/** Aggregate result returned by `install-windows-drivers`. */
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

/** Result returned by `install-local-inf` (`pnputil.exe /add-driver ... /install`). */
export interface InstallInfResult {
  success: boolean;
  canceledByUser?: boolean;
  infPath?: string;
  sha256?: string;
  output?: string;
  error?: string;
}

/** Typed contract exposed to the renderer at `window.electronAPI`. */
export interface ElectronAPI {
  isElectron: boolean;
  platform: string;
  scanPcDrivers: () => Promise<ElectronScanPayload>;
  installWindowsDrivers: (params: {
    targets: InstallTargetSpec[];
    createRestorePoint: boolean;
  }) => Promise<InstallDriversResult>;
  installLocalInf: (opts?: { createRestorePoint?: boolean }) => Promise<InstallInfResult>;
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
  scanDriverHealth: (opts?: { lookbackDays?: number }) => Promise<DriverHealthScanPayload>;
  restartPnpDevice: (deviceId: string) => Promise<RestartDeviceResult>;
  scanDiskUsage: (opts?: { includeAdminFolders?: boolean }) => Promise<DiskScanPayload>;
  analyzeFolderUsage: (
    rootPath: string,
    opts?: { maxDepth?: number }
  ) => Promise<FolderUsageNode | null>;
  runDiskCleanup: (request: DiskCleanupRequest) => Promise<DiskCleanupResult>;
  onDiskProgress: (cb: (event: DiskProgressEvent) => void) => () => void;
  scanInstalledApps: (opts?: {
    includeSystemApps?: boolean;
    includeWinget?: boolean;
  }) => Promise<InstalledAppsScanPayload>;
  uninstallApps: (request: AppUninstallRequest) => Promise<AppUninstallResult>;
  cleanAppLeftovers: (request: AppLeftoverCleanupRequest) => Promise<AppLeftoverCleanupResult>;
  onAppProgress: (cb: (event: AppProgressEvent) => void) => () => void;
  scanBrowserCookies: () => Promise<CookieScanPayload>;
  cleanBrowserCookies: (request: CookieCleanupRequest) => Promise<CookieCleanupResult>;
  onCookieProgress: (cb: (event: CookieProgressEvent) => void) => () => void;
}

declare global {
  /** Compile-time Vite constant (`true` during `vite build --mode electron`). */
  const __ELECTRON_BUILD__: boolean;

  interface Window {
    electronAPI?: ElectronAPI;
  }
}
