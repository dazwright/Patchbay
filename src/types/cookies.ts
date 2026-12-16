/**
 * @fileoverview Shared domain models for Section 5 (Browser Cookie Cleaner).
 *
 * Security invariant: The renderer NEVER sends raw filesystem deletion paths over IPC.
 * Cleanup requests reference only opaque, scan-issued {@link CookieTargetId} values
 * resolved strictly against the in-memory snapshot inside `electron/cookieCleaner.cjs`.
 */

/** Allowlisted Windows browser identifiers recognized by the main process. */
export type BrowserId =
  | 'chrome'
  | 'edge'
  | 'brave'
  | 'vivaldi'
  | 'opera'
  | 'opera_gx'
  | 'firefox';

/** Underlying browser cookie storage layout. */
export type BrowserEngine = 'chromium' | 'chromium_flat' | 'firefox';

/** Opaque target identifier issued by `scan-browser-cookies` (e.g., `ck_a1b2c3d4e5f6`). */
export type CookieTargetId = string;

/** Single discovered browser profile holding one or more cookie database files. */
export interface BrowserCookieTarget {
  /** Opaque ID resolved exclusively inside `electron/cookieCleaner.cjs`. */
  id: CookieTargetId;
  browserId: BrowserId;
  browserName: string;
  engine: BrowserEngine;
  /** Profile directory name on disk (e.g., `Default`, `Profile 1`, `abcd1234.default-release`). */
  profileFolder: string;
  /** Friendly profile label from `Local State` / `profiles.ini` when available. */
  profileName: string;
  /** Total bytes across the profile's allowlisted cookie DB & companion journal/WAL files. */
  sizeBytes: number;
  /** Number of cookie DB / companion files detected for this profile. */
  fileCount: number;
  /** Most recent modification timestamp across detected cookie files (ISO-8601). */
  lastModified?: string;
  /** `true` when one or more processes for this browser are currently running. */
  isBrowserRunning: boolean;
  /** Running executable names detected for this browser (e.g., `['chrome.exe']`). */
  runningProcesses: string[];
  /** Display-only paths shown for transparency; never accepted back as delete targets. */
  displayPaths: string[];
  /** Plain-English explanation of what clearing this profile's cookies will do. */
  safetyNote: string;
}

/** Browser-level summary grouping one or more discovered profiles. */
export interface DetectedBrowserSummary {
  browserId: BrowserId;
  browserName: string;
  engine: BrowserEngine;
  profileCount: number;
  totalBytes: number;
  totalFiles: number;
  isRunning: boolean;
  runningProcesses: string[];
}

/** Telemetry describing what a `scan-browser-cookies` pass inspected. */
export interface CookieScanStats {
  durationMs: number;
  browsersChecked: number;
  browsersDetected: number;
  profilesDetected: number;
  filesFound: number;
  skippedEntries: number;
}

/** Full payload returned by `scan-browser-cookies`. */
export interface CookieScanPayload {
  scannedAt: string;
  status: 'ok' | 'partial' | 'unavailable' | 'preview';
  browsers: DetectedBrowserSummary[];
  targets: BrowserCookieTarget[];
  totalReclaimableBytes: number;
  totalFiles: number;
  runningBrowsers: BrowserId[];
  warnings: string[];
  scanStats?: CookieScanStats;
  error?: string;
}

/** ID-only cleanup request sent from renderer to `clean-browser-cookies`. */
export interface CookieCleanupRequest {
  /** Opaque profile target IDs from the most recent `scan-browser-cookies` snapshot. */
  targetIds: CookieTargetId[];
  /** When `true`, computes exact cleanup preview without modifying any files. */
  dryRun?: boolean;
}

/** Per-profile cleanup outcome returned after a cookie cleanup pass. */
export interface CookieCleanupTargetOutcome {
  targetId: CookieTargetId;
  browserId: BrowserId;
  browserName: string;
  profileName: string;
  status: 'done' | 'partial' | 'skipped' | 'failed';
  bytesFreed: number;
  filesRemoved: number;
  /** Count of files skipped honestly because a browser or OS process held a lock. */
  skippedLocked: number;
  /** `true` when cleanup was skipped because the browser was still running. */
  skippedRunning: boolean;
  message: string;
}

/** Aggregate result returned by `clean-browser-cookies`. */
export interface CookieCleanupResult {
  success: boolean;
  dryRun: boolean;
  totalBytesFreed: number;
  totalFilesRemoved: number;
  totalSkippedLocked: number;
  totalSkippedRunning: number;
  outcomes: CookieCleanupTargetOutcome[];
  logs: string[];
  error?: string;
}

/** Streaming status event emitted on the `cookie-progress` IPC channel. */
export interface CookieProgressEvent {
  type: 'target' | 'log' | 'complete';
  targetId?: CookieTargetId;
  browserId?: BrowserId;
  status?: 'running' | 'done' | 'partial' | 'skipped' | 'failed';
  message: string;
}
