/**
 * @fileoverview Core renderer domain models for hardware nodes and host telemetry.
 *
 * Shared between `src/services/*` (parsers/scanners) and `src/components/*`
 * (CAD topology schematic, inspector drawer, telemetry bar).
 */

import type { SdioDriverCandidate, SdioExpertDeviceInfo, SdioStatus } from './electron';

/** Functional hardware subsystem categories used for bus lane grouping and sort priority. */
export type DriverCategory =
  | 'display'
  | 'network'
  | 'audio'
  | 'chipset'
  | 'storage'
  | 'bluetooth'
  | 'system';

/** Severity tier driving node status indicator colors and default visibility. */
export type UpdateSeverity =
  | 'critical'
  | 'recommended'
  | 'optional'
  | 'up_to_date'
  | 'warning';

/**
 * Unified representation of a single Windows hardware device / driver node
 * displayed on the motherboard bus topology canvas and inspected in the drawer.
 */
export interface DriverItem {
  id: string;
  name: string;
  busLane: string;
  category: DriverCategory;
  manufacturer: string;
  hardwareId: string;
  infFile: string;
  /** Cryptographic 64-char SHA-256 digest when verified, or a source tag (`WUA:...`, `CAT:...`, `INF:...`) prior to download. */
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
  /** Whether the node is included in the next `PATCH ALL` batch execution. */
  staged: boolean;
  whqlCertified: boolean;
  fileSize: string;
  releaseType:
    | 'WHQL Certified'
    | 'Game Ready'
    | 'Studio'
    | 'OEM Verified'
    | 'Security Hotfix'
    | 'SDIO DriverPack';
  cveSecurityFixes?: string[];
  releaseNotes: string[];
  downloadUrl: string;
  microsoftCatalogUrl: string;
  wingetCommand?: string;
  oemUtilityName?: string;
  oemUtilityUrl?: string;
  location?: string;
  /** Upstream parent node ID (e.g., chipset or xHCI hub) for hierarchical SVG bus routing. */
  parentId?: string;
  /** Cross-node protocol relationships (e.g., GPU <-> HD Audio, WLAN <-> Bluetooth combo radio). */
  peerLinks?: Array<{
    targetId: string;
    label: string;
  }>;
  wuaUpdateId?: string;
  catalogUpdateId?: string;
  catalogProducts?: string;
  kbArticleIds?: string[];
  rebootRequired?: boolean;
  /** Highest-version update source selected during scan reconciliation. */
  installSource?: 'windows_update' | 'ms_catalog' | 'sdio_pack' | 'oem_manual' | 'reference';
  sdioBestMatch?: SdioDriverCandidate;
  sdioExpert?: SdioExpertDeviceInfo;
}

/** Host machine specification and live scan engine status shown in the top telemetry bar and CPU hub. */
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
