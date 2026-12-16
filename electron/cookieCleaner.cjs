/**
 * @fileoverview Section 5 Core Engine: Browser Cookie Cleaner.
 *
 * Implements strictly allowlisted, ID-only, preview-first Windows browser
 * cookie discovery and safe cleanup across major desktop browsers:
 *   - Chromium-based multi-profile browsers: Google Chrome, Microsoft Edge,
 *     Brave, Vivaldi (`%LOCALAPPDATA%\...\User Data\<Profile>\Network\Cookies*`
 *     and legacy `<Profile>\Cookies*`)
 *   - Chromium flat-profile browsers: Opera, Opera GX (`%APPDATA%\Opera Software\...`)
 *   - Gecko/Firefox profiles: Mozilla Firefox
 *     (`%APPDATA%\Mozilla\Firefox\Profiles\<profile>\cookies.sqlite*`)
 *
 * Security & Reliability Guardrails:
 *   1. **ID-only IPC boundary**: The renderer NEVER sends raw filesystem paths.
 *      Every discovered profile receives an opaque `ck_<12-hex>` ID stored
 *      strictly in memory inside `cachedTargetsById`.
 *   2. **Strict filename & root allowlist**: Only exact cookie database files
 *      and their SQLite journal/WAL/SHM companions inside canonical browser
 *      roots can ever be measured or unlinked.
 *   3. **Symlink / NTFS junction rejection**: Every root, profile, `Network`
 *      subdirectory, and target file is verified with `lstatSync` + `realpathSync`
 *      containment both at scan time and again immediately before deletion
 *      (TOCTOU defense).
 *   4. **Running-browser protection & honest lock reporting**: Detects live
 *      browser processes (`tasklist.exe /FO CSV /NH`) and refuses to delete
 *      cookie DBs while their browser is running so active SQLite stores are
 *      never partially corrupted. Any residual `EBUSY`/`EPERM`/`EACCES` locks
 *      are reported honestly under `skippedLocked`.
 *   5. **Non-elevated**: Operates strictly inside the current user's AppData
 *      directories with zero UAC elevation required.
 *
 * All pure parsing, validation, path-guard, and discovery helpers are exported
 * so `tests/core/cookieCleaner.test.ts` can verify them completely offline.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { normalizeComparePath, hasUnsafePathSyntax } = require('./utils.cjs');

// ---------------------------------------------------------------------------
// Allowlisted Browser Definitions & Cookie Filenames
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

const CHROMIUM_COOKIE_FILENAMES = ['Cookies', 'Cookies-journal', 'Cookies-wal', 'Cookies-shm'];
const CHROMIUM_COOKIE_FILENAME_SET = new Set(CHROMIUM_COOKIE_FILENAMES.map((n) => n.toLowerCase()));

const FIREFOX_COOKIE_FILENAMES = [
  'cookies.sqlite',
  'cookies.sqlite-wal',
  'cookies.sqlite-shm',
  'cookies.sqlite-journal',
];
const FIREFOX_COOKIE_FILENAME_SET = new Set(FIREFOX_COOKIE_FILENAMES.map((n) => n.toLowerCase()));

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

const RE_SAFE_TARGET_ID = /^ck_[a-f0-9]{12}$/;
const MAX_LOCAL_STATE_BYTES = 5 * 1024 * 1024;
const MAX_PROFILES_INI_BYTES = 512 * 1024;
const MAX_TARGET_IDS_PER_REQUEST = 100;

const LOCKED_ERRNO_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

// ---------------------------------------------------------------------------
// In-Memory Scan Snapshot & Cleanup Mutex
// ---------------------------------------------------------------------------

/**
 * In-memory map of opaque target IDs issued by the most recent scan.
 * Never exposed to the renderer; used to resolve ID-only cleanup requests.
 *
 * @type {Map<string, {
 *   target: object,
 *   browserDef: object,
 *   allowedRootRealPath: string,
 *   allowedFileNames: Set<string>,
 *   filePaths: string[],
 * }>}
 */
const cachedTargetsById = new Map();

/** Sequential execution guard preventing concurrent cookie cleanup mutations. */
let cleanupInProgress = false;

/** Returns the number of currently cached cookie targets (for testing). */
function getCachedTargetCount() {
  return cachedTargetsById.size;
}

/** Clears the in-memory target snapshot (for testing). */
function clearCachedTargets() {
  cachedTargetsById.clear();
}

// ---------------------------------------------------------------------------
// Pure Helpers: IDs, Path Safety & Validation
// ---------------------------------------------------------------------------

/**
 * Generates a deterministic opaque target identifier for a browser profile.
 *
 * @param {string} browserId
 * @param {string} profileFolder
 * @returns {string}
 */
function makeCookieTargetId(browserId, profileFolder) {
  const digest = crypto
    .createHash('sha256')
    .update(`${String(browserId || '').toLowerCase()}:${String(profileFolder || '').toLowerCase()}`)
    .digest('hex')
    .slice(0, 12);
  return `ck_${digest}`;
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

/**
 * Safely returns `lstatSync` metadata for `targetPath`, or `null` if missing/inaccessible.
 *
 * @param {string} targetPath
 * @returns {fs.Stats | null}
 */
function safeLstat(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch {
    return null;
  }
}

/**
 * Safely resolves the canonical real path of `targetPath`, or `null` on failure.
 *
 * @param {string} targetPath
 * @returns {string | null}
 */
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
 * itself is a regular file with an allowlisted cookie filename, and that its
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

  // Verify every ancestor directory down to the allowed root is not a symlink.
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
 * `ck_<12-hex>` target IDs and a boolean `dryRun` flag are accepted.
 *
 * @param {unknown} rawRequest
 * @returns {{ targetIds: string[], dryRun: boolean, rejectedCount: number }}
 */
function sanitizeCookieCleanupRequest(rawRequest) {
  const req = rawRequest && typeof rawRequest === 'object' ? rawRequest : {};
  const rawIds = Array.isArray(req.targetIds) ? req.targetIds : [];
  const seen = new Set();
  const targetIds = [];
  let rejectedCount = 0;

  for (const rawId of rawIds) {
    if (typeof rawId !== 'string') {
      rejectedCount++;
      continue;
    }
    const trimmed = rawId.trim().toLowerCase();
    if (!RE_SAFE_TARGET_ID.test(trimmed)) {
      rejectedCount++;
      continue;
    }
    if (seen.has(trimmed)) continue;
    if (targetIds.length >= MAX_TARGET_IDS_PER_REQUEST) break;
    seen.add(trimmed);
    targetIds.push(trimmed);
  }

  return {
    targetIds,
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

  const lines = stdout.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Standard CSV row: "chrome.exe","12345","Console","1","123,456 K"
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
 * Gracefully degrades on non-Windows platforms or if `tasklist.exe` fails.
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
 * directory names (e.g., `Profile 1`) to human-friendly profile labels.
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
    // Malformed or locked Local State is non-fatal; fall back to folder names.
  }

  return names;
}

/**
 * Parses Firefox `profiles.ini` text to map profile folder basenames to friendly
 * profile names.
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

/**
 * Reads Firefox's `profiles.ini` next to the `Profiles` folder when present.
 *
 * @param {string} profilesDirRealPath
 * @returns {Record<string, string>}
 */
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
// Profile & Cookie File Discovery
// ---------------------------------------------------------------------------

/**
 * Resolves the allowlisted root directory for a browser definition given `env`.
 *
 * @param {typeof BROWSER_DEFINITIONS[number]} browserDef
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {string | null}
 */
function resolveBrowserRootPath(browserDef, env = process.env) {
  const baseEnv = env && typeof env[browserDef.envRootKey] === 'string' ? env[browserDef.envRootKey].trim() : '';
  if (!baseEnv) return null;
  return path.join(baseEnv, ...browserDef.relativePath);
}

/**
 * Collects verified allowlisted cookie files inside a single profile directory.
 *
 * @param {string} profileDir
 * @param {string} allowedRootRealPath
 * @param {'chromium' | 'chromium_flat' | 'firefox'} engine
 * @returns {{ files: Array<{ filePath: string, sizeBytes: number, mtimeMs: number }>, skippedEntries: number }}
 */
function collectProfileCookieFiles(profileDir, allowedRootRealPath, engine) {
  const files = [];
  let skippedEntries = 0;

  if (engine === 'firefox') {
    for (const fileName of FIREFOX_COOKIE_FILENAMES) {
      const candidate = path.join(profileDir, fileName);
      if (!safeLstat(candidate)) continue;
      const check = verifySafeCookieFile(candidate, allowedRootRealPath, FIREFOX_COOKIE_FILENAME_SET);
      if (check.safe) {
        files.push({
          filePath: candidate,
          sizeBytes: check.sizeBytes,
          mtimeMs: check.mtimeMs,
        });
      } else {
        skippedEntries++;
      }
    }
    return { files, skippedEntries };
  }

  // Chromium & Chromium flat: check modern `Network\Cookies*` and legacy `Cookies*`.
  const networkDir = path.join(profileDir, 'Network');
  const candidateDirs = [networkDir, profileDir];

  for (const dir of candidateDirs) {
    const dirStat = safeLstat(dir);
    if (!dirStat) continue;
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      skippedEntries++;
      continue;
    }

    for (const fileName of CHROMIUM_COOKIE_FILENAMES) {
      const candidate = path.join(dir, fileName);
      if (!safeLstat(candidate)) continue;
      const check = verifySafeCookieFile(candidate, allowedRootRealPath, CHROMIUM_COOKIE_FILENAME_SET);
      if (check.safe) {
        files.push({
          filePath: candidate,
          sizeBytes: check.sizeBytes,
          mtimeMs: check.mtimeMs,
        });
      } else {
        skippedEntries++;
      }
    }
  }

  return { files, skippedEntries };
}

/**
 * Discovers cookie targets for a single allowlisted browser definition.
 *
 * @param {typeof BROWSER_DEFINITIONS[number]} browserDef
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   runningProcesses?: Set<string>,
 * }} [opts]
 * @returns {{
 *   detected: boolean,
 *   entries: Array<{
 *     target: object,
 *     browserDef: object,
 *     allowedRootRealPath: string,
 *     allowedFileNames: Set<string>,
 *     filePaths: string[],
 *   }>,
 *   skippedEntries: number,
 * }}
 */
function discoverBrowserCookieTargets(browserDef, opts = {}) {
  const env = opts.env || process.env;
  const runningSet = opts.runningProcesses instanceof Set ? opts.runningProcesses : new Set();

  const rawRoot = resolveBrowserRootPath(browserDef, env);
  const rootRealPath = resolveSafeBrowserRoot(rawRoot);
  if (!rootRealPath) {
    return { detected: false, entries: [], skippedEntries: 0 };
  }

  const runningProcesses = browserDef.processNames.filter((proc) => runningSet.has(proc.toLowerCase()));
  const isBrowserRunning = runningProcesses.length > 0;
  const allowedFileNames =
    browserDef.engine === 'firefox' ? FIREFOX_COOKIE_FILENAME_SET : CHROMIUM_COOKIE_FILENAME_SET;

  const entries = [];
  let skippedEntries = 0;

  const pushTarget = (profileFolder, profileName, profileDir) => {
    const { files, skippedEntries: skipped } = collectProfileCookieFiles(
      profileDir,
      rootRealPath,
      browserDef.engine
    );
    skippedEntries += skipped;
    if (files.length === 0) return;

    const sizeBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0);
    const maxMtimeMs = files.reduce((max, f) => (f.mtimeMs > max ? f.mtimeMs : max), 0);
    const id = makeCookieTargetId(browserDef.browserId, profileFolder);

    const target = {
      id,
      browserId: browserDef.browserId,
      browserName: browserDef.browserName,
      engine: browserDef.engine,
      profileFolder,
      profileName: profileName || profileFolder,
      sizeBytes,
      fileCount: files.length,
      ...(maxMtimeMs > 0 ? { lastModified: new Date(maxMtimeMs).toISOString() } : {}),
      isBrowserRunning,
      runningProcesses,
      displayPaths: files.map((f) => f.filePath),
      safetyNote: isBrowserRunning
        ? `Close ${browserDef.browserName} before clearing cookies. Clearing cookies will sign you out of websites in this profile.`
        : `Clearing cookies will sign you out of websites in ${browserDef.browserName} (${profileName || profileFolder}). Saved passwords and bookmarks are not touched.`,
    };

    entries.push({
      target,
      browserDef,
      allowedRootRealPath: rootRealPath,
      allowedFileNames,
      filePaths: files.map((f) => f.filePath),
    });
  };

  if (browserDef.engine === 'chromium_flat') {
    pushTarget('Default', 'Default Profile', rootRealPath);
    return { detected: true, entries, skippedEntries };
  }

  let dirEntries;
  try {
    dirEntries = fs.readdirSync(rootRealPath, { withFileTypes: true });
  } catch {
    return { detected: true, entries: [], skippedEntries: 1 };
  }

  const friendlyNames =
    browserDef.engine === 'firefox'
      ? readFirefoxProfileNames(rootRealPath)
      : readChromiumProfileNames(rootRealPath);

  for (const dirent of dirEntries) {
    if (dirent.isSymbolicLink()) {
      skippedEntries++;
      continue;
    }
    if (!dirent.isDirectory()) continue;

    const folderName = dirent.name;
    const lowerName = folderName.toLowerCase();

    if (browserDef.engine === 'chromium' && CHROMIUM_NON_PROFILE_DIRS.has(lowerName)) {
      continue;
    }

    const profileDir = path.join(rootRealPath, folderName);
    const friendly = friendlyNames[lowerName] || folderName;
    pushTarget(folderName, friendly, profileDir);
  }

  return { detected: true, entries, skippedEntries };
}

// ---------------------------------------------------------------------------
// Public IPC Operations: Scan & Safe Cleanup
// ---------------------------------------------------------------------------

/**
 * Scans all allowlisted Windows browser locations for cookie databases,
 * checks which browsers are currently running, and caches the opaque target
 * ID snapshot in memory for subsequent ID-only cleanup requests.
 *
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   platform?: string,
 *   browsers?: typeof BROWSER_DEFINITIONS,
 *   detectProcesses?: () => Promise<{ ok: boolean, processes: Set<string>, warning?: string }>,
 * }} [opts]
 * @returns {Promise<object>}
 */
async function scanBrowserCookies(opts = {}) {
  const startedAt = Date.now();
  const env = opts.env || process.env;
  const browserDefs = Array.isArray(opts.browsers) ? opts.browsers : BROWSER_DEFINITIONS;
  const warnings = [];

  const procResult = opts.detectProcesses
    ? await opts.detectProcesses()
    : await detectRunningProcesses({ platform: opts.platform });

  if (procResult?.warning) {
    warnings.push(procResult.warning);
  }
  const runningProcesses =
    procResult?.processes instanceof Set ? procResult.processes : new Set();

  cachedTargetsById.clear();

  const browsers = [];
  const targets = [];
  const runningBrowserSet = new Set();
  let browsersDetected = 0;
  let skippedEntries = 0;

  for (const browserDef of browserDefs) {
    const result = discoverBrowserCookieTargets(browserDef, { env, runningProcesses });
    skippedEntries += result.skippedEntries;
    if (!result.detected) continue;
    browsersDetected++;

    if (result.entries.length === 0) continue;

    let browserBytes = 0;
    let browserFiles = 0;
    let browserRunning = false;
    let browserRunningProcs = [];

    for (const entry of result.entries) {
      cachedTargetsById.set(entry.target.id, entry);
      targets.push(entry.target);
      browserBytes += entry.target.sizeBytes;
      browserFiles += entry.target.fileCount;
      if (entry.target.isBrowserRunning) {
        browserRunning = true;
        browserRunningProcs = entry.target.runningProcesses;
        runningBrowserSet.add(browserDef.browserId);
      }
    }

    browsers.push({
      browserId: browserDef.browserId,
      browserName: browserDef.browserName,
      engine: browserDef.engine,
      profileCount: result.entries.length,
      totalBytes: browserBytes,
      totalFiles: browserFiles,
      isRunning: browserRunning,
      runningProcesses: browserRunningProcs,
    });
  }

  // Stable deterministic ordering: browser display name, then profile name.
  targets.sort((a, b) => {
    const byBrowser = a.browserName.localeCompare(b.browserName);
    if (byBrowser !== 0) return byBrowser;
    return a.profileName.localeCompare(b.profileName);
  });

  const runningBrowsers = Array.from(runningBrowserSet);
  if (runningBrowsers.length > 0) {
    const runningNames = browsers
      .filter((b) => b.isRunning)
      .map((b) => b.browserName);
    warnings.push(
      `${runningNames.join(', ')} ${runningNames.length === 1 ? 'is' : 'are'} currently running. Close ${runningNames.length === 1 ? 'it' : 'them'} before clearing cookies.`
    );
  }

  const totalReclaimableBytes = targets.reduce((sum, t) => sum + t.sizeBytes, 0);
  const totalFiles = targets.reduce((sum, t) => sum + t.fileCount, 0);

  return {
    scannedAt: new Date().toISOString(),
    status: procResult && procResult.ok === false ? 'partial' : 'ok',
    browsers,
    targets,
    totalReclaimableBytes,
    totalFiles,
    runningBrowsers,
    warnings,
    scanStats: {
      durationMs: Math.max(0, Date.now() - startedAt),
      browsersChecked: browserDefs.length,
      browsersDetected,
      profilesDetected: targets.length,
      filesFound: totalFiles,
      skippedEntries,
    },
  };
}

/**
 * Executes a dry-run preview or live deletion of cookie databases for the
 * requested opaque `targetIds`. Re-verifies path safety, symlinks, and running
 * browser processes right before modifying any file.
 *
 * @param {unknown} rawRequest
 * @param {{
 *   platform?: string,
 *   detectProcesses?: () => Promise<{ ok: boolean, processes: Set<string>, warning?: string }>,
 *   onProgress?: (event: object) => void,
 *   unlinkFile?: (filePath: string) => void,
 * }} [opts]
 * @returns {Promise<object>}
 */
async function cleanBrowserCookies(rawRequest, opts = {}) {
  const sanitized = sanitizeCookieCleanupRequest(rawRequest);
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const unlinkFile = typeof opts.unlinkFile === 'function' ? opts.unlinkFile : (p) => fs.unlinkSync(p);

  if (sanitized.targetIds.length === 0) {
    return {
      success: false,
      dryRun: sanitized.dryRun,
      totalBytesFreed: 0,
      totalFilesRemoved: 0,
      totalSkippedLocked: 0,
      totalSkippedRunning: 0,
      outcomes: [],
      logs: ['No valid browser cookie targets were selected.'],
      error: 'NO_VALID_TARGETS',
    };
  }

  if (cleanupInProgress) {
    return {
      success: false,
      dryRun: sanitized.dryRun,
      totalBytesFreed: 0,
      totalFilesRemoved: 0,
      totalSkippedLocked: 0,
      totalSkippedRunning: 0,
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

    for (const targetId of sanitized.targetIds) {
      const cached = cachedTargetsById.get(targetId);
      if (!cached) {
        const msg = 'Target is no longer in the latest scan snapshot. Rescan and try again.';
        outcomes.push({
          targetId,
          browserId: 'chrome',
          browserName: 'Unknown Browser',
          profileName: targetId,
          status: 'skipped',
          bytesFreed: 0,
          filesRemoved: 0,
          skippedLocked: 0,
          skippedRunning: false,
          message: msg,
        });
        logs.push(`${targetId}: ${msg}`);
        continue;
      }

      const { target, browserDef, allowedRootRealPath, allowedFileNames, filePaths } = cached;
      const label = `${target.browserName} (${target.profileName})`;

      onProgress({
        type: 'target',
        targetId,
        browserId: target.browserId,
        status: 'running',
        message: sanitized.dryRun
          ? `Previewing cookies for ${label}...`
          : `Clearing cookies for ${label}...`,
      });

      // Re-verify every file immediately before preview/deletion (TOCTOU defense).
      const verifiedFiles = [];
      let blockedUnsafe = 0;
      for (const filePath of filePaths) {
        const check = verifySafeCookieFile(filePath, allowedRootRealPath, allowedFileNames);
        if (check.safe) {
          verifiedFiles.push({ filePath, sizeBytes: check.sizeBytes });
        } else if (check.reason !== 'not_found') {
          blockedUnsafe++;
        }
      }

      const isRunningNow = browserDef.processNames.some((proc) =>
        runningProcesses.has(proc.toLowerCase())
      );

      if (sanitized.dryRun) {
        const totalBytes = verifiedFiles.reduce((sum, f) => sum + f.sizeBytes, 0);
        const msg = isRunningNow
          ? `Preview: ${verifiedFiles.length} cookie file(s) found, but ${target.browserName} is currently running. Close it before clearing.`
          : `Preview: ${verifiedFiles.length} cookie file(s) ready to remove.`;
        const outcome = {
          targetId,
          browserId: target.browserId,
          browserName: target.browserName,
          profileName: target.profileName,
          status: isRunningNow ? 'skipped' : 'done',
          bytesFreed: isRunningNow ? 0 : totalBytes,
          filesRemoved: isRunningNow ? 0 : verifiedFiles.length,
          skippedLocked: isRunningNow ? verifiedFiles.length : 0,
          skippedRunning: isRunningNow,
          message: msg,
        };
        outcomes.push(outcome);
        logs.push(`${label}: ${msg}`);
        onProgress({
          type: 'target',
          targetId,
          browserId: target.browserId,
          status: outcome.status,
          message: msg,
        });
        continue;
      }

      if (isRunningNow) {
        const msg = `Skipped: close ${target.browserName} before clearing its cookies.`;
        const outcome = {
          targetId,
          browserId: target.browserId,
          browserName: target.browserName,
          profileName: target.profileName,
          status: 'skipped',
          bytesFreed: 0,
          filesRemoved: 0,
          skippedLocked: verifiedFiles.length,
          skippedRunning: true,
          message: msg,
        };
        outcomes.push(outcome);
        logs.push(`${label}: ${msg}`);
        onProgress({
          type: 'target',
          targetId,
          browserId: target.browserId,
          status: 'skipped',
          message: msg,
        });
        continue;
      }

      if (verifiedFiles.length === 0) {
        const msg =
          blockedUnsafe > 0
            ? 'Skipped unsafe cookie path that failed symlink/root verification.'
            : 'Cookies were already cleared.';
        const status = blockedUnsafe > 0 ? 'skipped' : 'done';
        outcomes.push({
          targetId,
          browserId: target.browserId,
          browserName: target.browserName,
          profileName: target.profileName,
          status,
          bytesFreed: 0,
          filesRemoved: 0,
          skippedLocked: 0,
          skippedRunning: false,
          message: msg,
        });
        logs.push(`${label}: ${msg}`);
        onProgress({
          type: 'target',
          targetId,
          browserId: target.browserId,
          status,
          message: msg,
        });
        continue;
      }

      let bytesFreed = 0;
      let filesRemoved = 0;
      let skippedLocked = 0;
      let failedOther = 0;

      for (const file of verifiedFiles) {
        try {
          unlinkFile(file.filePath);
          bytesFreed += file.sizeBytes;
          filesRemoved++;
        } catch (err) {
          const code = err && typeof err === 'object' ? err.code : '';
          if (code === 'ENOENT') {
            continue;
          }
          if (LOCKED_ERRNO_CODES.has(code)) {
            skippedLocked++;
          } else {
            failedOther++;
          }
        }
      }

      let status = 'done';
      let msg = `Cleared ${filesRemoved} cookie file(s).`;
      if (filesRemoved > 0 && (skippedLocked > 0 || failedOther > 0)) {
        status = 'partial';
        msg = `Cleared ${filesRemoved} cookie file(s); ${skippedLocked} locked by another process.`;
      } else if (filesRemoved === 0 && skippedLocked > 0) {
        status = 'skipped';
        msg = `Skipped ${skippedLocked} locked cookie file(s). Make sure ${target.browserName} and its background processes are closed.`;
      } else if (filesRemoved === 0 && failedOther > 0) {
        status = 'failed';
        msg = `Failed to remove cookie files for ${label}.`;
      }

      outcomes.push({
        targetId,
        browserId: target.browserId,
        browserName: target.browserName,
        profileName: target.profileName,
        status,
        bytesFreed,
        filesRemoved,
        skippedLocked,
        skippedRunning: false,
        message: msg,
      });
      logs.push(`${label}: ${msg}`);
      onProgress({
        type: 'target',
        targetId,
        browserId: target.browserId,
        status,
        message: msg,
      });
    }

    const totalBytesFreed = outcomes.reduce((s, o) => s + o.bytesFreed, 0);
    const totalFilesRemoved = outcomes.reduce((s, o) => s + o.filesRemoved, 0);
    const totalSkippedLocked = outcomes.reduce((s, o) => s + o.skippedLocked, 0);
    const totalSkippedRunning = outcomes.filter((o) => o.skippedRunning).length;

    const anySucceeded = outcomes.some((o) => o.status === 'done' || o.status === 'partial');
    const summaryMsg = sanitized.dryRun
      ? `Preview complete: ${totalFilesRemoved} cookie file(s) inspected.`
      : anySucceeded
      ? `Cleared ${totalFilesRemoved} cookie file(s).`
      : totalSkippedRunning > 0
      ? 'Close running browsers before clearing their cookies.'
      : 'No cookie files were removed.';

    onProgress({ type: 'complete', message: summaryMsg });

    return {
      success: anySucceeded,
      dryRun: sanitized.dryRun,
      totalBytesFreed,
      totalFilesRemoved,
      totalSkippedLocked,
      totalSkippedRunning,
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
  CHROMIUM_COOKIE_FILENAMES,
  FIREFOX_COOKIE_FILENAMES,
  makeCookieTargetId,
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
  discoverBrowserCookieTargets,
  scanBrowserCookies,
  cleanBrowserCookies,
  getCachedTargetCount,
  clearCachedTargets,
};
