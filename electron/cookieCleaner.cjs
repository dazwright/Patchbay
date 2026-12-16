/**
 * @fileoverview Section 5 Core Engine: Per-Site & Tracking Cookie Cleaner.
 *
 * Inspects real Chromium (`Network\Cookies`, legacy `Cookies`) and Mozilla
 * Firefox (`cookies.sqlite`) SQLite databases using Node/Electron's built-in
 * `node:sqlite` (`DatabaseSync`) — zero external native modules or rebuilds.
 *
 * Capabilities:
 *   1. Read-only per-site discovery across Chrome, Edge, Brave, Vivaldi,
 *      Opera, Opera GX, and Firefox profiles:
 *        - Extracts domain/host, cookie names, creation age, last accessed
 *          time, and expiry (NEVER reads or decrypts `value`/`encrypted_value`).
 *        - Copies each DB (plus `-wal`/`-shm` if present) to an isolated temp
 *          snapshot before opening read-only so scans never touch live profiles.
 *        - Classifies known ad/tracking domains & tracking cookies offline via
 *          `electron/cookieTrackerDb.cjs`, and flags multi-year stale sites
 *          (untouched for 365+ days).
 *   2. Surgical, ID-only SQLite row deletion:
 *        - Every discovered site in a profile gets an opaque `cks_<12-hex>` ID
 *          cached strictly in memory inside `cachedSitesById`.
 *        - The renderer NEVER sends file paths, SQL, or raw host strings.
 *        - Supports `mode: 'all'` (remove all cookies for selected sites) and
 *          `mode: 'tracking_only'` (remove only flagged tracking cookies while
 *          preserving login/session cookies on regular sites).
 *        - Re-verifies path containment, symlinks/NTFS junctions, and running
 *          browser processes (`tasklist.exe`) immediately before opening any
 *          SQLite DB read-write, executing deletions in a single parameterized
 *          transaction per profile.
 *
 * All pure parsing, timestamp, path-guard, and SQLite helpers are exported so
 * `tests/core/cookieCleaner.test.ts` can verify them completely offline.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { normalizeComparePath, hasUnsafePathSyntax } = require('./utils.cjs');
const { classifyDomain, classifyCookieName } = require('./cookieTrackerDb.cjs');

// ---------------------------------------------------------------------------
// Allowlisted Browser Definitions & Constants
// ---------------------------------------------------------------------------

/**
 * Strictly allowlisted Windows browser cookie locations.
 * Each entry resolves relative to `%LOCALAPPDATA%` or `%APPDATA%` only.
 */
const BROWSER_DEFINITIONS = [
  {
    browserId: 'chrome',
    browserName: 'Google Chrome',
    engine: 'chromium',
    envRootKey: 'LOCALAPPDATA',
    relativePath: ['Google', 'Chrome', 'User Data'],
    processNames: ['chrome.exe'],
  },
  {
    browserId: 'edge',
    browserName: 'Microsoft Edge',
    engine: 'chromium',
    envRootKey: 'LOCALAPPDATA',
    relativePath: ['Microsoft', 'Edge', 'User Data'],
    processNames: ['msedge.exe'],
  },
  {
    browserId: 'brave',
    browserName: 'Brave',
    engine: 'chromium',
    envRootKey: 'LOCALAPPDATA',
    relativePath: ['BraveSoftware', 'Brave-Browser', 'User Data'],
    processNames: ['brave.exe'],
  },
  {
    browserId: 'vivaldi',
    browserName: 'Vivaldi',
    engine: 'chromium',
    envRootKey: 'LOCALAPPDATA',
    relativePath: ['Vivaldi', 'User Data'],
    processNames: ['vivaldi.exe'],
  },
  {
    browserId: 'opera',
    browserName: 'Opera',
    engine: 'chromium_flat',
    envRootKey: 'APPDATA',
    relativePath: ['Opera Software', 'Opera Stable'],
    processNames: ['opera.exe'],
  },
  {
    browserId: 'opera_gx',
    browserName: 'Opera GX',
    engine: 'chromium_flat',
    envRootKey: 'APPDATA',
    relativePath: ['Opera Software', 'Opera GX Stable'],
    processNames: ['opera.exe'],
  },
  {
    browserId: 'firefox',
    browserName: 'Mozilla Firefox',
    engine: 'firefox',
    envRootKey: 'APPDATA',
    relativePath: ['Mozilla', 'Firefox', 'Profiles'],
    processNames: ['firefox.exe'],
  },
];

const CHROMIUM_DB_FILENAMES = new Set(['cookies']);
const FIREFOX_DB_FILENAMES = new Set(['cookies.sqlite']);

/** Non-profile infrastructure folders inside a Chromium `User Data` directory. */
const CHROMIUM_NON_PROFILE_DIRS = new Set([
  'autofillstates',
  'avmetrics',
  'browsermetrics',
  'certificaterevocation',
  'clienthints',
  'component_crx_cache',
  'crashpad',
  'crowd deny',
  'desktopsharinghub',
  'extensions_crx_cache',
  'filetypespolicies',
  'firstpartysets',
  'floc',
  'graphitedawncache',
  'grshadercache',
  'hyphen-data',
  'mei_preload',
  'optimization_guide_model_store',
  'origintrials',
  'pki',
  'pnacl',
  'privacy_sandbox',
  'recoveryimproved',
  'safetytips',
  'shadercache',
  'snapshots',
  'ssleay',
  'subresource filter',
  'swreporter',
  'system profile',
  'thirdpartymodulelist64',
  'trusttokenkeycommitments',
  'widevinecdm',
  'zxcvbndata',
]);

/** Difference in milliseconds between WebKit/Windows epoch (1601-01-01) and Unix epoch (1970-01-01). */
const WEBKIT_TO_UNIX_EPOCH_MS = 11644473600000;
const MS_PER_DAY = 86400000;
const STALE_THRESHOLD_DAYS = 365;
const MIN_VALID_UNIX_MS = Date.UTC(1995, 0, 1);
const MAX_VALID_UNIX_MS = Date.UTC(2200, 0, 1);

const RE_SAFE_SITE_ID = /^cks_[a-f0-9]{12}$/;
const MAX_LOCAL_STATE_BYTES = 5 * 1024 * 1024;
const MAX_PROFILES_INI_BYTES = 512 * 1024;
const MAX_SITE_IDS_PER_REQUEST = 5000;
const MAX_SAMPLE_COOKIES_PER_SITE = 25;

const LOCKED_ERRNO_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'SQLITE_BUSY', 'SQLITE_LOCKED']);

// ---------------------------------------------------------------------------
// Lazy `node:sqlite` Loader
// ---------------------------------------------------------------------------

/**
 * Lazily loads Node/Electron's built-in `node:sqlite` module so unit tests and
 * main-process handlers get clean diagnostics if ever run on an unsupported runtime.
 *
 * @returns {{ DatabaseSync: typeof import('node:sqlite').DatabaseSync } | null}
 */
function getSqliteModule() {
  try {
    const mod = require('node:sqlite');
    if (mod && typeof mod.DatabaseSync === 'function') {
      return mod;
    }
  } catch {
    // Handled cleanly by callers.
  }
  return null;
}

// ---------------------------------------------------------------------------
// In-Memory Scan Snapshot & Cleanup Mutex
// ---------------------------------------------------------------------------

/**
 * In-memory map of opaque site IDs issued by the most recent scan.
 * Never exposed to the renderer; used to resolve ID-only cleanup requests.
 *
 * @type {Map<string, {
 *   record: object,
 *   dbPath: string,
 *   engine: 'chromium' | 'chromium_flat' | 'firefox',
 *   browserDef: object,
 *   allowedRootRealPath: string,
 *   allowedFileNames: Set<string>,
 *   hostKeys: string[],
 *   trackingCookiePairs: Array<{ hostKey: string, name: string }>,
 * }>}
 */
const cachedSitesById = new Map();

/** Sequential execution guard preventing concurrent cookie cleanup mutations. */
let cleanupInProgress = false;

/** Returns the number of currently cached site targets (for testing). */
function getCachedSiteCount() {
  return cachedSitesById.size;
}

/** Clears the in-memory site snapshot (for testing). */
function clearCachedSites() {
  cachedSitesById.clear();
}

// ---------------------------------------------------------------------------
// Pure Helpers: IDs, Timestamps, Path Safety & Validation
// ---------------------------------------------------------------------------

/**
 * Generates a deterministic opaque site identifier for a `(browser, profile, domain)` tuple.
 *
 * @param {string} browserId
 * @param {string} profileFolder
 * @param {string} domain
 * @returns {string}
 */
function makeCookieSiteId(browserId, profileFolder, domain) {
  const digest = crypto
    .createHash('sha256')
    .update(
      `${String(browserId || '').toLowerCase()}:${String(profileFolder || '').toLowerCase()}:${String(domain || '').toLowerCase()}`
    )
    .digest('hex')
    .slice(0, 12);
  return `cks_${digest}`;
}

/**
 * Converts a Chromium WebKit millisecond timestamp (`Math.floor(webkit_utc / 1000)`)
 * into valid Unix epoch milliseconds, or `null` when zero/out-of-range.
 *
 * @param {unknown} webkitMs
 * @returns {number | null}
 */
function webkitMsToUnixMs(webkitMs) {
  const n = Number(webkitMs);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unixMs = Math.trunc(n) - WEBKIT_TO_UNIX_EPOCH_MS;
  if (unixMs < MIN_VALID_UNIX_MS || unixMs > MAX_VALID_UNIX_MS) return null;
  return unixMs;
}

/**
 * Validates a Unix millisecond timestamp (e.g., Firefox `creationTime / 1000`).
 *
 * @param {unknown} rawUnixMs
 * @returns {number | null}
 */
function clampValidUnixMs(rawUnixMs) {
  const n = Number(rawUnixMs);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = Math.trunc(n);
  if (ms < MIN_VALID_UNIX_MS || ms > MAX_VALID_UNIX_MS) return null;
  return ms;
}

/**
 * Checks whether `candidatePath` sits strictly inside `rootPath` (never equal
 * to `rootPath` and immune to prefix-collision escapes like `User Data2`).
 *
 * @param {string} rootPath
 * @param {string} candidatePath
 * @returns {boolean}
 */
function isPathStrictlyInsideRoot(rootPath, candidatePath) {
  const normRoot = normalizeComparePath(rootPath);
  const normCandidate = normalizeComparePath(candidatePath);
  if (!normRoot || !normCandidate) return false;
  if (normCandidate === normRoot) return false;
  const prefix = normRoot.endsWith('\\') ? normRoot : `${normRoot}\\`;
  return normCandidate.startsWith(prefix);
}

function safeLstat(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch {
    return null;
  }
}

function safeRealpath(targetPath) {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return null;
  }
}

/**
 * Verifies that `rootDir` exists, is a real directory (not a symlink/junction),
 * and returns its canonical realpath. Returns `null` if missing or unsafe.
 *
 * @param {string} rootDir
 * @returns {string | null}
 */
function resolveSafeBrowserRoot(rootDir) {
  if (!rootDir || hasUnsafePathSyntax(rootDir)) return null;
  const st = safeLstat(rootDir);
  if (!st || !st.isDirectory() || st.isSymbolicLink()) return null;
  return safeRealpath(rootDir);
}

/**
 * Verifies that every intermediate directory between `allowedRootRealPath` and
 * `filePath` is a real directory (no symlinks/reparse points), that `filePath`
 * itself is a regular file with an allowlisted cookie DB filename, and that its
 * canonical `realpath` sits strictly inside `allowedRootRealPath`.
 *
 * @param {string} filePath
 * @param {string} allowedRootRealPath
 * @param {Set<string>} allowedFileNames - Lowercase allowlisted basenames.
 * @param {{ lstatSync?: typeof fs.lstatSync, realpathSync?: typeof fs.realpathSync }} [fsOps]
 * @returns {{ safe: true, realPath: string, sizeBytes: number, mtimeMs: number } | { safe: false, reason: string }}
 */
function verifySafeCookieFile(filePath, allowedRootRealPath, allowedFileNames, fsOps = {}) {
  if (!filePath || !allowedRootRealPath || hasUnsafePathSyntax(filePath)) {
    return { safe: false, reason: 'unsafe_path_syntax' };
  }

  const lstatFn = typeof fsOps.lstatSync === 'function' ? fsOps.lstatSync : fs.lstatSync;
  const realpathFn = typeof fsOps.realpathSync === 'function' ? fsOps.realpathSync : fs.realpathSync;
  const readLstat = (p) => {
    try {
      return lstatFn(p);
    } catch {
      return null;
    }
  };
  const readRealpath = (p) => {
    try {
      return realpathFn(p);
    } catch {
      return null;
    }
  };

  const baseName = path.basename(filePath).toLowerCase();
  if (!allowedFileNames || !allowedFileNames.has(baseName)) {
    return { safe: false, reason: 'filename_not_allowlisted' };
  }

  const normRoot = normalizeComparePath(allowedRootRealPath);
  let cursor = path.dirname(path.resolve(filePath));
  let reachedRoot = false;
  for (let depth = 0; depth < 8; depth++) {
    const normCursor = normalizeComparePath(cursor);
    if (normCursor === normRoot) {
      reachedRoot = true;
      break;
    }
    if (!isPathStrictlyInsideRoot(allowedRootRealPath, cursor)) {
      return { safe: false, reason: 'outside_allowed_root' };
    }
    const dirStat = readLstat(cursor);
    if (!dirStat || !dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      return { safe: false, reason: 'unsafe_parent_dir' };
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }

  if (!reachedRoot) {
    return { safe: false, reason: 'outside_allowed_root' };
  }

  const fileStat = readLstat(filePath);
  if (!fileStat) {
    return { safe: false, reason: 'not_found' };
  }
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
    return { safe: false, reason: 'not_regular_file' };
  }

  const realFile = readRealpath(filePath);
  if (!realFile || !isPathStrictlyInsideRoot(allowedRootRealPath, realFile)) {
    return { safe: false, reason: 'realpath_escape' };
  }

  return {
    safe: true,
    realPath: realFile,
    sizeBytes: Math.max(0, Number(fileStat.size) || 0),
    mtimeMs: Number.isFinite(fileStat.mtimeMs) ? fileStat.mtimeMs : 0,
  };
}

/**
 * Sanitizes an incoming `clean-browser-cookies` IPC request so only valid opaque
 * `cks_<12-hex>` site IDs, allowlisted `mode`, and boolean `dryRun` are accepted.
 *
 * @param {unknown} rawRequest
 * @returns {{ siteIds: string[], mode: 'all' | 'tracking_only', dryRun: boolean, rejectedCount: number }}
 */
function sanitizeCookieCleanupRequest(rawRequest) {
  const req = rawRequest && typeof rawRequest === 'object' ? rawRequest : {};
  const rawIds = Array.isArray(req.siteIds) ? req.siteIds : [];
  const seen = new Set();
  const siteIds = [];
  let rejectedCount = 0;

  for (const rawId of rawIds) {
    if (typeof rawId !== 'string') {
      rejectedCount++;
      continue;
    }
    const trimmed = rawId.trim().toLowerCase();
    if (!RE_SAFE_SITE_ID.test(trimmed)) {
      rejectedCount++;
      continue;
    }
    if (seen.has(trimmed)) continue;
    if (siteIds.length >= MAX_SITE_IDS_PER_REQUEST) break;
    seen.add(trimmed);
    siteIds.push(trimmed);
  }

  const mode = req.mode === 'tracking_only' ? 'tracking_only' : 'all';

  return {
    siteIds,
    mode,
    dryRun: Boolean(req.dryRun),
    rejectedCount,
  };
}

// ---------------------------------------------------------------------------
// Pure Helpers: Running-Browser Process & Profile Metadata Parsing
// ---------------------------------------------------------------------------

/**
 * Parses `tasklist.exe /FO CSV /NH` output into a lowercase `Set` of running
 * executable image names (e.g., `'chrome.exe'`, `'msedge.exe'`).
 *
 * @param {unknown} stdout
 * @returns {Set<string>}
 */
function parseTasklistCsvOutput(stdout) {
  const running = new Set();
  if (typeof stdout !== 'string' || !stdout.trim()) return running;

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^"([^"]+)"\s*,/.exec(trimmed);
    if (match && match[1]) {
      const imageName = match[1].trim().toLowerCase();
      if (imageName.endsWith('.exe')) {
        running.add(imageName);
      }
    }
  }
  return running;
}

/**
 * Detects currently running Windows executable names via `tasklist.exe /FO CSV /NH`.
 *
 * @param {{ platform?: string }} [opts]
 * @returns {Promise<{ ok: boolean, processes: Set<string>, warning?: string }>}
 */
function detectRunningProcesses(opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform !== 'win32') {
    return Promise.resolve({ ok: true, processes: new Set() });
  }

  return new Promise((resolve) => {
    execFile(
      'tasklist.exe',
      ['/FO', 'CSV', '/NH'],
      { windowsHide: true, timeout: 8000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          resolve({
            ok: false,
            processes: new Set(),
            warning: `Could not check running browser processes (${(stderr || error.message || 'tasklist failed').trim()}). Close open browsers before clearing cookies.`,
          });
          return;
        }
        resolve({
          ok: true,
          processes: parseTasklistCsvOutput(stdout),
        });
      }
    );
  });
}

/**
 * Reads Chromium's `Local State` JSON (read-only, size-bounded) to map profile
 * directory names (`Default`, `Profile 1`) to human-friendly profile labels.
 *
 * @param {string} userDataRealPath
 * @returns {Record<string, string>}
 */
function readChromiumProfileNames(userDataRealPath) {
  const names = {};
  const localStatePath = path.join(userDataRealPath, 'Local State');
  const st = safeLstat(localStatePath);
  if (!st || !st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > MAX_LOCAL_STATE_BYTES) {
    return names;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(localStatePath, 'utf8'));
    const infoCache = parsed?.profile?.info_cache;
    if (infoCache && typeof infoCache === 'object') {
      for (const [folder, meta] of Object.entries(infoCache)) {
        if (!meta || typeof meta !== 'object') continue;
        const label =
          (typeof meta.name === 'string' && meta.name.trim()) ||
          (typeof meta.shortcut_name === 'string' && meta.shortcut_name.trim()) ||
          '';
        if (label) {
          names[folder.toLowerCase()] = label;
        }
      }
    }
  } catch {
    // Non-fatal fallback to folder names.
  }

  return names;
}

/**
 * Parses Firefox `profiles.ini` text to map profile folder basenames to friendly names.
 *
 * @param {string} iniText
 * @returns {Record<string, string>}
 */
function parseFirefoxProfilesIni(iniText) {
  const names = {};
  if (typeof iniText !== 'string' || !iniText.trim()) return names;

  let currentName = '';
  let currentPath = '';

  const flush = () => {
    if (currentName && currentPath) {
      const folder = path.basename(currentPath.replace(/\\/g, '/')).trim().toLowerCase();
      if (folder) {
        names[folder] = currentName;
      }
    }
    currentName = '';
    currentPath = '';
  };

  for (const rawLine of iniText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      flush();
      continue;
    }
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim().toLowerCase();
    const val = line.slice(eqIdx + 1).trim();
    if (key === 'name') currentName = val;
    if (key === 'path') currentPath = val;
  }
  flush();
  return names;
}

function readFirefoxProfileNames(profilesDirRealPath) {
  const iniPath = path.join(path.dirname(profilesDirRealPath), 'profiles.ini');
  const st = safeLstat(iniPath);
  if (!st || !st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > MAX_PROFILES_INI_BYTES) {
    return {};
  }
  try {
    return parseFirefoxProfilesIni(fs.readFileSync(iniPath, 'utf8'));
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// SQLite Read-Only Cookie Extraction & Site Grouping
// ---------------------------------------------------------------------------

/**
 * Returns `true` when an error thrown during file copy or SQLite access indicates
 * the database is locked by a running browser process.
 *
 * @param {unknown} err
 * @returns {boolean}
 */
function isLockError(err) {
  if (!err || typeof err !== 'object') return false;
  const code = String(err.code || err.errcode || '');
  const msg = String(err.message || '');
  if (LOCKED_ERRNO_CODES.has(code)) return true;
  return /database is locked|resource busy|EBUSY|EPERM|EACCES|SQLITE_BUSY|SQLITE_LOCKED/i.test(msg);
}

/**
 * Reads cookie metadata rows from a verified browser SQLite cookie DB by copying
 * it (plus any `-wal`/`-shm` companions) to an isolated temp folder first so the
 * live browser profile is never mutated or locked during scanning.
 *
 * Never reads cookie `value` or `encrypted_value` columns.
 *
 * @param {string} dbPath
 * @param {'chromium' | 'chromium_flat' | 'firefox'} engine
 * @returns {{
 *   ok: boolean,
 *   locked: boolean,
 *   rows: Array<{
 *     hostKey: string,
 *     name: string,
 *     createdAtMs: number | null,
 *     lastAccessedAtMs: number | null,
 *     expiresAtMs: number | null,
 *     isPersistent: boolean,
 *   }>,
 *   error?: string,
 * }}
 */
function readCookieRowsFromDb(dbPath, engine) {
  const sqlite = getSqliteModule();
  if (!sqlite) {
    return {
      ok: false,
      locked: false,
      rows: [],
      error: 'Built-in SQLite reader is unavailable in this runtime.',
    };
  }

  let tempDir = null;
  let db = null;
  try {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-ck-read-'));
    const baseName = path.basename(dbPath);
    const tempDbPath = path.join(tempDir, baseName);

    fs.copyFileSync(dbPath, tempDbPath);

    // Copy optional WAL/SHM companions when present so uncheckpointed Firefox/Chromium cookies are visible.
    for (const suffix of ['-wal', '-shm']) {
      const companion = `${dbPath}${suffix}`;
      const st = safeLstat(companion);
      if (st && st.isFile() && !st.isSymbolicLink()) {
        try {
          fs.copyFileSync(companion, `${tempDbPath}${suffix}`);
        } catch {
          // Non-fatal if companion disappeared or cannot be copied.
        }
      }
    }

    db = new sqlite.DatabaseSync(tempDbPath, { readOnly: true });

    if (engine === 'firefox') {
      const cols = new Set(
        db
          .prepare('PRAGMA table_info(moz_cookies)')
          .all()
          .map((c) => String(c.name || '').toLowerCase())
      );
      if (!cols.has('host') || !cols.has('name')) {
        return { ok: true, locked: false, rows: [] };
      }

      const hasCreation = cols.has('creationtime');
      const hasLastAccessed = cols.has('lastaccessed');
      const hasExpiry = cols.has('expiry');

      const sql = `
        SELECT
          host AS host_key,
          name,
          ${hasCreation ? 'CAST(creationTime / 1000 AS INTEGER)' : '0'} AS created_ms,
          ${hasLastAccessed ? 'CAST(lastAccessed / 1000 AS INTEGER)' : '0'} AS accessed_ms,
          ${hasExpiry ? 'expiry' : '0'} AS expiry_sec
        FROM moz_cookies
      `;

      const rawRows = db.prepare(sql).all();
      const rows = [];
      for (const r of rawRows) {
        const hostKey = typeof r.host_key === 'string' ? r.host_key.trim() : '';
        const name = typeof r.name === 'string' ? r.name : '';
        if (!hostKey) continue;
        const expiresAtMs = Number(r.expiry_sec) > 0 ? clampValidUnixMs(Number(r.expiry_sec) * 1000) : null;
        rows.push({
          hostKey,
          name,
          createdAtMs: clampValidUnixMs(r.created_ms),
          lastAccessedAtMs: clampValidUnixMs(r.accessed_ms),
          expiresAtMs,
          isPersistent: expiresAtMs !== null,
        });
      }
      return { ok: true, locked: false, rows };
    }

    // Chromium / Opera
    const cols = new Set(
      db
        .prepare('PRAGMA table_info(cookies)')
        .all()
        .map((c) => String(c.name || '').toLowerCase())
    );
    if (!cols.has('host_key') || !cols.has('name')) {
      return { ok: true, locked: false, rows: [] };
    }

    const hasCreation = cols.has('creation_utc');
    const hasLastAccess = cols.has('last_access_utc');
    const hasExpires = cols.has('expires_utc');
    const hasPersistent = cols.has('is_persistent');

    const sql = `
      SELECT
        host_key,
        name,
        ${hasCreation ? 'CAST(creation_utc / 1000 AS INTEGER)' : '0'} AS created_webkit_ms,
        ${hasLastAccess ? 'CAST(last_access_utc / 1000 AS INTEGER)' : '0'} AS accessed_webkit_ms,
        ${hasExpires ? 'CAST(expires_utc / 1000 AS INTEGER)' : '0'} AS expires_webkit_ms,
        ${hasPersistent ? 'is_persistent' : '1'} AS is_persistent
      FROM cookies
    `;

    const rawRows = db.prepare(sql).all();
    const rows = [];
    for (const r of rawRows) {
      const hostKey = typeof r.host_key === 'string' ? r.host_key.trim() : '';
      const name = typeof r.name === 'string' ? r.name : '';
      if (!hostKey) continue;
      const expiresAtMs = webkitMsToUnixMs(r.expires_webkit_ms);
      rows.push({
        hostKey,
        name,
        createdAtMs: webkitMsToUnixMs(r.created_webkit_ms),
        lastAccessedAtMs: webkitMsToUnixMs(r.accessed_webkit_ms),
        expiresAtMs,
        isPersistent: Boolean(r.is_persistent) || expiresAtMs !== null,
      });
    }
    return { ok: true, locked: false, rows };
  } catch (err) {
    const locked = isLockError(err);
    return {
      ok: false,
      locked,
      rows: [],
      error: locked
        ? 'Cookie database is locked while this browser is running. Close the browser and scan again.'
        : err instanceof Error
        ? err.message
        : 'Could not read browser cookie database.',
    };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close errors.
      }
    }
    if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors.
      }
    }
  }
}

/**
 * Aggregates raw cookie rows from a single browser profile into normalized
 * per-site (`CookieSiteRecord`) entries with tracker classification and age metrics.
 *
 * @param {Array<{
 *   hostKey: string,
 *   name: string,
 *   createdAtMs: number | null,
 *   lastAccessedAtMs: number | null,
 *   expiresAtMs: number | null,
 *   isPersistent: boolean,
 * }>} rows
 * @param {{
 *   browserDef: typeof BROWSER_DEFINITIONS[number],
 *   profileFolder: string,
 *   profileName: string,
 *   isBrowserRunning: boolean,
 *   dbPath: string,
 *   allowedRootRealPath: string,
 *   allowedFileNames: Set<string>,
 *   nowMs?: number,
 * }} ctx
 */
function aggregateProfileCookieRows(rows, ctx) {
  const nowMs = typeof ctx.nowMs === 'number' ? ctx.nowMs : Date.now();
  const byDomain = new Map();

  for (const row of rows) {
    const domainInfo = classifyDomain(row.hostKey);
    const domain = domainInfo.rootDomain;
    if (!domain) continue;

    let group = byDomain.get(domain);
    if (!group) {
      group = {
        domain,
        isKnownTrackerDomain: domainInfo.isKnownTracker,
        trackerLabel: domainInfo.label,
        hostKeys: new Set(),
        trackingCookiePairs: new Map(),
        cookieCount: 0,
        trackerCookieCount: 0,
        persistentCount: 0,
        oldestCreatedMs: null,
        lastAccessedMs: null,
        longestExpiryMs: null,
        cookies: [],
      };
      byDomain.set(domain, group);
    }

    if (domainInfo.isKnownTracker && !group.isKnownTrackerDomain) {
      group.isKnownTrackerDomain = true;
      group.trackerLabel = domainInfo.label;
    }

    group.hostKeys.add(row.hostKey);
    group.cookieCount++;
    if (row.isPersistent) group.persistentCount++;

    const cookieClass = classifyCookieName(row.name, {
      isKnownTrackerDomain: group.isKnownTrackerDomain,
      domainTrackerLabel: group.trackerLabel,
    });
    if (cookieClass.isTracker) {
      group.trackerCookieCount++;
      const pairKey = `${row.hostKey}\0${row.name}`;
      if (!group.trackingCookiePairs.has(pairKey)) {
        group.trackingCookiePairs.set(pairKey, { hostKey: row.hostKey, name: row.name });
      }
    }

    if (row.createdAtMs !== null && (group.oldestCreatedMs === null || row.createdAtMs < group.oldestCreatedMs)) {
      group.oldestCreatedMs = row.createdAtMs;
    }
    if (
      row.lastAccessedAtMs !== null &&
      (group.lastAccessedMs === null || row.lastAccessedAtMs > group.lastAccessedMs)
    ) {
      group.lastAccessedMs = row.lastAccessedAtMs;
    }
    if (row.expiresAtMs !== null && (group.longestExpiryMs === null || row.expiresAtMs > group.longestExpiryMs)) {
      group.longestExpiryMs = row.expiresAtMs;
    }

    group.cookies.push({
      name: row.name,
      hostKey: row.hostKey,
      ...(row.createdAtMs !== null ? { createdAt: new Date(row.createdAtMs).toISOString() } : {}),
      ...(row.lastAccessedAtMs !== null
        ? { lastAccessedAt: new Date(row.lastAccessedAtMs).toISOString() }
        : {}),
      ...(row.expiresAtMs !== null ? { expiresAt: new Date(row.expiresAtMs).toISOString() } : {}),
      isPersistent: row.isPersistent,
      isTracker: cookieClass.isTracker,
      ...(cookieClass.reason ? { trackerReason: cookieClass.reason } : {}),
      _sortCreatedMs: row.createdAtMs ?? nowMs,
    });
  }

  const entries = [];
  for (const group of byDomain.values()) {
    const oldestCookieAgeDays =
      group.oldestCreatedMs !== null
        ? Math.max(0, Math.floor((nowMs - group.oldestCreatedMs) / MS_PER_DAY))
        : 0;
    const daysSinceLastAccess =
      group.lastAccessedMs !== null
        ? Math.max(0, Math.floor((nowMs - group.lastAccessedMs) / MS_PER_DAY))
        : null;

    const isStale =
      daysSinceLastAccess !== null
        ? daysSinceLastAccess >= STALE_THRESHOLD_DAYS
        : oldestCookieAgeDays >= STALE_THRESHOLD_DAYS;

    let category = 'site';
    if (group.isKnownTrackerDomain) {
      category = 'tracker';
    } else if (isStale) {
      category = 'stale';
    } else if (group.trackerCookieCount > 0) {
      category = 'has_tracking_cookies';
    }

    // Prioritize tracker cookies & oldest cookies in the inline sample preview.
    group.cookies.sort((a, b) => {
      if (a.isTracker !== b.isTracker) return a.isTracker ? -1 : 1;
      return a._sortCreatedMs - b._sortCreatedMs;
    });
    const sampleCookies = group.cookies
      .slice(0, MAX_SAMPLE_COOKIES_PER_SITE)
      .map(({ _sortCreatedMs, ...clean }) => clean);

    const id = makeCookieSiteId(ctx.browserDef.browserId, ctx.profileFolder, group.domain);
    const hostKeys = Array.from(group.hostKeys).sort();

    const record = {
      id,
      domain: group.domain,
      hostKeys,
      browserId: ctx.browserDef.browserId,
      browserName: ctx.browserDef.browserName,
      engine: ctx.browserDef.engine,
      profileFolder: ctx.profileFolder,
      profileName: ctx.profileName,
      cookieCount: group.cookieCount,
      trackerCookieCount: group.trackerCookieCount,
      persistentCount: group.persistentCount,
      category,
      isKnownTrackerDomain: group.isKnownTrackerDomain,
      ...(group.trackerLabel ? { trackerLabel: group.trackerLabel } : {}),
      isStale,
      oldestCookieAgeDays,
      daysSinceLastAccess,
      ...(group.oldestCreatedMs !== null
        ? { oldestCreatedAt: new Date(group.oldestCreatedMs).toISOString() }
        : {}),
      ...(group.lastAccessedMs !== null
        ? { lastAccessedAt: new Date(group.lastAccessedMs).toISOString() }
        : {}),
      ...(group.longestExpiryMs !== null
        ? { longestExpiryAt: new Date(group.longestExpiryMs).toISOString() }
        : {}),
      isBrowserRunning: ctx.isBrowserRunning,
      sampleCookies,
    };

    entries.push({
      record,
      dbPath: ctx.dbPath,
      engine: ctx.browserDef.engine,
      browserDef: ctx.browserDef,
      allowedRootRealPath: ctx.allowedRootRealPath,
      allowedFileNames: ctx.allowedFileNames,
      hostKeys,
      trackingCookiePairs: Array.from(group.trackingCookiePairs.values()),
    });
  }

  return entries;
}

// ---------------------------------------------------------------------------
// Profile DB Discovery
// ---------------------------------------------------------------------------

function resolveBrowserRootPath(browserDef, env = process.env) {
  const baseEnv =
    env && typeof env[browserDef.envRootKey] === 'string' ? env[browserDef.envRootKey].trim() : '';
  if (!baseEnv) return null;
  return path.join(baseEnv, ...browserDef.relativePath);
}

/**
 * Resolves the primary verified SQLite cookie database file inside `profileDir`.
 *
 * @param {string} profileDir
 * @param {string} allowedRootRealPath
 * @param {'chromium' | 'chromium_flat' | 'firefox'} engine
 * @returns {{ dbPath: string, sizeBytes: number } | null}
 */
function findProfileCookieDb(profileDir, allowedRootRealPath, engine) {
  if (engine === 'firefox') {
    const candidate = path.join(profileDir, 'cookies.sqlite');
    const check = verifySafeCookieFile(candidate, allowedRootRealPath, FIREFOX_DB_FILENAMES);
    return check.safe ? { dbPath: candidate, sizeBytes: check.sizeBytes } : null;
  }

  // Chromium prefers modern `Network\Cookies`, falling back to legacy `Cookies`.
  const candidates = [path.join(profileDir, 'Network', 'Cookies'), path.join(profileDir, 'Cookies')];
  for (const candidate of candidates) {
    const check = verifySafeCookieFile(candidate, allowedRootRealPath, CHROMIUM_DB_FILENAMES);
    if (check.safe) {
      return { dbPath: candidate, sizeBytes: check.sizeBytes };
    }
  }
  return null;
}

/**
 * Discovers profiles & per-site cookies for a single allowlisted browser.
 */
function discoverBrowserSites(browserDef, opts = {}) {
  const env = opts.env || process.env;
  const runningSet = opts.runningProcesses instanceof Set ? opts.runningProcesses : new Set();
  const nowMs = typeof opts.nowMs === 'number' ? opts.nowMs : Date.now();

  const rawRoot = resolveBrowserRootPath(browserDef, env);
  const rootRealPath = resolveSafeBrowserRoot(rawRoot);
  if (!rootRealPath) {
    return { profiles: [], siteEntries: [] };
  }

  const runningProcesses = browserDef.processNames.filter((p) => runningSet.has(p.toLowerCase()));
  const isBrowserRunning = runningProcesses.length > 0;
  const allowedFileNames =
    browserDef.engine === 'firefox' ? FIREFOX_DB_FILENAMES : CHROMIUM_DB_FILENAMES;

  const profiles = [];
  const siteEntries = [];

  const inspectProfile = (profileFolder, profileName, profileDir) => {
    const found = findProfileCookieDb(profileDir, rootRealPath, browserDef.engine);
    if (!found) return;

    const readRes = readCookieRowsFromDb(found.dbPath, browserDef.engine);
    const entries = readRes.ok
      ? aggregateProfileCookieRows(readRes.rows, {
          browserDef,
          profileFolder,
          profileName: profileName || profileFolder,
          isBrowserRunning,
          dbPath: found.dbPath,
          allowedRootRealPath: rootRealPath,
          allowedFileNames,
          nowMs,
        })
      : [];

    let trackerSiteCount = 0;
    let staleSiteCount = 0;
    let cookieCount = 0;
    for (const entry of entries) {
      siteEntries.push(entry);
      cookieCount += entry.record.cookieCount;
      if (entry.record.isKnownTrackerDomain) trackerSiteCount++;
      if (entry.record.isStale) staleSiteCount++;
    }

    profiles.push({
      browserId: browserDef.browserId,
      browserName: browserDef.browserName,
      engine: browserDef.engine,
      profileFolder,
      profileName: profileName || profileFolder,
      siteCount: entries.length,
      cookieCount,
      trackerSiteCount,
      staleSiteCount,
      dbSizeBytes: found.sizeBytes,
      isRunning: isBrowserRunning,
      runningProcesses,
      isLockedForRead: readRes.locked,
      ...(readRes.error ? { readError: readRes.error } : {}),
      displayDbPath: found.dbPath,
    });
  };

  if (browserDef.engine === 'chromium_flat') {
    inspectProfile('Default', 'Default Profile', rootRealPath);
    return { profiles, siteEntries };
  }

  let dirEntries;
  try {
    dirEntries = fs.readdirSync(rootRealPath, { withFileTypes: true });
  } catch {
    return { profiles, siteEntries };
  }

  const friendlyNames =
    browserDef.engine === 'firefox'
      ? readFirefoxProfileNames(rootRealPath)
      : readChromiumProfileNames(rootRealPath);

  for (const dirent of dirEntries) {
    if (dirent.isSymbolicLink() || !dirent.isDirectory()) continue;
    const folderName = dirent.name;
    const lowerName = folderName.toLowerCase();
    if (browserDef.engine === 'chromium' && CHROMIUM_NON_PROFILE_DIRS.has(lowerName)) {
      continue;
    }
    const profileDir = path.join(rootRealPath, folderName);
    inspectProfile(folderName, friendlyNames[lowerName] || folderName, profileDir);
  }

  return { profiles, siteEntries };
}

// ---------------------------------------------------------------------------
// Public IPC Operations: Per-Site Scan & Surgical SQLite Cleanup
// ---------------------------------------------------------------------------

/**
 * Scans all allowlisted Windows browser SQLite cookie databases, extracts
 * per-site cookie inventories, classifies ad/tracking domains & multi-year
 * stale sites offline, and caches opaque `cks_*` site IDs in memory.
 *
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   platform?: string,
 *   browsers?: typeof BROWSER_DEFINITIONS,
 *   nowMs?: number,
 *   detectProcesses?: () => Promise<{ ok: boolean, processes: Set<string>, warning?: string }>,
 * }} [opts]
 * @returns {Promise<object>}
 */
async function scanBrowserCookies(opts = {}) {
  const startedAt = Date.now();
  const env = opts.env || process.env;
  const browserDefs = Array.isArray(opts.browsers) ? opts.browsers : BROWSER_DEFINITIONS;
  const nowMs = typeof opts.nowMs === 'number' ? opts.nowMs : Date.now();
  const warnings = [];

  const sqlite = getSqliteModule();
  if (!sqlite) {
    return {
      scannedAt: new Date(nowMs).toISOString(),
      status: 'unavailable',
      profiles: [],
      sites: [],
      totalSites: 0,
      totalCookies: 0,
      trackerSiteCount: 0,
      staleSiteCount: 0,
      runningBrowsers: [],
      warnings: ['Built-in SQLite support is unavailable in this runtime.'],
      error: 'Built-in SQLite support is unavailable in this runtime.',
    };
  }

  const procResult = opts.detectProcesses
    ? await opts.detectProcesses()
    : await detectRunningProcesses({ platform: opts.platform });

  if (procResult?.warning) {
    warnings.push(procResult.warning);
  }
  const runningProcesses =
    procResult?.processes instanceof Set ? procResult.processes : new Set();

  cachedSitesById.clear();

  const profiles = [];
  const sites = [];
  const runningBrowserSet = new Set();
  const lockedBrowserNames = new Set();

  for (const browserDef of browserDefs) {
    const { profiles: bProfiles, siteEntries } = discoverBrowserSites(browserDef, {
      env,
      runningProcesses,
      nowMs,
    });
    for (const p of bProfiles) {
      profiles.push(p);
      if (p.isRunning) runningBrowserSet.add(p.browserId);
      if (p.isLockedForRead) lockedBrowserNames.add(p.browserName);
    }
    for (const entry of siteEntries) {
      cachedSitesById.set(entry.record.id, entry);
      sites.push(entry.record);
    }
  }

  // Default order: known trackers first, then oldest cookies, then domain A-Z.
  sites.sort((a, b) => {
    if (a.isKnownTrackerDomain !== b.isKnownTrackerDomain) {
      return a.isKnownTrackerDomain ? -1 : 1;
    }
    if (b.oldestCookieAgeDays !== a.oldestCookieAgeDays) {
      return b.oldestCookieAgeDays - a.oldestCookieAgeDays;
    }
    return a.domain.localeCompare(b.domain);
  });

  if (lockedBrowserNames.size > 0) {
    const names = Array.from(lockedBrowserNames).sort();
    warnings.push(
      `${names.join(', ')} ${names.length === 1 ? 'locks its' : 'lock their'} cookie database while running. Close ${names.length === 1 ? 'it' : 'them'} and click Scan Again to inspect and clean ${names.length === 1 ? 'its' : 'their'} site cookies.`
    );
  } else if (runningBrowserSet.size > 0) {
    const runningNames = Array.from(
      new Set(profiles.filter((p) => p.isRunning).map((p) => p.browserName))
    ).sort();
    warnings.push(
      `${runningNames.join(', ')} ${runningNames.length === 1 ? 'is' : 'are'} currently running. Close ${runningNames.length === 1 ? 'it' : 'them'} before removing cookies from ${runningNames.length === 1 ? 'that browser' : 'those browsers'}.`
    );
  }

  const totalCookies = sites.reduce((sum, s) => sum + s.cookieCount, 0);
  const trackerSiteCount = sites.filter((s) => s.isKnownTrackerDomain).length;
  const staleSiteCount = sites.filter((s) => s.isStale).length;
  const profilesLocked = profiles.filter((p) => p.isLockedForRead).length;
  const profilesRead = profiles.filter((p) => !p.isLockedForRead && !p.readError).length;

  return {
    scannedAt: new Date(nowMs).toISOString(),
    status: (procResult && procResult.ok === false) || profilesLocked > 0 ? 'partial' : 'ok',
    profiles,
    sites,
    totalSites: sites.length,
    totalCookies,
    trackerSiteCount,
    staleSiteCount,
    runningBrowsers: Array.from(runningBrowserSet),
    warnings,
    scanStats: {
      durationMs: Math.max(0, Date.now() - startedAt),
      browsersChecked: browserDefs.length,
      profilesDetected: profiles.length,
      profilesRead,
      profilesLocked,
      totalSites: sites.length,
      totalCookies,
      trackerSites: trackerSiteCount,
      staleSites: staleSiteCount,
    },
  };
}

/**
 * Surgically deletes cookies for the requested opaque `siteIds` inside their
 * respective Chromium / Firefox SQLite databases.
 *
 * - Never touches other websites' cookies.
 * - In `mode: 'tracking_only'`, deletes only flagged tracking cookies on regular
 *   sites (preserving logins) while deleting all cookies on known tracker domains.
 * - Re-verifies path safety, symlinks, and running processes immediately before
 *   modifying any database.
 *
 * @param {unknown} rawRequest
 * @param {{
 *   platform?: string,
 *   detectProcesses?: () => Promise<{ ok: boolean, processes: Set<string>, warning?: string }>,
 *   onProgress?: (event: object) => void,
 * }} [opts]
 * @returns {Promise<object>}
 */
async function cleanBrowserCookies(rawRequest, opts = {}) {
  const sanitized = sanitizeCookieCleanupRequest(rawRequest);
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};

  if (sanitized.siteIds.length === 0) {
    return {
      success: false,
      dryRun: sanitized.dryRun,
      mode: sanitized.mode,
      totalSitesCleaned: 0,
      totalCookiesRemoved: 0,
      totalSkippedRunning: 0,
      totalSkippedLocked: 0,
      outcomes: [],
      logs: ['No valid site cookie entries were selected.'],
      error: 'NO_VALID_TARGETS',
    };
  }

  const sqlite = getSqliteModule();
  if (!sqlite) {
    return {
      success: false,
      dryRun: sanitized.dryRun,
      mode: sanitized.mode,
      totalSitesCleaned: 0,
      totalCookiesRemoved: 0,
      totalSkippedRunning: 0,
      totalSkippedLocked: 0,
      outcomes: [],
      logs: ['Built-in SQLite support is unavailable in this runtime.'],
      error: 'SQLITE_UNAVAILABLE',
    };
  }

  if (cleanupInProgress) {
    return {
      success: false,
      dryRun: sanitized.dryRun,
      mode: sanitized.mode,
      totalSitesCleaned: 0,
      totalCookiesRemoved: 0,
      totalSkippedRunning: 0,
      totalSkippedLocked: 0,
      outcomes: [],
      logs: ['Another cookie cleanup is already in progress.'],
      error: 'CLEANUP_IN_PROGRESS',
    };
  }

  cleanupInProgress = true;
  const outcomes = [];
  const logs = [];

  try {
    const procResult = opts.detectProcesses
      ? await opts.detectProcesses()
      : await detectRunningProcesses({ platform: opts.platform });

    if (procResult?.warning) {
      logs.push(procResult.warning);
    }
    const runningProcesses =
      procResult?.processes instanceof Set ? procResult.processes : new Set();

    // Group selected site entries by DB file path so each SQLite DB opens once.
    const groupsByDb = new Map();
    let staleIdCount = 0;

    for (const siteId of sanitized.siteIds) {
      const cached = cachedSitesById.get(siteId);
      if (!cached) {
        staleIdCount++;
        continue;
      }
      let group = groupsByDb.get(cached.dbPath);
      if (!group) {
        group = {
          dbPath: cached.dbPath,
          engine: cached.engine,
          browserDef: cached.browserDef,
          profileName: cached.record.profileName,
          allowedRootRealPath: cached.allowedRootRealPath,
          allowedFileNames: cached.allowedFileNames,
          entries: [],
        };
        groupsByDb.set(cached.dbPath, group);
      }
      group.entries.push(cached);
    }

    if (staleIdCount > 0) {
      logs.push(
        `Skipped ${staleIdCount} site ID(s) not present in the latest scan snapshot. Rescan if needed.`
      );
    }

    for (const group of groupsByDb.values()) {
      const label = `${group.browserDef.browserName} (${group.profileName})`;
      const sitesTargeted = group.entries.length;

      onProgress({
        type: 'profile',
        browserId: group.browserDef.browserId,
        profileName: group.profileName,
        status: 'running',
        message: sanitized.dryRun
          ? `Previewing ${sitesTargeted} site(s) in ${label}...`
          : `Removing cookies for ${sitesTargeted} site(s) in ${label}...`,
      });

      // Re-verify symlink / root containment immediately before touching the DB.
      const pathCheck = verifySafeCookieFile(
        group.dbPath,
        group.allowedRootRealPath,
        group.allowedFileNames
      );
      if (!pathCheck.safe) {
        const msg = `Skipped ${label}: cookie database failed safety verification (${pathCheck.reason}).`;
        outcomes.push({
          browserId: group.browserDef.browserId,
          browserName: group.browserDef.browserName,
          profileName: group.profileName,
          status: 'skipped',
          sitesTargeted,
          sitesCleaned: 0,
          cookiesRemoved: 0,
          skippedRunningSites: 0,
          skippedLockedSites: 0,
          message: msg,
        });
        logs.push(msg);
        continue;
      }

      const isRunningNow = group.browserDef.processNames.some((proc) =>
        runningProcesses.has(proc.toLowerCase())
      );

      if (sanitized.dryRun) {
        let plannedCookies = 0;
        let plannedSites = 0;
        for (const entry of group.entries) {
          const count =
            sanitized.mode === 'tracking_only' && !entry.record.isKnownTrackerDomain
              ? entry.record.trackerCookieCount
              : entry.record.cookieCount;
          if (count > 0) {
            plannedCookies += count;
            plannedSites++;
          }
        }

        const msg = isRunningNow
          ? `Preview: ${plannedCookies} cookie(s) across ${plannedSites} site(s) found, but ${group.browserDef.browserName} is currently running. Close it before clearing.`
          : `Preview: ${plannedCookies} cookie(s) across ${plannedSites} site(s) ready to remove.`;

        const outcome = {
          browserId: group.browserDef.browserId,
          browserName: group.browserDef.browserName,
          profileName: group.profileName,
          status: isRunningNow ? 'skipped' : 'done',
          sitesTargeted,
          sitesCleaned: isRunningNow ? 0 : plannedSites,
          cookiesRemoved: isRunningNow ? 0 : plannedCookies,
          skippedRunningSites: isRunningNow ? sitesTargeted : 0,
          skippedLockedSites: 0,
          message: msg,
        };
        outcomes.push(outcome);
        logs.push(`${label}: ${msg}`);
        onProgress({
          type: 'profile',
          browserId: group.browserDef.browserId,
          profileName: group.profileName,
          status: outcome.status,
          message: msg,
        });
        continue;
      }

      if (isRunningNow) {
        const msg = `Skipped: close ${group.browserDef.browserName} before removing its site cookies.`;
        outcomes.push({
          browserId: group.browserDef.browserId,
          browserName: group.browserDef.browserName,
          profileName: group.profileName,
          status: 'skipped',
          sitesTargeted,
          sitesCleaned: 0,
          cookiesRemoved: 0,
          skippedRunningSites: sitesTargeted,
          skippedLockedSites: 0,
          message: msg,
        });
        logs.push(`${label}: ${msg}`);
        onProgress({
          type: 'profile',
          browserId: group.browserDef.browserId,
          profileName: group.profileName,
          status: 'skipped',
          message: msg,
        });
        continue;
      }

      // Surgical parameterized SQLite DELETE transaction
      let db = null;
      let inTx = false;
      try {
        db = new sqlite.DatabaseSync(group.dbPath);
        db.exec('PRAGMA busy_timeout = 3000');

        const tableName = group.engine === 'firefox' ? 'moz_cookies' : 'cookies';
        const hostCol = group.engine === 'firefox' ? 'host' : 'host_key';

        const deleteByHostStmt = db.prepare(`DELETE FROM ${tableName} WHERE ${hostCol} = ?`);
        const deleteByHostAndNameStmt = db.prepare(
          `DELETE FROM ${tableName} WHERE ${hostCol} = ? AND name = ?`
        );

        let cookiesRemoved = 0;
        let sitesCleaned = 0;

        db.exec('BEGIN IMMEDIATE');
        inTx = true;

        for (const entry of group.entries) {
          let siteDeleted = 0;
          const deleteWholeSite =
            sanitized.mode === 'all' || entry.record.isKnownTrackerDomain;

          if (deleteWholeSite) {
            for (const hostKey of entry.hostKeys) {
              const info = deleteByHostStmt.run(hostKey);
              siteDeleted += Number(info?.changes) || 0;
            }
          } else {
            for (const pair of entry.trackingCookiePairs) {
              const info = deleteByHostAndNameStmt.run(pair.hostKey, pair.name);
              siteDeleted += Number(info?.changes) || 0;
            }
          }

          if (siteDeleted > 0) {
            cookiesRemoved += siteDeleted;
            sitesCleaned++;
          }
        }

        db.exec('COMMIT');
        inTx = false;

        const msg =
          cookiesRemoved > 0
            ? `Removed ${cookiesRemoved} cookie(s) across ${sitesCleaned} site(s).`
            : 'No matching cookies remained in this profile.';

        outcomes.push({
          browserId: group.browserDef.browserId,
          browserName: group.browserDef.browserName,
          profileName: group.profileName,
          status: 'done',
          sitesTargeted,
          sitesCleaned,
          cookiesRemoved,
          skippedRunningSites: 0,
          skippedLockedSites: 0,
          message: msg,
        });
        logs.push(`${label}: ${msg}`);
        onProgress({
          type: 'profile',
          browserId: group.browserDef.browserId,
          profileName: group.profileName,
          status: 'done',
          message: msg,
        });
      } catch (err) {
        if (db && inTx) {
          try {
            db.exec('ROLLBACK');
          } catch {
            // Ignore rollback errors.
          }
        }
        const locked = isLockError(err);
        const msg = locked
          ? `Skipped: ${group.browserDef.browserName} cookie database is locked by a running process.`
          : `Failed to update ${label}: ${err instanceof Error ? err.message : 'SQLite error'}`;
        outcomes.push({
          browserId: group.browserDef.browserId,
          browserName: group.browserDef.browserName,
          profileName: group.profileName,
          status: locked ? 'skipped' : 'failed',
          sitesTargeted,
          sitesCleaned: 0,
          cookiesRemoved: 0,
          skippedRunningSites: 0,
          skippedLockedSites: locked ? sitesTargeted : 0,
          message: msg,
        });
        logs.push(`${label}: ${msg}`);
        onProgress({
          type: 'profile',
          browserId: group.browserDef.browserId,
          profileName: group.profileName,
          status: locked ? 'skipped' : 'failed',
          message: msg,
        });
      } finally {
        if (db) {
          try {
            db.close();
          } catch {
            // Ignore close errors.
          }
        }
      }
    }

    const totalSitesCleaned = outcomes.reduce((s, o) => s + o.sitesCleaned, 0);
    const totalCookiesRemoved = outcomes.reduce((s, o) => s + o.cookiesRemoved, 0);
    const totalSkippedRunning = outcomes.reduce((s, o) => s + o.skippedRunningSites, 0);
    const totalSkippedLocked = outcomes.reduce((s, o) => s + o.skippedLockedSites, 0);

    const anySucceeded = outcomes.some((o) => o.status === 'done' || o.status === 'partial');
    const summaryMsg = sanitized.dryRun
      ? `Preview complete: ${totalCookiesRemoved} cookie(s) across ${totalSitesCleaned} site(s) ready to remove.`
      : anySucceeded
      ? `Removed ${totalCookiesRemoved} cookie(s) across ${totalSitesCleaned} site(s).`
      : totalSkippedRunning > 0
      ? 'Close running browsers before removing their site cookies.'
      : 'No site cookies were removed.';

    onProgress({ type: 'complete', message: summaryMsg });

    return {
      success: anySucceeded,
      dryRun: sanitized.dryRun,
      mode: sanitized.mode,
      totalSitesCleaned,
      totalCookiesRemoved,
      totalSkippedRunning,
      totalSkippedLocked,
      outcomes,
      logs,
      ...(anySucceeded
        ? {}
        : {
            error:
              totalSkippedRunning > 0
                ? 'BROWSER_RUNNING'
                : totalSkippedLocked > 0
                ? 'FILES_LOCKED'
                : 'NO_TARGETS_CLEANED',
          }),
    };
  } finally {
    cleanupInProgress = false;
  }
}

module.exports = {
  BROWSER_DEFINITIONS,
  STALE_THRESHOLD_DAYS,
  makeCookieSiteId,
  webkitMsToUnixMs,
  clampValidUnixMs,
  isPathStrictlyInsideRoot,
  resolveSafeBrowserRoot,
  verifySafeCookieFile,
  sanitizeCookieCleanupRequest,
  parseTasklistCsvOutput,
  detectRunningProcesses,
  readChromiumProfileNames,
  parseFirefoxProfilesIni,
  readFirefoxProfileNames,
  resolveBrowserRootPath,
  readCookieRowsFromDb,
  aggregateProfileCookieRows,
  scanBrowserCookies,
  cleanBrowserCookies,
  getCachedSiteCount,
  clearCachedSites,
};
