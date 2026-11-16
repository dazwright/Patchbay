import type { SdioDriverCandidate, SdioExpertDeviceInfo, SdioStatus } from './electron';

export type DriverCategory =
  | 'display'
  | 'network'
  | 'audio'
  | 'chipset'
  | 'storage'
  | 'bluetooth'
  | 'system';

export type UpdateSeverity =
  | 'critical'
  | 'recommended'
  | 'optional'
  | 'up_to_date'
  | 'warning';

export interface DriverItem {
  id: string;
  name: string;
  busLane: string;
  category: DriverCategory;
  manufacturer: string;
  hardwareId: string;
  infFile: string;
  sha256: string;
  expectedSha256?: string;
  hashStatus?: 'verified' | 'unavailable' | 'mismatch';
  hashWarningReason?: string;
  installedVersion: string;
  shortInstalledVersion: string;
  installedDate: string;
  latestVersion: string;
  shortLatestVersion: string;
  latestDate: string;
  severity: UpdateSeverity;
  staged: boolean;
  whqlCertified: boolean;
  fileSize: string;
  releaseType: 'WHQL Certified' | 'Game Ready' | 'Studio' | 'OEM Verified' | 'Security Hotfix' | 'SDIO DriverPack';
  cveSecurityFixes?: string[];
  releaseNotes: string[];
  downloadUrl: string;
  microsoftCatalogUrl: string;
  wingetCommand?: string;
  oemUtilityName?: string;
  oemUtilityUrl?: string;
  location?: string;
  parentId?: string;
  peerLinks?: Array<{
    targetId: string;
    label: string;
  }>;
  wuaUpdateId?: string;
  catalogUpdateId?: string;
  catalogProducts?: string;
  kbArticleIds?: string[];
  rebootRequired?: boolean;
  installSource?: 'windows_update' | 'ms_catalog' | 'sdio_pack' | 'oem_manual' | 'reference';
  sdioBestMatch?: SdioDriverCandidate;
  sdioExpert?: SdioExpertDeviceInfo;
}

export interface SystemSpecs {
  osName: string;
  osBuild: string;
  cpuName: string;
  cpuCores: number;
  busClockMhz: string;
  systemMemory: string;
  gpuName: string;
  motherboard: string;
  biosVersion: string;
  lastScanDate: string;
  hardwareProbedViaBrowser: boolean;
  importedCustomFile?: string;
  wuaStatus?: 'ok' | 'unavailable' | 'preview';
  wuaError?: string;
  catalogStatus?: 'ok' | 'partial' | 'unavailable' | 'preview';
  catalogCheckedCount?: number;
  sdioStatus?: SdioStatus;
  sdioScanRan?: boolean;
  sdioMatchedCount?: number;
  sdioUpdateCount?: number;
}
