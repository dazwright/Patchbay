/**
 * @fileoverview Shared domain models for Section 4 (Installed Apps Manager).
 *
 * Security invariant: The renderer NEVER sends raw uninstall command lines or
 * raw filesystem deletion paths over IPC. Uninstall and leftover-cleanup
 * requests reference only server-issued opaque `appIds` and `leftoverIds`
 * resolved strictly against the in-memory scan cache inside `electron/appManager.cjs`.
 */

/** Discovery origin for an installed Windows application. */
export type AppSource = 'win32' | 'msi' | 'store_appx' | 'winget_matched';

/** Plain-English safety verdict governing visual warnings and protection gates. */
export type AppSafetyTier =
  | 'bloatware_oem'
  | 'safe_to_remove'
  | 'driver_suite'
  | 'shared_runtime'
  | 'system_critical'
  | 'unknown';

/** High-level functional category used for badges and quick filtering. */
export type AppCategory =
  | 'bloatware'
  | 'browser'
  | 'communication'
  | 'creative'
  | 'developer'
  | 'driver_suite'
  | 'gaming'
  | 'media'
  | 'oem_utility'
  | 'productivity'
  | 'runtime'
  | 'security'
  | 'system'
  | 'utility'
  | 'other';

/** Offline layered explanation attached to each discovered application. */
export interface AppExplanation {
  /** Plain-English summary answering "What is this app?". */
  summary: string;
  /** Plain-English guidance answering "What happens if I remove it?". */
  removalImpact: string;
  /** Provenance of the explanation (`curated` dictionary, PE/registry `metadata`, or `unknown`). */
  confidence: 'curated' | 'metadata' | 'unknown';
  /** Optional internal rule name when matched from `electron/appKnowledgeBase.cjs`. */
  matchedRuleName?: string;
}

/** Unified representation of a single installed Windows application or package. */
export interface InstalledAppItem {
  /** Stable server-issued opaque identifier (SHA-256 digest of discovery key). */
  id: string;
  name: string;
  publisher: string;
  version: string;
  /** Install date formatted as `YYYY-MM-DD` when available in Windows metadata. */
  installDate?: string;
  /** Estimated disk footprint in bytes when reported by Windows or install directory sizing. */
  estimatedSizeBytes?: number;
  source: AppSource;
  /** Matched `winget` package identifier when `winget list` reconciliation succeeded. */
  wingetId?: string;
  /** Full Microsoft Store AppX package name (display/diagnostic metadata only). */
  appxPackageFullName?: string;
  /** Display-only install directory shown in the inspector; never accepted back as a delete target. */
  installLocation?: string;
  /** Whether a quiet/unattended uninstall flag or `winget`/`msiexec` silent mode is available. */
  supportsSilentUninstall: boolean;
  category: AppCategory;
  safetyTier: AppSafetyTier;
  explanation: AppExplanation;
  /** Optional ID of a correlated driver node in Section 01 (`Drivers`). */
  matchedDriverId?: string;
  /** Optional vendor/driver keyword hint used to link driver suites to live Section 01 nodes. */
  matchedDriverHint?: string;
  /** `true` for OS-critical packages hidden by default and guarded against accidental removal. */
  isProtectedSystemApp: boolean;
}

/** Allowlisted leftover filesystem artifact types scanned after an uninstaller finishes. */
export type LeftoverKind =
  | 'install_dir'
  | 'appdata_local'
  | 'appdata_roaming'
  | 'program_data'
  | 'start_menu_shortcut';

/** Single post-uninstall leftover directory or dead shortcut awaiting user approval. */
export interface LeftoverCandidate {
  /** Server-issued opaque ID resolved strictly inside `electron/appManager.cjs`. */
  id: string;
  appId: string;
  appName: string;
  /** Display-only path shown for user review; never accepted back from the renderer for deletion. */
  displayPath: string;
  kind: LeftoverKind;
  sizeBytes: number;
  fileCount: number;
}

/** Transparent telemetry summarizing what `scan-installed-apps` inspected. */
export interface InstalledAppsScanStats {
  durationMs: number;
  win32Count: number;
  storeCount: number;
  wingetMatchedCount: number;
  protectedHiddenCount: number;
}

/** Full payload returned by `scan-installed-apps`. */
export interface InstalledAppsScanPayload {
  scannedAt: string;
  status: 'ok' | 'partial' | 'unavailable' | 'preview' | 'not_implemented';
  apps: InstalledAppItem[];
  totalInstalledCount: number;
  bloatwareCount: number;
  protectedHiddenCount: number;
  totalEstimatedBytes: number;
  wingetAvailable: boolean;
  warnings: string[];
  scanStats?: InstalledAppsScanStats;
  error?: string;
}

/** Uninstall request sent from renderer to `uninstall-apps`. Contains opaque IDs only. */
export interface AppUninstallRequest {
  appIds: string[];
  /** When `true`, attempts quiet/silent uninstallation for apps that support it. */
  silent: boolean;
  /** When `true`, attempts to create a Windows System Restore checkpoint first. */
  createRestorePoint: boolean;
  /** Must be `true` (after Expert unlock) to allow uninstalling a `system_critical` app. */
  allowProtectedOverride?: boolean;
}

/** Per-app outcome recorded during sequential uninstall execution. */
export interface AppUninstallOutcome {
  appId: string;
  appName: string;
  status: 'done' | 'failed' | 'skipped' | 'canceled';
  method?: 'winget' | 'msiexec' | 'uninstaller' | 'appx';
  exitCode?: number;
  rebootRequired?: boolean;
  message: string;
}

/** Aggregate result returned by `uninstall-apps`, including discovered leftover candidates. */
export interface AppUninstallResult {
  success: boolean;
  canceledByUser?: boolean;
  restorePointStatus?: 'created' | 'recent_exists' | 'skipped' | 'failed';
  restorePointMessage?: string;
  outcomes: AppUninstallOutcome[];
  /** Post-uninstall allowlisted leftover files/folders ready for user review. */
  leftovers: LeftoverCandidate[];
  logs: string[];
  error?: string;
}

/** Request sent from renderer to `clean-app-leftovers`. Contains opaque leftover IDs only. */
export interface AppLeftoverCleanupRequest {
  leftoverIds: string[];
  /** When `true`, reports exact preview totals without deleting any files. */
  dryRun?: boolean;
}

/** Per-leftover cleanup outcome returned by `clean-app-leftovers`. */
export interface AppLeftoverOutcome {
  leftoverId: string;
  displayPath: string;
  status: 'done' | 'partial' | 'skipped' | 'failed';
  bytesFreed: number;
  itemsRemoved: number;
  /** Count of files skipped honestly because another process held a lock (`EBUSY`/`EPERM`). */
  skippedLocked: number;
  message: string;
}

/** Aggregate result returned by `clean-app-leftovers`. */
export interface AppLeftoverCleanupResult {
  success: boolean;
  dryRun: boolean;
  canceledByUser?: boolean;
  totalBytesFreed: number;
  totalItemsRemoved: number;
  totalSkippedLocked: number;
  outcomes: AppLeftoverOutcome[];
  logs: string[];
  error?: string;
}

/** Persistent audit record of an application uninstalled through PatchBay. */
export interface UninstalledAppRecord {
  id: string;
  appId: string;
  name: string;
  publisher: string;
  version: string;
  source: AppSource;
  estimatedSizeBytes?: number;
  uninstalledAt: string;
  method?: 'winget' | 'msiexec' | 'uninstaller' | 'appx';
  rebootRequired?: boolean;
  leftoversRemovedCount: number;
  leftoverBytesFreed: number;
  leftoversSkippedLocked: number;
}

/** Streaming status update emitted on the `app-progress` IPC channel. */
export interface AppProgressEvent {
  type: 'restore_point' | 'uninstall' | 'leftover_scan' | 'leftover_clean' | 'log';
  appId?: string;
  status?: 'running' | 'done' | 'failed' | 'skipped';
  message: string;
}
