/**
 * @fileoverview Shared domain models for Section 3 (Disk Usage & Safe Cleaner).
 *
 * Security invariant: The renderer NEVER sends raw filesystem deletion paths over IPC.
 * Cleanup requests reference only allowlisted {@link CleanupCategoryId} values and
 * server-verified item identifiers resolved strictly inside `electron/diskCleaner.cjs`.
 */

/** Risk classification governing default checkbox state and confirmation copy. */
export type CleanupRiskTier = 'safe' | 'moderate' | 'elevated';

/** Strictly allowlisted cleanup category identifiers recognized by the main process. */
export type CleanupCategoryId =
  | 'user_temp'
  | 'windows_temp'
  | 'stale_driver_store'
  | 'sdio_cache'
  | 'recycle_bin'
  | 'crash_dumps_wer'
  | 'windows_update_cache'
  | 'gpu_shader_cache';

/** Host logical disk volume metrics. */
export interface DriveVolume {
  driveLetter: string;
  label: string;
  fileSystem: string;
  mediaType: 'SSD' | 'HDD' | 'NVMe' | 'Unknown';
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  isSystemDrive: boolean;
}

/** Individual inspectable cleanup entry (e.g., an unused superseded `oemXX.inf` package). */
export interface CleanupTargetItem {
  id: string;
  label: string;
  detail?: string;
  sizeBytes: number;
  itemCount?: number;
  lastModified?: string;
  /** Published INF name (e.g., `oem42.inf`) for `stale_driver_store` entries. */
  publishedInfName?: string;
}

/** Allowlisted reclaimable storage category returned by `scan-disk-usage`. */
export interface CleanupCategory {
  id: CleanupCategoryId;
  title: string;
  description: string;
  riskTier: CleanupRiskTier;
  requiresElevation: boolean;
  defaultSelected: boolean;
  reclaimableBytes: number;
  itemCount: number;
  /** Display-only paths shown in the inspector for transparency; never accepted back as delete targets. */
  displayPaths: string[];
  safetyNote: string;
  items?: CleanupTargetItem[];
  warning?: string;
}

/** Recursive read-only directory usage summary returned by `analyze-folder-usage`. */
export interface FolderUsageNode {
  name: string;
  path: string;
  sizeBytes: number;
  fileCount: number;
  skippedCount: number;
  /** `true` when traversal reached its safety cap before visiting every folder. */
  truncated?: boolean;
  /** Explains which safety limit stopped the walk when `truncated` is `true`. */
  truncatedReason?: 'entry_limit' | 'time_limit';
  /** Total elapsed scan time in milliseconds (populated on the root node). */
  durationMs?: number;
  children?: FolderUsageNode[];
}

/** Transparent telemetry describing what a `scan-disk-usage` pass actually inspected. */
export interface DiskScanStats {
  durationMs: number;
  foldersChecked: number;
  filesScanned: number;
  skippedEntries: number;
}

/** Full payload returned by `scan-disk-usage`. */
export interface DiskScanPayload {
  scannedAt: string;
  status: 'ok' | 'partial' | 'unavailable' | 'preview' | 'not_implemented';
  volumes: DriveVolume[];
  categories: CleanupCategory[];
  totalReclaimableBytes: number;
  warnings: string[];
  scanStats?: DiskScanStats;
  /** `true` when one or more allowlisted system folders required admin permission to measure. */
  hasLockedFolders?: boolean;
  /** `true` when locked system folders were measured with administrator permission in this scan. */
  adminScanUsed?: boolean;
  error?: string;
}

/** Safe cleanup execution request sent from renderer to `run-disk-cleanup`. */
export interface DiskCleanupRequest {
  categoryIds: CleanupCategoryId[];
  /** Optional subset of verified item IDs per category (e.g., chosen `oemXX.inf` IDs). */
  specificItemIds?: Partial<Record<CleanupCategoryId, string[]>>;
  /** When `true`, computes exact cleanup preview without modifying any files or driver store packages. */
  dryRun?: boolean;
}

/** Per-category cleanup outcome returned after a cleanup pass. */
export interface DiskCleanupCategoryOutcome {
  categoryId: CleanupCategoryId;
  status: 'done' | 'partial' | 'skipped' | 'failed';
  bytesFreed: number;
  itemsRemoved: number;
  /** Count of files skipped honestly because another process held a lock (`EBUSY`/`EPERM`). */
  skippedLocked: number;
  message: string;
}

/** Aggregate result returned by `run-disk-cleanup`. */
export interface DiskCleanupResult {
  success: boolean;
  dryRun: boolean;
  canceledByUser?: boolean;
  totalBytesFreed: number;
  totalItemsRemoved: number;
  totalSkippedLocked: number;
  outcomes: DiskCleanupCategoryOutcome[];
  logs: string[];
  error?: string;
}

/** Streaming status event emitted on the `disk-progress` IPC channel. */
export interface DiskProgressEvent {
  type: 'category' | 'log' | 'complete';
  categoryId?: CleanupCategoryId;
  status?: 'running' | 'done' | 'partial' | 'skipped' | 'failed';
  message: string;
}
