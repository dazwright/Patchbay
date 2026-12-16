/**
 * @fileoverview Shared domain models for Section 5 (Site & Tracking Cookie Cleaner).
 *
 * Security invariant: The renderer NEVER sends raw filesystem paths, raw SQL, or
 * arbitrary host strings over IPC. Cleanup requests reference only opaque,
 * scan-issued {@link CookieSiteId} values resolved strictly against the in-memory
 * snapshot inside `electron/cookieCleaner.cjs`.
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

/** Opaque site-record identifier issued by `scan-browser-cookies` (e.g., `cks_a1b2c3d4e5f6`). */
export type CookieSiteId = string;

/** Classification assigned offline by `electron/cookieTrackerDb.cjs`. */
export type CookieSiteCategory = 'tracker' | 'has_tracking_cookies' | 'stale' | 'site';

/** Granularity of deletion when cleaning selected sites. */
export type CookieCleanupMode = 'all' | 'tracking_only';

/** Individual cookie metadata inspected inside a browser SQLite cookie database. */
export interface SiteCookieItem {
  /** Cookie name (e.g., `_ga`, `IDE`, `_fbp`, `SID`). Value is never decrypted or exposed. */
  name: string;
  /** Raw host key stored in the DB (e.g., `.doubleclick.net`). */
  hostKey: string;
  /** ISO-8601 creation timestamp when available. */
  createdAt?: string;
  /** ISO-8601 last-accessed timestamp when available. */
  lastAccessedAt?: string;
  /** ISO-8601 expiration timestamp for persistent cookies. */
  expiresAt?: string;
  /** `true` when this cookie is persistent across browser restarts. */
  isPersistent: boolean;
  /** `true` when matched as a known ad/analytics/tracking cookie or belongs to a tracker domain. */
  isTracker: boolean;
  /** Short plain-English reason when flagged as a tracker cookie. */
  trackerReason?: string;
}

/** Per-site (root domain) cookie summary within a specific browser profile. */
export interface CookieSiteRecord {
  /** Opaque ID resolved exclusively inside `electron/cookieCleaner.cjs`. */
  id: CookieSiteId;
  /** Normalized root domain displayed to the user (e.g., `doubleclick.net`, `github.com`). */
  domain: string;
  /** Distinct raw SQLite host keys grouped under this site (e.g., `[".doubleclick.net", "ad.doubleclick.net"]`). */
  hostKeys: string[];
  browserId: BrowserId;
  browserName: string;
  engine: BrowserEngine;
  profileFolder: string;
  profileName: string;
  /** Total cookies stored for this site in this profile. */
  cookieCount: number;
  /** Number of cookies flagged as tracking/ad/analytics cookies. */
  trackerCookieCount: number;
  /** Number of persistent cookies stored for this site. */
  persistentCount: number;
  /** Primary offline classification for badges & smart filters. */
  category: CookieSiteCategory;
  /** `true` when the entire domain is a known ad network, analytics, or data-broker tracker. */
  isKnownTrackerDomain: boolean;
  /** Plain-English tracker label (e.g., `Google DoubleClick ad network`) when known. */
  trackerLabel?: string;
  /** `true` when the site's cookies have been sitting untouched for over 1 year (or created > 1 year ago with no recent access). */
  isStale: boolean;
  /** Age in whole days since the oldest cookie for this site was created. */
  oldestCookieAgeDays: number;
  /** Days since any cookie for this site was last accessed (`null` if timestamp unavailable). */
  daysSinceLastAccess: number | null;
  /** Earliest cookie creation timestamp (ISO-8601). */
  oldestCreatedAt?: string;
  /** Most recent cookie access timestamp (ISO-8601). */
  lastAccessedAt?: string;
  /** Furthest expiration timestamp across cookies for this site (ISO-8601). */
  longestExpiryAt?: string;
  /** `true` when this browser is currently running (requires closing before cleaning). */
  isBrowserRunning: boolean;
  /** Up to 25 representative cookies for inline inspection (trackers & oldest first). */
  sampleCookies: SiteCookieItem[];
}

/** Browser/profile-level summary returned alongside site records. */
export interface DetectedBrowserProfile {
  browserId: BrowserId;
  browserName: string;
  engine: BrowserEngine;
  profileFolder: string;
  profileName: string;
  siteCount: number;
  cookieCount: number;
  trackerSiteCount: number;
  staleSiteCount: number;
  dbSizeBytes: number;
  isRunning: boolean;
  runningProcesses: string[];
  /** `true` when the SQLite DB was exclusively locked by a running browser and couldn't be read. */
  isLockedForRead: boolean;
  /** Plain-English note when locked or unreadable. */
  readError?: string;
  /** Display-only DB file path for transparency; never accepted back over IPC. */
  displayDbPath: string;
}

/** Telemetry describing what a `scan-browser-cookies` pass inspected. */
export interface CookieScanStats {
  durationMs: number;
  browsersChecked: number;
  profilesDetected: number;
  profilesRead: number;
  profilesLocked: number;
  totalSites: number;
  totalCookies: number;
  trackerSites: number;
  staleSites: number;
}

/** Full payload returned by `scan-browser-cookies`. */
export interface CookieScanPayload {
  scannedAt: string;
  status: 'ok' | 'partial' | 'unavailable' | 'preview';
  profiles: DetectedBrowserProfile[];
  sites: CookieSiteRecord[];
  totalSites: number;
  totalCookies: number;
  trackerSiteCount: number;
  staleSiteCount: number;
  runningBrowsers: BrowserId[];
  warnings: string[];
  scanStats?: CookieScanStats;
  error?: string;
}

/** ID-only cleanup request sent from renderer to `clean-browser-cookies`. */
export interface CookieCleanupRequest {
  /** Opaque site IDs from the most recent `scan-browser-cookies` snapshot. */
  siteIds: CookieSiteId[];
  /** `'all'` deletes all cookies for selected sites; `'tracking_only'` deletes only flagged tracking cookies. */
  mode?: CookieCleanupMode;
  /** When `true`, computes exact cleanup preview without modifying any SQLite databases. */
  dryRun?: boolean;
}

/** Per-profile cleanup outcome returned after a cookie cleanup pass. */
export interface CookieCleanupProfileOutcome {
  browserId: BrowserId;
  browserName: string;
  profileName: string;
  status: 'done' | 'partial' | 'skipped' | 'failed';
  sitesTargeted: number;
  sitesCleaned: number;
  cookiesRemoved: number;
  /** Count of targeted sites skipped because their browser was currently running. */
  skippedRunningSites: number;
  /** Count of targeted sites skipped because the SQLite database was locked (`SQLITE_BUSY` / `EBUSY`). */
  skippedLockedSites: number;
  message: string;
}

/** Aggregate result returned by `clean-browser-cookies`. */
export interface CookieCleanupResult {
  success: boolean;
  dryRun: boolean;
  mode: CookieCleanupMode;
  totalSitesCleaned: number;
  totalCookiesRemoved: number;
  totalSkippedRunning: number;
  totalSkippedLocked: number;
  outcomes: CookieCleanupProfileOutcome[];
  logs: string[];
  error?: string;
}

/** Streaming status event emitted on the `cookie-progress` IPC channel. */
export interface CookieProgressEvent {
  type: 'profile' | 'log' | 'complete';
  browserId?: BrowserId;
  profileName?: string;
  status?: 'running' | 'done' | 'partial' | 'skipped' | 'failed';
  message: string;
}
