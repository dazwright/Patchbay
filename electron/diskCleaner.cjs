/**
 * @fileoverview Section 3 Core Engine: Disk Usage & Safe Cleaner.
 *
 * Implements strictly allowlisted, preview-first Windows storage scanning,
 * read-only folder usage analysis, and safe cleanup execution:
 *   1. Drive volume inventory (`Get-Volume` + `Get-Partition` + `Get-PhysicalDisk`,
 *      with `Win32_LogicalDisk` fallback) for NVMe/SSD/HDD capacity metrics.
 *   2. Eight strictly allowlisted cleanup categories resolved exclusively inside
 *      the main process (the renderer NEVER sends raw filesystem deletion paths):
 *        - `user_temp`            (%TEMP% / %LOCALAPPDATA%\Temp)
 *        - `windows_temp`         (%SystemRoot%\Temp — elevated)
 *        - `stale_driver_store`   (Unused third-party `oemXX.inf` packages via
 *                                  `pnputil.exe /delete-driver` WITHOUT `/force`)
 *        - `sdio_cache`           (Cached `.7z` driver packs inside SDIO drivers dir)
 *        - `recycle_bin`          (Current user Recycle Bin via Shell/PowerShell)
 *        - `crash_dumps_wer`      (WER archives/queues, user CrashDumps, Minidump)
 *        - `windows_update_cache` (%SystemRoot%\SoftwareDistribution\Download —
 *                                  elevated, cleanly pauses/restarts wuauserv/bits)
 *        - `gpu_shader_cache`     (DirectX / NVIDIA / AMD / Intel shader caches)
 *   3. Multi-layered filesystem safety guardrails:
 *        - Canonical `realpathSync` resolution & root containment checks
 *        - Symlink and NTFS reparse point / junction rejection (never followed)
 *        - Traversal (`..`), UNC (`\\server\share`), and protected OS/user directory blocks
 *        - Exact `dryRun: true` previews with zero filesystem modification
 *        - Honest reporting of locked files (`EBUSY`/`EPERM`/`EACCES`) under `skippedLocked`
 *   4. Read-only `analyzeFolderUsage` tree scanner with depth, entry, and time caps.
 *
 * All pure parsing, validation, path-guard, and directory helpers are exported
 * so `tests/core/diskCleaner.test.ts` can verify them completely offline without
 * booting Electron or modifying Windows system state.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const {
  parseDriverDateMs,
  normalizeComparePath,
  hasUnsafePathSyntax,
  toArray,
  execPowerShellJson: execPowerShellJsonShared,
} = require('./utils.cjs');

// ---------------------------------------------------------------------------
// Allowlisted Categories & Metadata
// ---------------------------------------------------------------------------

/** Strictly allowlisted cleanup category IDs accepted from the renderer. */
const ALLOWLISTED_CATEGORY_IDS = [
  'user_temp',
  'windows_temp',
  'stale_driver_store',
  'sdio_cache',
  'recycle_bin',
  'crash_dumps_wer',
  'windows_update_cache',
  'gpu_shader_cache',
];

const ALLOWLISTED_CATEGORY_SET = new Set(ALLOWLISTED_CATEGORY_IDS);

/**
 * Plain-English metadata and safety defaults for each allowlisted cleanup category.
 */
const CATEGORY_DEFINITIONS = {
  user_temp: {
    id: 'user_temp',
    title: 'Your Temporary Files',
    description: 'Leftover temporary files created by apps you use every day.',
    riskTier: 'safe',
    requiresElevation: false,
    defaultSelected: true,
    safetyNote: 'Safe to remove. Files currently open by running apps are automatically skipped.',
  },
  windows_temp: {
    id: 'windows_temp',
    title: 'Windows Temporary Files',
    description: 'System temporary files stored in the Windows Temp folder.',
    riskTier: 'safe',
    requiresElevation: true,
    defaultSelected: true,
    safetyNote:
      'Safe to remove with administrator permission. Files currently used by Windows are safely skipped.',
  },
  stale_driver_store: {
    id: 'stale_driver_store',
    title: 'Old Unused Driver Backups',
    description: 'Older copies of third-party drivers kept in Windows after driver updates.',
    riskTier: 'moderate',
    requiresElevation: true,
    defaultSelected: false,
    safetyNote:
      'Only removes old driver packages not used by any device. Active drivers are protected and never force-removed.',
  },
  sdio_cache: {
    id: 'sdio_cache',
    title: 'Downloaded Driver Packs',
    description: 'Downloaded driver installer packs saved by the Extra Driver Library.',
    riskTier: 'safe',
    requiresElevation: false,
    defaultSelected: false,
    safetyNote: 'Safe to remove. You can always download these driver packs again later if needed.',
  },
  recycle_bin: {
    id: 'recycle_bin',
    title: 'Recycle Bin',
    description: 'Deleted files still sitting in your Windows Recycle Bin.',
    riskTier: 'moderate',
    requiresElevation: false,
    defaultSelected: false,
    safetyNote:
      'Permanently removes items currently in the Recycle Bin. Check your Recycle Bin first if you might still need anything.',
  },
  crash_dumps_wer: {
    id: 'crash_dumps_wer',
    title: 'Crash & Error Reports',
    description: 'Old Windows error logs and Blue Screen crash files.',
    riskTier: 'safe',
    requiresElevation: true,
    defaultSelected: false,
    safetyNote:
      'Safe to remove. Clearing these will also remove older crash reports shown in PC Health.',
  },
  windows_update_cache: {
    id: 'windows_update_cache',
    title: 'Windows Update Download Cache',
    description: 'Old Windows Update installer files that Windows downloaded earlier.',
    riskTier: 'elevated',
    requiresElevation: true,
    defaultSelected: false,
    safetyNote:
      'Briefly pauses Windows Update while clearing cached downloads, then starts it right back up.',
  },
  gpu_shader_cache: {
    id: 'gpu_shader_cache',
    title: 'Graphics & Game Cache',
    description: 'Temporary graphics files saved by your video card and games to speed up loading.',
    riskTier: 'safe',
    requiresElevation: false,
    defaultSelected: false,
    safetyNote:
      'Safe to remove. Games and apps rebuild these files automatically the next time you open them.',
  },
};

const RE_VALID_OEM_INF = /^oem\d+\.inf$/i;
const RE_VALID_SDIO_PACK_NAME = /^[A-Za-z0-9._\-\s()]+\.7z$/i;
const RE_DRIVE_ROOT = /^[a-zA-Z]:\\?$/;

const DEFAULT_MAX_SCAN_ENTRIES = 250000;
const DEFAULT_MAX_ANALYZE_ENTRIES = 1500000;
const DEFAULT_MAX_ANALYZE_DEPTH = 2;
const MIN_ANALYZE_DEPTH = 1;
const MAX_ANALYZE_DEPTH = 4;
const MAX_ANALYZE_CHILDREN = 40;
const DEFAULT_MAX_ANALYZE_MS = 45000;
const ANALYZE_STAT_BATCH_SIZE = 32;
const ANALYZE_PROGRESS_INTERVAL_MS = 300;

// ---------------------------------------------------------------------------
// Path Normalization & Multi-Layer Safety Guardrails
// ---------------------------------------------------------------------------
// `normalizeComparePath` and `hasUnsafePathSyntax` are shared from `./utils.cjs`
// and re-exported below for backwards compatibility with unit tests.

/**
 * Verifies that `candidatePath` is strictly nested inside `canonicalRoot`
 * (never equal to the root and never escaping via `..` or another drive).
 *
 * @param {string} canonicalRoot
 * @param {string} candidatePath
 * @returns {boolean}
 */
function isPathStrictlyInsideRoot(canonicalRoot, candidatePath) {
  if (!canonicalRoot || !candidatePath) return false;
  const rootNorm = normalizeComparePath(canonicalRoot);
  const candNorm = normalizeComparePath(candidatePath);
  if (!rootNorm || !candNorm || rootNorm === candNorm) return false;
  const prefix = rootNorm.endsWith('\\') ? rootNorm : `${rootNorm}\\`;
  return candNorm.startsWith(prefix);
}

/**
 * Returns `true` if `targetPath` is a protected operating system or personal
 * user directory that must NEVER be targeted as a cleanup deletion root.
 *
 * Uses two tiers:
 *   1. Exact-protected roots (cannot clean the root itself, though explicit
 *      allowlisted cache subdirectories such as `C:\Windows\Temp` are allowed).
 *   2. Subtree-protected directories (neither the directory nor any descendant
 *      may ever be targeted for direct file deletion).
 *
 * @param {string} targetPath
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
function isProtectedPath(targetPath, env = process.env) {
  if (hasUnsafePathSyntax(targetPath)) return true;

  const resolved = path.resolve(targetPath);
  if (RE_DRIVE_ROOT.test(resolved) || resolved === '/' || resolved === '\\') {
    return true;
  }

  const norm = normalizeComparePath(resolved);
  const sysDrive = (env.SystemDrive || 'C:').replace(/\\+$/, '');
  const sysRoot = env.SystemRoot || env.WINDIR || `${sysDrive}\\Windows`;
  const programData = env.ProgramData || `${sysDrive}\\ProgramData`;
  const programFiles = env.ProgramFiles || `${sysDrive}\\Program Files`;
  const programFilesX86 = env['ProgramFiles(x86)'] || `${sysDrive}\\Program Files (x86)`;
  const userProfile = env.USERPROFILE || os.homedir();
  const localAppData = env.LOCALAPPDATA || (userProfile ? path.join(userProfile, 'AppData', 'Local') : '');
  const roamingAppData = env.APPDATA || (userProfile ? path.join(userProfile, 'AppData', 'Roaming') : '');

  const exactProtected = [
    `${sysDrive}\\`,
    sysRoot,
    programData,
    `${sysDrive}\\Users`,
    `${sysDrive}\\Recovery`,
    `${sysDrive}\\Boot`,
    `${sysDrive}\\EFI`,
    path.join(sysRoot, 'SoftwareDistribution'),
    path.join(programData, 'Microsoft'),
    path.join(programData, 'Microsoft', 'Windows'),
    path.join(programData, 'Microsoft', 'Windows', 'WER'),
    userProfile,
    userProfile ? path.join(userProfile, 'AppData') : '',
    localAppData,
    roamingAppData,
    userProfile ? path.join(userProfile, 'AppData', 'LocalLow') : '',
  ]
    .filter(Boolean)
    .map(normalizeComparePath);

  if (exactProtected.includes(norm)) {
    return true;
  }

  const subtreeProtected = [
    path.join(sysRoot, 'System32'),
    path.join(sysRoot, 'SysWOW64'),
    path.join(sysRoot, 'WinSxS'),
    path.join(sysRoot, 'Boot'),
    path.join(sysRoot, 'SystemApps'),
    path.join(sysRoot, 'servicing'),
    programFiles,
    programFilesX86,
    userProfile ? path.join(userProfile, 'Desktop') : '',
    userProfile ? path.join(userProfile, 'Documents') : '',
    userProfile ? path.join(userProfile, 'Downloads') : '',
    userProfile ? path.join(userProfile, 'Pictures') : '',
    userProfile ? path.join(userProfile, 'Music') : '',
    userProfile ? path.join(userProfile, 'Videos') : '',
    userProfile ? path.join(userProfile, 'OneDrive') : '',
    userProfile ? path.join(userProfile, 'Favorites') : '',
    userProfile ? path.join(userProfile, 'Contacts') : '',
    userProfile ? path.join(userProfile, 'Saved Games') : '',
  ]
    .filter(Boolean)
    .map(normalizeComparePath);

  for (const protectedRoot of subtreeProtected) {
    if (norm === protectedRoot) return true;
    const prefix = protectedRoot.endsWith('\\') ? protectedRoot : `${protectedRoot}\\`;
    if (norm.startsWith(prefix)) return true;
  }

  return false;
}

/**
 * Resolves and validates a candidate cleanup root directory:
 *   - Rejects unsafe syntax (`..`, UNC, null bytes, relative paths)
 *   - Rejects symlinks and NTFS reparse points/junctions
 *   - Canonicalizes via `fs.realpathSync`
 *   - Rejects protected OS/user roots
 *
 * @param {string} rawDir
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ ok: boolean, canonicalPath?: string, reason?: string }}
 */
function resolveSafeCleanupRoot(rawDir, env = process.env) {
  if (hasUnsafePathSyntax(rawDir)) {
    return { ok: false, reason: 'unsafe_syntax' };
  }
  const trimmed = rawDir.trim();
  if (!path.isAbsolute(trimmed)) {
    return { ok: false, reason: 'not_absolute' };
  }

  let lst;
  try {
    lst = fs.lstatSync(trimmed);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { ok: false, reason: 'missing' };
    }
    if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
      return { ok: false, reason: 'access_denied' };
    }
    return { ok: false, reason: 'unreadable' };
  }

  if (lst.isSymbolicLink()) {
    return { ok: false, reason: 'symlink_rejected' };
  }
  if (!lst.isDirectory()) {
    return { ok: false, reason: 'not_directory' };
  }

  let canonicalPath;
  try {
    canonicalPath = fs.realpathSync(trimmed);
  } catch (err) {
    if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
      return { ok: false, reason: 'access_denied' };
    }
    return { ok: false, reason: 'realpath_failed' };
  }

  // Detect Windows junctions / substituted paths whose realpath escapes the expected location.
  if (normalizeComparePath(canonicalPath) !== normalizeComparePath(trimmed)) {
    // Allow 8.3 short-path expansion (e.g., RUNNER~1 -> runneradmin) inside TEMP,
    // while still checking that the canonical target itself is not protected.
    const looksLikeShortName = /~\d+/.test(trimmed);
    if (!looksLikeShortName) {
      return { ok: false, reason: 'reparse_mismatch' };
    }
  }

  if (isProtectedPath(canonicalPath, env)) {
    return { ok: false, reason: 'protected_path' };
  }

  return { ok: true, canonicalPath };
}

/**
 * Converts internal {@link resolveSafeCleanupRoot} rejection codes into
 * plain-English explanations for user-facing warnings.
 *
 * @param {string | undefined} reason
 * @returns {string}
 */
function describeSafetySkipReason(reason) {
  switch (reason) {
    case 'unsafe_syntax':
    case 'not_absolute':
      return 'invalid folder path';
    case 'symlink_rejected':
    case 'reparse_mismatch':
      return 'shortcut folder';
    case 'not_directory':
      return 'not a folder';
    case 'protected_path':
      return 'protected system folder';
    case 'access_denied':
      return 'administrator permission required';
    case 'realpath_failed':
    case 'unreadable':
    default:
      return 'unreadable folder';
  }
}

// ---------------------------------------------------------------------------
// Strict Allowlist & Item Identifier Validation
// ---------------------------------------------------------------------------

/**
 * Validates a published Windows Driver Store INF filename (strictly `oem<digits>.inf`).
 *
 * @param {unknown} rawName
 * @returns {string | null}
 */
function validatePublishedInfName(rawName) {
  if (typeof rawName !== 'string') return null;
  const trimmed = rawName.trim();
  if (!RE_VALID_OEM_INF.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

/**
 * Validates a cached SDIO DriverPack archive filename (no path separators or traversal).
 *
 * @param {unknown} rawName
 * @returns {string | null}
 */
function validateSdioPackFilename(rawName) {
  if (typeof rawName !== 'string') return null;
  const trimmed = rawName.trim();
  if (!trimmed || trimmed.length > 200) return null;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) return null;
  if (!RE_VALID_SDIO_PACK_NAME.test(trimmed)) return null;
  return trimmed;
}

/**
 * Sanitizes a renderer {@link DiskCleanupRequest} strictly against the main-process
 * allowlist. Rejects unknown category IDs and malformed item identifiers.
 *
 * @param {unknown} rawRequest
 * @returns {{
 *   categoryIds: string[],
 *   specificItemIds: Record<string, string[]>,
 *   dryRun: boolean,
 *   rejectedCategoryIds: string[]
 * }}
 */
function sanitizeCleanupRequest(rawRequest) {
  const req = rawRequest && typeof rawRequest === 'object' ? rawRequest : {};
  const rawIds = Array.isArray(req.categoryIds) ? req.categoryIds : [];

  const categoryIds = [];
  const rejectedCategoryIds = [];
  const seen = new Set();

  for (const id of rawIds) {
    if (typeof id !== 'string') {
      rejectedCategoryIds.push(String(id));
      continue;
    }
    const clean = id.trim();
    if (!ALLOWLISTED_CATEGORY_SET.has(clean)) {
      rejectedCategoryIds.push(clean);
      continue;
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      categoryIds.push(clean);
    }
  }

  const specificItemIds = {};
  const rawSpecific =
    req.specificItemIds && typeof req.specificItemIds === 'object' ? req.specificItemIds : {};

  if (Array.isArray(rawSpecific.stale_driver_store)) {
    const validInfs = [];
    const seenInfs = new Set();
    for (const item of rawSpecific.stale_driver_store) {
      const valid = validatePublishedInfName(item);
      if (valid && !seenInfs.has(valid)) {
        seenInfs.add(valid);
        validInfs.push(valid);
      }
    }
    specificItemIds.stale_driver_store = validInfs;
  }

  if (Array.isArray(rawSpecific.sdio_cache)) {
    const validPacks = [];
    const seenPacks = new Set();
    for (const item of rawSpecific.sdio_cache) {
      const valid = validateSdioPackFilename(item);
      if (valid && !seenPacks.has(valid.toLowerCase())) {
        seenPacks.add(valid.toLowerCase());
        validPacks.push(valid);
      }
    }
    specificItemIds.sdio_cache = validPacks;
  }

  return {
    categoryIds,
    specificItemIds,
    dryRun: Boolean(req.dryRun),
    rejectedCategoryIds,
  };
}

// ---------------------------------------------------------------------------
// Server-Side Allowlisted Path Resolution
// ---------------------------------------------------------------------------

/**
 * Deduplicates an array of Windows directory paths case-insensitively while
 * preserving insertion order.
 *
 * @param {string[]} paths
 * @returns {string[]}
 */
function dedupePaths(paths) {
  const out = [];
  const seen = new Set();
  for (const p of paths) {
    if (!p || typeof p !== 'string' || !p.trim()) continue;
    const norm = normalizeComparePath(p);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(path.resolve(p));
  }
  return out;
}

/**
 * Resolves the strictly allowlisted target directories for each category on
 * the local Windows host. Called exclusively inside the main process (or with
 * injected `env`/`sdioDriversDir` during offline unit tests).
 *
 * @param {{ env?: NodeJS.ProcessEnv, sdioDriversDir?: string | null, overridePaths?: Partial<Record<string, string[]>> }} [opts]
 * @returns {{
 *   user_temp: string[],
 *   windows_temp: string[],
 *   sdio_cache: string[],
 *   crash_dumps_wer_user: string[],
 *   crash_dumps_wer_system: string[],
 *   windows_update_cache: string[],
 *   gpu_shader_cache: string[]
 * }}
 */
function resolveCategoryPaths(opts = {}) {
  const env = opts.env || process.env;
  const overrides = opts.overridePaths || {};
  const sysDrive = (env.SystemDrive || 'C:').replace(/\\+$/, '');
  const sysRoot = env.SystemRoot || env.WINDIR || `${sysDrive}\\Windows`;
  const programData = env.ProgramData || `${sysDrive}\\ProgramData`;
  const userProfile = env.USERPROFILE || os.homedir();
  const localAppData =
    env.LOCALAPPDATA || (userProfile ? path.join(userProfile, 'AppData', 'Local') : '');
  const roamingAppData =
    env.APPDATA || (userProfile ? path.join(userProfile, 'AppData', 'Roaming') : '');
  const localLowAppData = userProfile ? path.join(userProfile, 'AppData', 'LocalLow') : '';

  const userTempCandidates = overrides.user_temp || [
    env.TEMP,
    env.TMP,
    localAppData ? path.join(localAppData, 'Temp') : '',
  ];

  const windowsTempCandidates = overrides.windows_temp || [path.join(sysRoot, 'Temp')];

  const sdioCacheCandidates =
    overrides.sdio_cache || (opts.sdioDriversDir ? [opts.sdioDriversDir] : []);

  const crashUserCandidates = overrides.crash_dumps_wer_user || [
    localAppData ? path.join(localAppData, 'CrashDumps') : '',
    localAppData ? path.join(localAppData, 'Microsoft', 'Windows', 'WER', 'ReportArchive') : '',
    localAppData ? path.join(localAppData, 'Microsoft', 'Windows', 'WER', 'ReportQueue') : '',
  ];

  const crashSystemCandidates = overrides.crash_dumps_wer_system || [
    path.join(programData, 'Microsoft', 'Windows', 'WER', 'ReportArchive'),
    path.join(programData, 'Microsoft', 'Windows', 'WER', 'ReportQueue'),
    path.join(sysRoot, 'Minidump'),
  ];

  const windowsUpdateCandidates = overrides.windows_update_cache || [
    path.join(sysRoot, 'SoftwareDistribution', 'Download'),
  ];

  const gpuShaderCandidates = overrides.gpu_shader_cache || [
    localAppData ? path.join(localAppData, 'D3DSCache') : '',
    localAppData ? path.join(localAppData, 'NVIDIA', 'DXCache') : '',
    localAppData ? path.join(localAppData, 'NVIDIA', 'GLCache') : '',
    localLowAppData ? path.join(localLowAppData, 'NVIDIA', 'PerDriverVersion', 'DXCache') : '',
    roamingAppData ? path.join(roamingAppData, 'NVIDIA', 'ComputeCache') : '',
    localAppData ? path.join(localAppData, 'AMD', 'DxCache') : '',
    localAppData ? path.join(localAppData, 'AMD', 'GLCache') : '',
    localAppData ? path.join(localAppData, 'AMD', 'DxcCache') : '',
    localAppData ? path.join(localAppData, 'Intel', 'ShaderCache') : '',
    localLowAppData ? path.join(localLowAppData, 'Intel', 'ShaderCache') : '',
  ];

  return {
    user_temp: dedupePaths(userTempCandidates),
    windows_temp: dedupePaths(windowsTempCandidates),
    sdio_cache: dedupePaths(sdioCacheCandidates),
    crash_dumps_wer_user: dedupePaths(crashUserCandidates),
    crash_dumps_wer_system: dedupePaths(crashSystemCandidates),
    windows_update_cache: dedupePaths(windowsUpdateCandidates),
    gpu_shader_cache: dedupePaths(gpuShaderCandidates),
  };
}

// ---------------------------------------------------------------------------
// Safe Directory Measurement & Cleanup Engine (Pure Node.js)
// ---------------------------------------------------------------------------

/**
 * Safely measures total bytes and file count inside an allowlisted directory
 * without following symlinks or NTFS reparse points.
 *
 * @param {string} rawDir
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   maxEntries?: number,
 *   fileFilter?: (name: string, fullPath: string, stat: fs.Stats) => boolean,
 *   collectItems?: boolean
 * }} [opts]
 * @returns {{
 *   exists: boolean,
 *   canonicalPath?: string,
 *   bytes: number,
 *   itemCount: number,
 *   skippedCount: number,
 *   accessDenied: boolean,
 *   items: Array<{ name: string, fullPath: string, sizeBytes: number, mtimeMs: number }>,
 *   warning: string | null
 * }}
 */
function measureDirectorySafe(rawDir, opts = {}) {
  const maxEntries =
    typeof opts.maxEntries === 'number' && opts.maxEntries > 0
      ? opts.maxEntries
      : DEFAULT_MAX_SCAN_ENTRIES;
  const check = resolveSafeCleanupRoot(rawDir, opts.env);

  if (!check.ok) {
    if (check.reason === 'missing') {
      return {
        exists: false,
        bytes: 0,
        itemCount: 0,
        skippedCount: 0,
        accessDenied: false,
        items: [],
        warning: null,
      };
    }
    if (check.reason === 'access_denied') {
      return {
        exists: true,
        bytes: 0,
        itemCount: 0,
        skippedCount: 1,
        accessDenied: true,
        items: [],
        warning: `Administrator permission is needed to inspect ${rawDir}.`,
      };
    }
    return {
      exists: false,
      bytes: 0,
      itemCount: 0,
      skippedCount: 1,
      accessDenied: false,
      items: [],
      warning: `Skipped ${rawDir} for safety (${describeSafetySkipReason(check.reason)}).`,
    };
  }

  const root = check.canonicalPath;
  const stack = [root];
  let bytes = 0;
  let itemCount = 0;
  let skippedCount = 0;
  let visited = 0;
  let accessDenied = false;
  const items = [];

  while (stack.length > 0 && visited < maxEntries) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (err) {
      skippedCount++;
      if (current === root && err && (err.code === 'EACCES' || err.code === 'EPERM')) {
        accessDenied = true;
      }
      continue;
    }

    for (const entry of entries) {
      if (visited >= maxEntries) break;
      visited++;

      const fullPath = path.join(current, entry.name);
      if (!isPathStrictlyInsideRoot(root, fullPath)) {
        skippedCount++;
        continue;
      }

      let st;
      try {
        st = fs.lstatSync(fullPath);
      } catch {
        skippedCount++;
        continue;
      }

      // Never follow symlinks or NTFS junctions.
      if (st.isSymbolicLink()) {
        skippedCount++;
        continue;
      }

      if (st.isDirectory()) {
        stack.push(fullPath);
      } else if (st.isFile()) {
        if (typeof opts.fileFilter === 'function' && !opts.fileFilter(entry.name, fullPath, st)) {
          continue;
        }
        bytes += st.size;
        itemCount++;
        if (opts.collectItems) {
          items.push({
            name: entry.name,
            fullPath,
            sizeBytes: st.size,
            mtimeMs: st.mtimeMs,
          });
        }
      }
    }
  }

  const truncated = visited >= maxEntries && stack.length > 0;
  const warning = accessDenied
    ? `Administrator permission is needed to inspect ${rawDir}.`
    : truncated
      ? `Stopped counting ${rawDir} after ${maxEntries.toLocaleString()} entries; actual size may be larger.`
      : null;

  return {
    exists: true,
    canonicalPath: root,
    bytes,
    itemCount,
    skippedCount,
    accessDenied,
    truncated,
    items,
    warning,
  };
}

/**
 * Non-blocking asynchronous directory measurer used by `scanDiskUsage` so large
 * temp/shader caches never freeze the Electron main-process event loop.
 * Enforces the exact same symlink/reparse, root-containment, and entry-cap
 * guardrails as {@link measureDirectorySafe}.
 *
 * @param {string} rawDir
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   maxEntries?: number,
 *   fileFilter?: (name: string, fullPath: string, stat: fs.Stats) => boolean,
 *   collectItems?: boolean
 * }} [opts]
 */
async function measureDirectorySafeAsync(rawDir, opts = {}) {
  const maxEntries =
    typeof opts.maxEntries === 'number' && opts.maxEntries > 0
      ? opts.maxEntries
      : DEFAULT_MAX_SCAN_ENTRIES;
  const check = resolveSafeCleanupRoot(rawDir, opts.env);

  if (!check.ok) {
    if (check.reason === 'missing') {
      return {
        exists: false,
        bytes: 0,
        itemCount: 0,
        skippedCount: 0,
        accessDenied: false,
        truncated: false,
        items: [],
        warning: null,
      };
    }
    if (check.reason === 'access_denied') {
      return {
        exists: true,
        bytes: 0,
        itemCount: 0,
        skippedCount: 1,
        accessDenied: true,
        truncated: false,
        items: [],
        warning: `Administrator permission is needed to inspect ${rawDir}.`,
      };
    }
    return {
      exists: false,
      bytes: 0,
      itemCount: 0,
      skippedCount: 1,
      accessDenied: false,
      truncated: false,
      items: [],
      warning: `Skipped ${rawDir} for safety (${describeSafetySkipReason(check.reason)}).`,
    };
  }

  const root = check.canonicalPath;
  const stack = [root];
  let bytes = 0;
  let itemCount = 0;
  let skippedCount = 0;
  let visited = 0;
  let accessDenied = false;
  const items = [];

  while (stack.length > 0 && visited < maxEntries) {
    const current = stack.pop();
    let entries;
    try {
      entries = await fs.promises.readdir(current, { withFileTypes: true });
    } catch (err) {
      skippedCount++;
      if (current === root && err && (err.code === 'EACCES' || err.code === 'EPERM')) {
        accessDenied = true;
      }
      continue;
    }

    for (let i = 0; i < entries.length && visited < maxEntries; i += ANALYZE_STAT_BATCH_SIZE) {
      const remaining = maxEntries - visited;
      const slice = entries.slice(i, i + Math.min(ANALYZE_STAT_BATCH_SIZE, remaining));
      visited += slice.length;

      const settled = await Promise.all(
        slice.map(async (entry) => {
          const fullPath = path.join(current, entry.name);
          if (!isPathStrictlyInsideRoot(root, fullPath)) {
            return { entry, fullPath, st: null, escaped: true };
          }
          try {
            const st = await fs.promises.lstat(fullPath);
            return { entry, fullPath, st, escaped: false };
          } catch {
            return { entry, fullPath, st: null, escaped: false };
          }
        })
      );

      for (const { entry, fullPath, st, escaped } of settled) {
        if (escaped || !st || st.isSymbolicLink()) {
          skippedCount++;
          continue;
        }
        if (st.isDirectory()) {
          stack.push(fullPath);
        } else if (st.isFile()) {
          if (typeof opts.fileFilter === 'function' && !opts.fileFilter(entry.name, fullPath, st)) {
            continue;
          }
          bytes += st.size;
          itemCount++;
          if (opts.collectItems) {
            items.push({
              name: entry.name,
              fullPath,
              sizeBytes: st.size,
              mtimeMs: st.mtimeMs,
            });
          }
        }
      }
    }
  }

  const truncated = visited >= maxEntries && stack.length > 0;
  const warning = accessDenied
    ? `Administrator permission is needed to inspect ${rawDir}.`
    : truncated
      ? `Stopped counting ${rawDir} after ${maxEntries.toLocaleString()} entries; actual size may be larger.`
      : null;

  return {
    exists: true,
    canonicalPath: root,
    bytes,
    itemCount,
    skippedCount,
    accessDenied,
    truncated,
    items,
    warning,
  };
}

/**
 * Safely deletes matching files (and empty subdirectories) inside an allowlisted
 * directory without ever following symlinks, escaping the root, or removing the
 * root folder itself. Honors `dryRun: true` and reports locked files honestly.
 *
 * @param {string} rawDir
 * @param {{
 *   dryRun?: boolean,
 *   env?: NodeJS.ProcessEnv,
 *   maxEntries?: number,
 *   fileFilter?: (name: string, fullPath: string, stat: fs.Stats) => boolean,
 *   removeEmptySubdirs?: boolean,
 *   unlinkFile?: (filePath: string) => void,
 *   removeDir?: (dirPath: string) => void
 * }} [opts]
 * @returns {{
 *   bytesFreed: number,
 *   itemsRemoved: number,
 *   skippedLocked: number,
 *   warning: string | null
 * }}
 */
function cleanDirectorySafe(rawDir, opts = {}) {
  const dryRun = Boolean(opts.dryRun);
  const maxEntries =
    typeof opts.maxEntries === 'number' && opts.maxEntries > 0
      ? opts.maxEntries
      : DEFAULT_MAX_SCAN_ENTRIES;
  const removeEmptySubdirs = opts.removeEmptySubdirs !== false && typeof opts.fileFilter !== 'function';
  const unlinkFile = typeof opts.unlinkFile === 'function' ? opts.unlinkFile : fs.unlinkSync;
  const removeDir = typeof opts.removeDir === 'function' ? opts.removeDir : fs.rmdirSync;

  const check = resolveSafeCleanupRoot(rawDir, opts.env);
  if (!check.ok) {
    if (check.reason === 'missing') {
      return { bytesFreed: 0, itemsRemoved: 0, skippedLocked: 0, warning: null };
    }
    return {
      bytesFreed: 0,
      itemsRemoved: 0,
      skippedLocked: 0,
      warning: `Skipped ${rawDir} for safety (${describeSafetySkipReason(check.reason)}).`,
    };
  }

  const root = check.canonicalPath;
  const stack = [{ dir: root, depth: 0 }];
  const subdirs = [];
  let bytesFreed = 0;
  let itemsRemoved = 0;
  let skippedLocked = 0;
  let visited = 0;

  while (stack.length > 0 && visited < maxEntries) {
    const { dir: current, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (err) {
      if (err && (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EBUSY')) {
        skippedLocked++;
      }
      continue;
    }

    for (const entry of entries) {
      if (visited >= maxEntries) break;
      visited++;

      const fullPath = path.join(current, entry.name);
      if (!isPathStrictlyInsideRoot(root, fullPath)) {
        skippedLocked++;
        continue;
      }

      let st;
      try {
        st = fs.lstatSync(fullPath);
      } catch {
        skippedLocked++;
        continue;
      }

      // Never follow or delete across symlinks/junctions.
      if (st.isSymbolicLink()) {
        continue;
      }

      if (st.isDirectory()) {
        stack.push({ dir: fullPath, depth: depth + 1 });
        subdirs.push({ dir: fullPath, depth: depth + 1 });
      } else if (st.isFile()) {
        if (typeof opts.fileFilter === 'function' && !opts.fileFilter(entry.name, fullPath, st)) {
          continue;
        }

        if (dryRun) {
          bytesFreed += st.size;
          itemsRemoved++;
          continue;
        }

        try {
          unlinkFile(fullPath);
          bytesFreed += st.size;
          itemsRemoved++;
        } catch (err) {
          const code = err && err.code;
          if (code === 'ENOENT') {
            // File disappeared on its own before unlink; do not count as error or freed.
          } else {
            skippedLocked++;
          }
        }
      }
    }
  }

  // Remove empty subdirectories deepest-first (never removes `root` itself).
  if (!dryRun && removeEmptySubdirs && subdirs.length > 0) {
    subdirs.sort((a, b) => b.depth - a.depth);
    for (const { dir } of subdirs) {
      if (!isPathStrictlyInsideRoot(root, dir)) continue;
      try {
        const st = fs.lstatSync(dir);
        if (st.isSymbolicLink() || !st.isDirectory()) continue;
        removeDir(dir);
      } catch {
        // Non-empty or locked subdirectories are left intact safely.
      }
    }
  }

  return { bytesFreed, itemsRemoved, skippedLocked, warning: null };
}

// ---------------------------------------------------------------------------
// Read-Only Folder Usage Analyzer (`analyze-folder-usage`)
// ---------------------------------------------------------------------------

/**
 * Clamps folder analysis recursion depth to a safe `[1, 4]` range.
 *
 * @param {unknown} rawDepth
 * @returns {number}
 */
function clampAnalyzeDepth(rawDepth) {
  if (typeof rawDepth !== 'number' || !Number.isFinite(rawDepth)) {
    return DEFAULT_MAX_ANALYZE_DEPTH;
  }
  return Math.max(MIN_ANALYZE_DEPTH, Math.min(MAX_ANALYZE_DEPTH, Math.round(rawDepth)));
}

function formatCompactBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  if (idx === 0) return `${Math.round(val)} B`;
  const decimals = val >= 100 ? 0 : val >= 10 ? 1 : 2;
  return `${val.toFixed(decimals)} ${units[idx]}`;
}

/**
 * Recursively analyzes disk usage for a local directory strictly read-only.
 * Never follows symlinks or NTFS junctions, rejects `..`/UNC paths, and
 * enforces depth, entry, and duration limits — explicitly setting `truncated`
 * and `truncatedReason` if a limit is reached so results are never silently partial.
 *
 * @param {unknown} rawRootPath
 * @param {{ maxDepth?: number, maxEntries?: number, maxDurationMs?: number, maxChildren?: number }} [opts]
 * @returns {object | null} {@link FolderUsageNode} or `null` if invalid/inaccessible.
 */
function analyzeFolderUsage(rawRootPath, opts = {}) {
  if (hasUnsafePathSyntax(rawRootPath)) return null;
  const trimmed = rawRootPath.trim();
  if (!path.isAbsolute(trimmed)) return null;

  const maxDepth = clampAnalyzeDepth(opts.maxDepth);
  const maxEntries =
    typeof opts.maxEntries === 'number' && opts.maxEntries > 0
      ? opts.maxEntries
      : DEFAULT_MAX_ANALYZE_ENTRIES;
  const maxDurationMs =
    typeof opts.maxDurationMs === 'number' && opts.maxDurationMs > 0
      ? opts.maxDurationMs
      : DEFAULT_MAX_ANALYZE_MS;
  const maxChildren =
    typeof opts.maxChildren === 'number' && opts.maxChildren > 0
      ? opts.maxChildren
      : MAX_ANALYZE_CHILDREN;

  let rootStat;
  try {
    rootStat = fs.lstatSync(trimmed);
  } catch {
    return null;
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return null;
  }

  let canonicalRoot;
  try {
    canonicalRoot = fs.realpathSync(trimmed);
  } catch {
    return null;
  }

  const startedAt = Date.now();
  const deadline = startedAt + maxDurationMs;
  let visited = 0;
  let truncatedReason = null;

  function checkLimit() {
    if (visited >= maxEntries) {
      truncatedReason = truncatedReason || 'entry_limit';
      return true;
    }
    if (Date.now() > deadline) {
      truncatedReason = truncatedReason || 'time_limit';
      return true;
    }
    return false;
  }

  /**
   * Computes cumulative size/file/skip totals for a directory beyond `maxDepth`
   * without allocating child node trees.
   */
  function sumSubtreeIterative(startDir) {
    let sizeBytes = 0;
    let fileCount = 0;
    let skippedCount = 0;
    const stack = [startDir];

    while (stack.length > 0 && !checkLimit()) {
      const current = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        skippedCount++;
        continue;
      }

      for (const entry of entries) {
        if (checkLimit()) break;
        visited++;

        const full = path.join(current, entry.name);
        let st;
        try {
          st = fs.lstatSync(full);
        } catch {
          skippedCount++;
          continue;
        }
        if (st.isSymbolicLink()) {
          skippedCount++;
          continue;
        }
        if (st.isDirectory()) {
          stack.push(full);
        } else if (st.isFile()) {
          sizeBytes += st.size;
          fileCount++;
        }
      }
    }

    return { sizeBytes, fileCount, skippedCount };
  }

  function buildNode(dirPath, depth) {
    const displayName = path.basename(dirPath) || dirPath;
    let sizeBytes = 0;
    let fileCount = 0;
    let skippedCount = 0;
    const children = [];

    let entries;
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return {
        name: displayName,
        path: dirPath,
        sizeBytes: 0,
        fileCount: 0,
        skippedCount: 1,
      };
    }

    for (const entry of entries) {
      if (checkLimit()) {
        skippedCount++;
        break;
      }
      visited++;

      const full = path.join(dirPath, entry.name);
      let st;
      try {
        st = fs.lstatSync(full);
      } catch {
        skippedCount++;
        continue;
      }

      if (st.isSymbolicLink()) {
        skippedCount++;
        continue;
      }

      if (st.isDirectory()) {
        if (depth < maxDepth) {
          const childNode = buildNode(full, depth + 1);
          sizeBytes += childNode.sizeBytes;
          fileCount += childNode.fileCount;
          skippedCount += childNode.skippedCount;
          children.push(childNode);
        } else {
          const totals = sumSubtreeIterative(full);
          sizeBytes += totals.sizeBytes;
          fileCount += totals.fileCount;
          skippedCount += totals.skippedCount;
        }
      } else if (st.isFile()) {
        sizeBytes += st.size;
        fileCount++;
      }
    }

    const node = {
      name: displayName,
      path: dirPath,
      sizeBytes,
      fileCount,
      skippedCount,
    };

    if (children.length > 0) {
      children.sort((a, b) => b.sizeBytes - a.sizeBytes || a.name.localeCompare(b.name));
      node.children = children.slice(0, maxChildren);
    }

    return node;
  }

  const rootNode = buildNode(canonicalRoot, 0);
  rootNode.durationMs = Math.max(0, Date.now() - startedAt);
  if (truncatedReason) {
    rootNode.truncated = true;
    rootNode.truncatedReason = truncatedReason;
  }
  return rootNode;
}

/**
 * Non-blocking asynchronous folder usage analyzer used by Electron IPC so
 * scanning large drives (up to 1.5M entries / 45s) keeps the UI responsive,
 * emits periodic live progress updates, and reports any cap hit transparently.
 *
 * @param {unknown} rawRootPath
 * @param {{
 *   maxDepth?: number,
 *   maxEntries?: number,
 *   maxDurationMs?: number,
 *   maxChildren?: number,
 *   onProgress?: (event: object) => void
 * }} [opts]
 * @returns {Promise<object | null>}
 */
async function analyzeFolderUsageAsync(rawRootPath, opts = {}) {
  if (hasUnsafePathSyntax(rawRootPath)) return null;
  const trimmed = rawRootPath.trim();
  if (!path.isAbsolute(trimmed)) return null;

  const maxDepth = clampAnalyzeDepth(opts.maxDepth);
  const maxEntries =
    typeof opts.maxEntries === 'number' && opts.maxEntries > 0
      ? opts.maxEntries
      : DEFAULT_MAX_ANALYZE_ENTRIES;
  const maxDurationMs =
    typeof opts.maxDurationMs === 'number' && opts.maxDurationMs > 0
      ? opts.maxDurationMs
      : DEFAULT_MAX_ANALYZE_MS;
  const maxChildren =
    typeof opts.maxChildren === 'number' && opts.maxChildren > 0
      ? opts.maxChildren
      : MAX_ANALYZE_CHILDREN;
  const emit = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};

  let rootStat;
  try {
    rootStat = await fs.promises.lstat(trimmed);
  } catch {
    return null;
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return null;
  }

  let canonicalRoot;
  try {
    canonicalRoot = await fs.promises.realpath(trimmed);
  } catch {
    return null;
  }

  const startedAt = Date.now();
  const deadline = startedAt + maxDurationMs;
  let visited = 0;
  let totalFilesSeen = 0;
  let totalBytesSeen = 0;
  let lastProgressAt = 0;
  let truncatedReason = null;

  function checkLimit() {
    if (visited >= maxEntries) {
      truncatedReason = truncatedReason || 'entry_limit';
      return true;
    }
    if (Date.now() > deadline) {
      truncatedReason = truncatedReason || 'time_limit';
      return true;
    }
    return false;
  }

  function maybeEmitProgress(currentDir) {
    const now = Date.now();
    if (now - lastProgressAt >= ANALYZE_PROGRESS_INTERVAL_MS) {
      lastProgressAt = now;
      emit({
        type: 'log',
        message: `Scanning ${currentDir} (${totalFilesSeen.toLocaleString()} files · ${formatCompactBytes(totalBytesSeen)})...`,
      });
    }
  }

  async function statBatch(dirPath, names) {
    const results = [];
    for (let i = 0; i < names.length; i += ANALYZE_STAT_BATCH_SIZE) {
      if (checkLimit()) break;
      const chunk = names.slice(i, i + ANALYZE_STAT_BATCH_SIZE);
      const settled = await Promise.all(
        chunk.map(async (name) => {
          const full = path.join(dirPath, name);
          try {
            const st = await fs.promises.lstat(full);
            return { name, full, st };
          } catch {
            return { name, full, st: null };
          }
        })
      );
      for (const item of settled) {
        visited++;
        results.push(item);
        if (checkLimit()) break;
      }
    }
    return results;
  }

  async function sumSubtreeAsync(startDir) {
    let sizeBytes = 0;
    let fileCount = 0;
    let skippedCount = 0;
    const stack = [startDir];

    while (stack.length > 0 && !checkLimit()) {
      const current = stack.pop();
      maybeEmitProgress(current);

      let names;
      try {
        names = await fs.promises.readdir(current);
      } catch {
        skippedCount++;
        continue;
      }

      const items = await statBatch(current, names);
      for (const { full, st } of items) {
        if (!st || st.isSymbolicLink()) {
          skippedCount++;
          continue;
        }
        if (st.isDirectory()) {
          stack.push(full);
        } else if (st.isFile()) {
          sizeBytes += st.size;
          fileCount++;
          totalBytesSeen += st.size;
          totalFilesSeen++;
        }
      }
    }

    return { sizeBytes, fileCount, skippedCount };
  }

  async function buildNodeAsync(dirPath, depth) {
    const displayName = path.basename(dirPath) || dirPath;
    let sizeBytes = 0;
    let fileCount = 0;
    let skippedCount = 0;
    const children = [];

    maybeEmitProgress(dirPath);

    let names;
    try {
      names = await fs.promises.readdir(dirPath);
    } catch {
      return {
        name: displayName,
        path: dirPath,
        sizeBytes: 0,
        fileCount: 0,
        skippedCount: 1,
      };
    }

    const items = await statBatch(dirPath, names);
    for (const { full, st } of items) {
      if (!st || st.isSymbolicLink()) {
        skippedCount++;
        continue;
      }
      if (st.isDirectory()) {
        if (checkLimit()) {
          skippedCount++;
          break;
        }
        if (depth < maxDepth) {
          const childNode = await buildNodeAsync(full, depth + 1);
          sizeBytes += childNode.sizeBytes;
          fileCount += childNode.fileCount;
          skippedCount += childNode.skippedCount;
          children.push(childNode);
        } else {
          const totals = await sumSubtreeAsync(full);
          sizeBytes += totals.sizeBytes;
          fileCount += totals.fileCount;
          skippedCount += totals.skippedCount;
        }
      } else if (st.isFile()) {
        sizeBytes += st.size;
        fileCount++;
        totalBytesSeen += st.size;
        totalFilesSeen++;
      }
    }

    const node = {
      name: displayName,
      path: dirPath,
      sizeBytes,
      fileCount,
      skippedCount,
    };

    if (children.length > 0) {
      children.sort((a, b) => b.sizeBytes - a.sizeBytes || a.name.localeCompare(b.name));
      node.children = children.slice(0, maxChildren);
    }

    return node;
  }

  emit({ type: 'log', message: `Starting folder scan of ${canonicalRoot}...` });
  const rootNode = await buildNodeAsync(canonicalRoot, 0);
  rootNode.durationMs = Math.max(0, Date.now() - startedAt);
  if (truncatedReason) {
    rootNode.truncated = true;
    rootNode.truncatedReason = truncatedReason;
  }
  emit({
    type: 'complete',
    message: `Scanned ${rootNode.fileCount.toLocaleString()} files (${formatCompactBytes(rootNode.sizeBytes)}) in ${(rootNode.durationMs / 1000).toFixed(1)}s.`,
  });
  return rootNode;
}

// ---------------------------------------------------------------------------
// Pure Windows Telemetry Parsers (Volumes, pnputil, Stale Drivers)
// ---------------------------------------------------------------------------
// `toArray` is imported from `./utils.cjs`.

/**
 * Normalizes a Windows drive letter into uppercase `X:` format.
 *
 * @param {unknown} rawLetter
 * @returns {string}
 */
function normalizeDriveLetter(rawLetter) {
  const str = String(rawLetter || '').trim().toUpperCase();
  const match = /^([A-Z])(?::\\?)?$/.exec(str);
  return match ? `${match[1]}:` : '';
}

/**
 * Classifies storage media type from Windows `Get-PhysicalDisk` `BusType` and `MediaType`.
 *
 * @param {unknown} mediaType
 * @param {unknown} busType
 * @returns {'NVMe' | 'SSD' | 'HDD' | 'Unknown'}
 */
function classifyDriveMediaType(mediaType, busType) {
  const bus = String(busType ?? '').trim().toLowerCase();
  if (bus === 'nvme' || bus === '17') return 'NVMe';

  const media = String(mediaType ?? '').trim().toLowerCase();
  if (media === 'ssd' || media === '4' || media.includes('solid state')) return 'SSD';
  if (media === 'hdd' || media === '3' || media.includes('hard disk')) return 'HDD';
  return 'Unknown';
}

/**
 * Parses raw Windows volume telemetry into sorted {@link DriveVolume} records.
 *
 * @param {unknown} rawVolumes
 * @param {string} [systemDrive='C:']
 * @returns {Array<object>}
 */
function parseDriveVolumes(rawVolumes, systemDrive = 'C:') {
  const sysDriveNorm = normalizeDriveLetter(systemDrive) || 'C:';
  const volumes = [];
  const seen = new Set();

  for (const item of toArray(rawVolumes)) {
    if (!item || typeof item !== 'object') continue;
    const driveLetter = normalizeDriveLetter(
      item.DriveLetter ?? item.DeviceID ?? item.driveLetter
    );
    if (!driveLetter || seen.has(driveLetter)) continue;
    seen.add(driveLetter);

    const totalBytes = Math.max(
      0,
      Math.round(Number(item.Size ?? item.TotalBytes ?? item.totalBytes ?? 0) || 0)
    );
    if (totalBytes <= 0) continue;

    const freeRaw = Math.round(
      Number(item.SizeRemaining ?? item.FreeSpace ?? item.freeBytes ?? 0) || 0
    );
    const freeBytes = Math.max(0, Math.min(totalBytes, freeRaw));
    const usedBytes = Math.max(0, totalBytes - freeBytes);

    const label = String(item.FileSystemLabel ?? item.VolumeName ?? item.label ?? '').trim();
    const fileSystem =
      String(item.FileSystem ?? item.FileSystemType ?? item.fileSystem ?? 'Unknown').trim() ||
      'Unknown';
    const mediaType = classifyDriveMediaType(
      item.MediaType ?? item.mediaType,
      item.BusType ?? item.busType
    );

    volumes.push({
      driveLetter,
      label: label || (driveLetter === sysDriveNorm ? 'Windows' : 'Local Disk'),
      fileSystem,
      mediaType,
      totalBytes,
      freeBytes,
      usedBytes,
      isSystemDrive: driveLetter === sysDriveNorm,
    });
  }

  volumes.sort((a, b) => {
    if (a.isSystemDrive !== b.isSystemDrive) return a.isSystemDrive ? -1 : 1;
    return a.driveLetter.localeCompare(b.driveLetter);
  });

  return volumes;
}

/**
 * Parses stdout from `pnputil.exe /enum-drivers` into structured third-party
 * driver store package records.
 *
 * @param {string} rawOutput
 * @returns {Array<{
 *   publishedName: string,
 *   originalName: string,
 *   providerName: string,
 *   className: string,
 *   driverVersion: string,
 *   driverDate: string,
 *   signerName: string
 * }>}
 */
function parsePnputilEnumDrivers(rawOutput) {
  if (!rawOutput || typeof rawOutput !== 'string') return [];

  const blocks = rawOutput.replace(/\r\n/g, '\n').split(/\n{2,}/);
  const packages = [];
  const seen = new Set();

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    let publishedName = '';
    let originalName = '';
    let providerName = '';
    let className = '';
    let driverVersion = '';
    let driverDate = '';
    let signerName = '';

    for (const line of lines) {
      const sep = line.indexOf(':');
      if (sep === -1) continue;
      const key = line.slice(0, sep).trim().toLowerCase();
      const val = line.slice(sep + 1).trim();
      if (!val) continue;

      if (key.includes('published name')) {
        publishedName = val;
      } else if (key.includes('original name')) {
        originalName = val;
      } else if (key.includes('provider name')) {
        providerName = val;
      } else if (key.includes('class name')) {
        className = val;
      } else if (key.includes('driver version')) {
        // Standard format: "10/15/2025 32.0.15.6636" or just "32.0.15.6636"
        const parts = val.split(/\s+/);
        if (parts.length >= 2 && /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(parts[0])) {
          driverDate = parts[0];
          driverVersion = parts.slice(1).join(' ');
        } else {
          driverVersion = val;
        }
      } else if (key.includes('driver date')) {
        driverDate = val;
      } else if (key.includes('signer name')) {
        signerName = val;
      }
    }

    const validPublished = validatePublishedInfName(publishedName);
    if (!validPublished || seen.has(validPublished)) continue;
    seen.add(validPublished);

    packages.push({
      publishedName: validPublished,
      originalName: originalName || validPublished,
      providerName: providerName || 'Third-party',
      className: className || 'Device driver',
      driverVersion,
      driverDate,
      signerName,
    });
  }

  return packages;
}

/**
 * Computes strictly unused/stale third-party `oemXX.inf` packages by excluding
 * every `.inf` currently bound to an active device in `Win32_PnPSignedDriver`.
 *
 * Safety invariant: Active drivers and inbox (non-`oem`) drivers are NEVER
 * returned as stale cleanup targets.
 *
 * @param {Array<object>} enumDrivers
 * @param {Iterable<string>} activeInfNames
 * @param {Record<string, number>} [repoSizesByPublishedInf]
 * @returns {Array<object>} {@link CleanupTargetItem}[]
 */
function identifyStaleDrivers(enumDrivers, activeInfNames, repoSizesByPublishedInf = {}) {
  const activeSet = new Set();
  if (activeInfNames) {
    for (const inf of activeInfNames) {
      if (typeof inf === 'string' && inf.trim()) {
        activeSet.add(inf.trim().toLowerCase());
      }
    }
  }

  const sizeMap = new Map();
  if (repoSizesByPublishedInf && typeof repoSizesByPublishedInf === 'object') {
    for (const [k, v] of Object.entries(repoSizesByPublishedInf)) {
      const valid = validatePublishedInfName(k);
      const size = Number(v);
      if (valid && Number.isFinite(size) && size >= 0) {
        sizeMap.set(valid, Math.round(size));
      }
    }
  }

  const staleItems = [];
  const seen = new Set();

  for (const pkg of toArray(enumDrivers)) {
    const pub = validatePublishedInfName(pkg?.publishedName);
    if (!pub || seen.has(pub)) continue;
    // Hard safety guard: never touch any INF currently active on any device.
    if (activeSet.has(pub)) continue;
    seen.add(pub);

    const provider = String(pkg.providerName || 'Third-party').trim() || 'Third-party';
    const original = String(pkg.originalName || pub).trim() || pub;
    const className = String(pkg.className || 'Device driver').trim() || 'Device driver';
    const version = String(pkg.driverVersion || '').trim();
    const rawDate = String(pkg.driverDate || '').trim();
    const dateMs = parseDriverDateMs(rawDate);
    const lastModified = !Number.isNaN(dateMs) ? new Date(dateMs).toISOString() : undefined;

    const detailParts = [className];
    if (version) detailParts.push(`v${version}`);
    if (rawDate) detailParts.push(rawDate);
    detailParts.push(pub);

    staleItems.push({
      id: pub,
      label: `${provider} — ${original}`,
      detail: detailParts.join(' · '),
      sizeBytes: sizeMap.get(pub) ?? 0,
      itemCount: 1,
      ...(lastModified ? { lastModified } : {}),
      publishedInfName: pub,
    });
  }

  staleItems.sort((a, b) => {
    if (b.sizeBytes !== a.sizeBytes) return b.sizeBytes - a.sizeBytes;
    return a.id.localeCompare(b.id);
  });

  return staleItems;
}

// ---------------------------------------------------------------------------
// PowerShell Builders (Read-Only Telemetry & Single-UAC Elevated Cleanup)
// ---------------------------------------------------------------------------

/**
 * Builds the strictly read-only, non-elevated PowerShell script used during
 * `scanDiskUsage` to gather drive volumes, active signed driver INFs,
 * `pnputil /enum-drivers` output, per-package DriverStore folder sizes,
 * and Recycle Bin totals.
 *
 * @returns {string}
 */
function buildDiskScanPowerShellScript() {
  return `
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$warnings = @()

# 1. Drive Volumes with SSD/HDD/NVMe media classification
$volumes = @()
try {
  $partByLetter = @{}
  $diskByNum = @{}
  foreach ($pd in @(Get-PhysicalDisk -ErrorAction SilentlyContinue)) {
    $diskByNum[[string]$pd.DeviceId] = $pd
  }
  foreach ($part in @(Get-Partition -ErrorAction SilentlyContinue)) {
    if ($part.DriveLetter) {
      $partByLetter[[string]$part.DriveLetter] = $part.DiskNumber
    }
  }
  foreach ($v in @(Get-Volume -ErrorAction Stop | Where-Object { $_.DriveLetter -ne $null -and $_.DriveType -eq 'Fixed' })) {
    $dl = [string]$v.DriveLetter
    $media = 'Unknown'
    $bus = 'Unknown'
    if ($partByLetter.ContainsKey($dl)) {
      $dNum = [string]$partByLetter[$dl]
      if ($diskByNum.ContainsKey($dNum)) {
        $media = [string]$diskByNum[$dNum].MediaType
        $bus = [string]$diskByNum[$dNum].BusType
      }
    }
    $volumes += [PSCustomObject]@{
      DriveLetter = $dl
      FileSystemLabel = [string]$v.FileSystemLabel
      FileSystem = [string]$v.FileSystem
      MediaType = $media
      BusType = $bus
      Size = [int64]$v.Size
      SizeRemaining = [int64]$v.SizeRemaining
    }
  }
} catch {
  try {
    foreach ($ld in @(Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DriveType = 3" -ErrorAction Stop)) {
      $volumes += [PSCustomObject]@{
        DriveLetter = [string]$ld.DeviceID
        FileSystemLabel = [string]$ld.VolumeName
        FileSystem = [string]$ld.FileSystem
        MediaType = 'Unknown'
        BusType = 'Unknown'
        Size = [int64]$ld.Size
        SizeRemaining = [int64]$ld.FreeSpace
      }
    }
  } catch {
    $warnings += "Couldn't read drive capacity details: $($_.Exception.Message)"
  }
}

# 2. Active signed drivers (used to guarantee active drivers are NEVER marked stale)
$activeInfs = @()
try {
  $seenInf = @{}
  foreach ($drv in @(Get-CimInstance -ClassName Win32_PnPSignedDriver -ErrorAction Stop | Select-Object InfName)) {
    $inf = ([string]$drv.InfName).Trim().ToLowerInvariant()
    if ($inf -and -not $seenInf.ContainsKey($inf)) {
      $seenInf[$inf] = $true
      $activeInfs += $inf
    }
  }
} catch {
  $warnings += "Couldn't check which drivers are currently active, so old driver cleanup was skipped for safety."
}

# 3. Third-party Driver Store inventory via read-only pnputil /enum-drivers
$pnputilText = ''
$repoSizes = @{}
if ($activeInfs.Count -gt 0) {
  try {
    $pnputilText = (& pnputil.exe /enum-drivers 2>&1 | Out-String)
    $repoRoot = Join-Path $env:SystemRoot 'System32\\DriverStore\\FileRepository'
    $pubMatches = [regex]::Matches($pnputilText, '(?im)^\\s*Published Name\\s*:\\s*(oem\\d+\\.inf)\\s*$')
    foreach ($m in $pubMatches) {
      $pub = $m.Groups[1].Value.ToLowerInvariant()
      if ($activeInfs -contains $pub) { continue }
      $regKey = "HKLM:\\SYSTEM\\DriverDatabase\\DriverInfFiles\\$pub"
      if (Test-Path -LiteralPath $regKey) {
        $keyObj = Get-Item -LiteralPath $regKey -ErrorAction SilentlyContinue
        if ($keyObj) {
          $candidateFolders = @()
          foreach ($valName in @('', 'Active')) {
            $rawVal = $keyObj.GetValue($valName)
            if ($rawVal) {
              if ($rawVal -is [array]) {
                $candidateFolders += $rawVal
              } else {
                $candidateFolders += [string]$rawVal
              }
            }
          }
          $seenFolders = @{}
          $pkgTotal = [int64]0
          foreach ($rawFolder in $candidateFolders) {
            $folderName = ([string]$rawFolder).Trim()
            if (-not $folderName -or $folderName -match '[\\\\/]' -or $folderName -eq '..') { continue }
            $folderKey = $folderName.ToLowerInvariant()
            if ($seenFolders.ContainsKey($folderKey)) { continue }
            $seenFolders[$folderKey] = $true
            $pkgDir = Join-Path $repoRoot $folderName
            if (Test-Path -LiteralPath $pkgDir) {
              $sum = (Get-ChildItem -LiteralPath $pkgDir -File -Recurse -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
              if ($null -ne $sum) {
                $pkgTotal += [int64]$sum
              }
            }
          }
          if ($pkgTotal -gt 0) {
            $repoSizes[$pub] = $pkgTotal
          }
        }
      }
    }
  } catch {
    $warnings += "Couldn't inspect old driver backups in the Windows Driver Store."
  }
}

# 4. Recycle Bin summary (read-only; accurately measures both deleted files and deleted folders)
$rbBytes = [int64]0
$rbCount = [int]0
$rbWarning = $null
try {
  $shell = New-Object -ComObject Shell.Application
  $rb = $shell.NameSpace(0x0a)
  if ($rb) {
    $items = $rb.Items()
    $rbCount = [int]$items.Count
    foreach ($it in $items) {
      $itSize = [int64]0
      if ($it.IsFolder) {
        $folderPath = [string]$it.Path
        if ($folderPath -and (Test-Path -LiteralPath $folderPath)) {
          $stack = New-Object System.Collections.Generic.Stack[System.IO.DirectoryInfo]
          $rootDirInfo = Get-Item -LiteralPath $folderPath -Force -ErrorAction SilentlyContinue
          if ($rootDirInfo -and ($rootDirInfo -is [System.IO.DirectoryInfo]) -and (($rootDirInfo.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -eq 0)) {
            $stack.Push($rootDirInfo)
            while ($stack.Count -gt 0) {
              $curDir = $stack.Pop()
              $entries = @()
              try { $entries = $curDir.GetFileSystemInfos() } catch { continue }
              foreach ($entry in $entries) {
                if (($entry.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
                if ($entry -is [System.IO.DirectoryInfo]) {
                  $stack.Push($entry)
                } else {
                  $itSize += [int64]$entry.Length
                }
              }
            }
          }
        }
      } else {
        $itSize = [int64]$it.Size
        if ($itSize -le 0) {
          $filePath = [string]$it.Path
          if ($filePath -and (Test-Path -LiteralPath $filePath)) {
            $fi = Get-Item -LiteralPath $filePath -Force -ErrorAction SilentlyContinue
            if ($fi -and -not ($fi -is [System.IO.DirectoryInfo])) {
              $itSize = [int64]$fi.Length
            }
          }
        }
      }
      $rbBytes += $itSize
    }
  }
} catch {
  $rbWarning = "Couldn't measure the Recycle Bin."
}

$payload = [PSCustomObject]@{
  volumes = @($volumes)
  activeInfs = @($activeInfs)
  pnputilText = $pnputilText
  repoSizes = $repoSizes
  recycleBin = [PSCustomObject]@{
    bytes = $rbBytes
    itemCount = $rbCount
    warning = $rbWarning
  }
  warnings = @($warnings)
}
$payload | ConvertTo-Json -Depth 5 -Compress
`;
}

/**
 * Escapes a literal string for single-quoted PowerShell literals.
 *
 * @param {string} val
 * @returns {string}
 */
function psSingleQuote(val) {
  return String(val || '').replace(/'/g, "''");
}

/**
 * Builds a single UAC-elevated PowerShell cleanup script for all selected
 * administrator-only categories (`windows_temp`, `crash_dumps_wer` system paths,
 * `windows_update_cache`, and `stale_driver_store`).
 *
 * Security invariants enforced in the generated script:
 *   - Skips any directory or file with the `ReparsePoint` attribute (symlinks/junctions)
 *   - Never deletes the allowlisted root directory itself
 *   - Always restarts `wuauserv`/`bits` inside a `finally` block
 *   - Never passes `/force` to `pnputil.exe /delete-driver`
 *   - Re-validates every INF package name against `^oem\d+\.inf$`
 *
 * @param {{
 *   resultJsonPath: string,
 *   windowsTempDirs?: string[],
 *   crashSystemDirs?: string[],
 *   windowsUpdateDirs?: string[],
 *   staleDriverItems?: Array<{ id: string, publishedInfName: string, sizeBytes: number }>
 * }} plan
 * @returns {string}
 */
function buildElevatedCleanupScript(plan) {
  const env = plan.env || process.env;
  const safeResultPath = psSingleQuote(plan.resultJsonPath);
  const filterSafeDirs = (dirs) =>
    (dirs || [])
      .filter((d) => !hasUnsafePathSyntax(d) && !isProtectedPath(d, env))
      .map((d) => `'${psSingleQuote(d)}'`)
      .join(', ');

  const winTempList = filterSafeDirs(plan.windowsTempDirs);
  const crashSysList = filterSafeDirs(plan.crashSystemDirs);
  const wuList = filterSafeDirs(plan.windowsUpdateDirs);

  const verifiedStaleItems = (plan.staleDriverItems || [])
    .filter((item) => validatePublishedInfName(item.publishedInfName || item.id))
    .map((item) => {
      const inf = validatePublishedInfName(item.publishedInfName || item.id);
      const size = Math.max(0, Math.round(Number(item.sizeBytes) || 0));
      return `@{ inf = '${psSingleQuote(inf)}'; sizeBytes = [int64]${size} }`;
    })
    .join(', ');

  return `
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$outcomes = @{}
$logs = @()

function Test-IsReparsePoint([System.IO.FileSystemInfo]$item) {
  return (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
}

function Remove-SafeDirectoryContents([string[]]$dirs) {
  $bytesFreed = [int64]0
  $itemsRemoved = [int]0
  $skippedLocked = [int]0

  foreach ($dirPath in $dirs) {
    if (-not $dirPath -or -not (Test-Path -LiteralPath $dirPath)) { continue }
    $rootInfo = Get-Item -LiteralPath $dirPath -Force -ErrorAction SilentlyContinue
    if (-not $rootInfo -or -not ($rootInfo -is [System.IO.DirectoryInfo]) -or (Test-IsReparsePoint $rootInfo)) {
      continue
    }

    $stack = New-Object System.Collections.Generic.Stack[System.IO.DirectoryInfo]
    $subDirs = New-Object System.Collections.Generic.List[System.IO.DirectoryInfo]
    $stack.Push($rootInfo)

    while ($stack.Count -gt 0) {
      $cur = $stack.Pop()
      $children = @()
      try {
        $children = $cur.GetFileSystemInfos()
      } catch {
        $skippedLocked++
        continue
      }

      foreach ($child in $children) {
        if (Test-IsReparsePoint $child) { continue }
        if ($child -is [System.IO.DirectoryInfo]) {
          $stack.Push($child)
          $subDirs.Add($child)
        } else {
          $len = [int64]$child.Length
          try {
            if (($child.Attributes -band [System.IO.FileAttributes]::ReadOnly) -ne 0) {
              $child.Attributes = $child.Attributes -band (-bnot [System.IO.FileAttributes]::ReadOnly)
            }
            [System.IO.File]::Delete($child.FullName)
            $bytesFreed += $len
            $itemsRemoved++
          } catch [System.IO.FileNotFoundException] {
            # Already removed
          } catch {
            $skippedLocked++
          }
        }
      }
    }

    # Remove empty subdirectories deepest-first (never removes $rootInfo itself).
    $orderedDirs = $subDirs | Sort-Object { $_.FullName.Length } -Descending
    foreach ($sd in $orderedDirs) {
      try {
        if (-not (Test-IsReparsePoint $sd)) {
          if (($sd.Attributes -band [System.IO.FileAttributes]::ReadOnly) -ne 0) {
            $sd.Attributes = $sd.Attributes -band (-bnot [System.IO.FileAttributes]::ReadOnly)
          }
          [System.IO.Directory]::Delete($sd.FullName, $false)
        }
      } catch {
        # Leave non-empty or locked subdirectories intact.
      }
    }
  }

  return [PSCustomObject]@{
    bytesFreed = $bytesFreed
    itemsRemoved = $itemsRemoved
    skippedLocked = $skippedLocked
  }
}

$winTempDirs = @(${winTempList})
if ($winTempDirs.Count -gt 0) {
  $res = Remove-SafeDirectoryContents -dirs $winTempDirs
  $status = if ($res.skippedLocked -gt 0 -and $res.itemsRemoved -eq 0) { 'partial' } elseif ($res.skippedLocked -gt 0) { 'partial' } else { 'done' }
  $outcomes['windows_temp'] = [PSCustomObject]@{
    categoryId = 'windows_temp'
    status = $status
    bytesFreed = $res.bytesFreed
    itemsRemoved = $res.itemsRemoved
    skippedLocked = $res.skippedLocked
    message = if ($res.skippedLocked -gt 0) {
      "Removed $($res.itemsRemoved) file(s); skipped $($res.skippedLocked) file(s) currently in use."
    } else {
      "Removed $($res.itemsRemoved) Windows temporary file(s)."
    }
  }
  $logs += "Windows Temporary Files: removed $($res.itemsRemoved) item(s), skipped $($res.skippedLocked) in use."
}

$crashSysDirs = @(${crashSysList})
if ($crashSysDirs.Count -gt 0) {
  $res = Remove-SafeDirectoryContents -dirs $crashSysDirs
  $outcomes['crash_dumps_wer_system'] = [PSCustomObject]@{
    categoryId = 'crash_dumps_wer'
    status = if ($res.skippedLocked -gt 0) { 'partial' } else { 'done' }
    bytesFreed = $res.bytesFreed
    itemsRemoved = $res.itemsRemoved
    skippedLocked = $res.skippedLocked
    message = "Removed $($res.itemsRemoved) system crash report file(s)."
  }
  $logs += "System Crash Reports: removed $($res.itemsRemoved) item(s), skipped $($res.skippedLocked) in use."
}

$wuDirs = @(${wuList})
if ($wuDirs.Count -gt 0) {
  $stoppedServices = @()
  try {
    foreach ($svcName in @('wuauserv', 'bits', 'UsoSvc', 'cryptSvc')) {
      $svc = Get-Service -Name $svcName -ErrorAction SilentlyContinue
      if ($svc -and $svc.Status -eq 'Running') {
        Stop-Service -Name $svcName -Force -ErrorAction SilentlyContinue
        try {
          $svc.Refresh()
          if ($svc.Status -ne [System.ServiceProcess.ServiceControllerStatus]::Stopped) {
            $svc.WaitForStatus([System.ServiceProcess.ServiceControllerStatus]::Stopped, [TimeSpan]::FromSeconds(5))
          }
        } catch {
          # Proceed cleanly if service takes longer to stop.
        }
        $stoppedServices += $svcName
      }
    }
    $res = Remove-SafeDirectoryContents -dirs $wuDirs
    $outcomes['windows_update_cache'] = [PSCustomObject]@{
      categoryId = 'windows_update_cache'
      status = if ($res.skippedLocked -gt 0) { 'partial' } else { 'done' }
      bytesFreed = $res.bytesFreed
      itemsRemoved = $res.itemsRemoved
      skippedLocked = $res.skippedLocked
      message = if ($res.skippedLocked -gt 0) {
        "Cleared $($res.itemsRemoved) cached update file(s); skipped $($res.skippedLocked) in use."
      } else {
        "Cleared $($res.itemsRemoved) cached Windows Update file(s)."
      }
    }
    $logs += "Windows Update Cache: removed $($res.itemsRemoved) item(s), skipped $($res.skippedLocked) in use."
  } finally {
    foreach ($svcName in $stoppedServices) {
      Start-Service -Name $svcName -ErrorAction SilentlyContinue
    }
  }
}

$staleItems = @(${verifiedStaleItems})
if ($staleItems.Count -gt 0) {
  $drvBytes = [int64]0
  $drvRemoved = [int]0
  $drvSkipped = [int]0

  foreach ($item in $staleItems) {
    $inf = [string]$item.inf
    if ($inf -notmatch '^oem\\d+\\.inf$') {
      $drvSkipped++
      continue
    }
    $out = (& pnputil.exe /delete-driver $inf 2>&1 | Out-String).Trim()
    $code = $LASTEXITCODE
    if ($code -eq 0) {
      $drvRemoved++
      $drvBytes += [int64]$item.sizeBytes
      $logs += "Removed old driver package $inf."
    } else {
      $drvSkipped++
      $logs += "Kept $inf (still needed or protected by Windows)."
    }
  }

  $drvStatus = if ($drvRemoved -gt 0 -and $drvSkipped -eq 0) { 'done' } elseif ($drvRemoved -gt 0) { 'partial' } else { 'skipped' }
  $outcomes['stale_driver_store'] = [PSCustomObject]@{
    categoryId = 'stale_driver_store'
    status = $drvStatus
    bytesFreed = $drvBytes
    itemsRemoved = $drvRemoved
    skippedLocked = $drvSkipped
    message = if ($drvSkipped -gt 0) {
      "Removed $drvRemoved old driver package(s); kept $drvSkipped package(s) still protected by Windows."
    } else {
      "Removed $drvRemoved old unused driver package(s)."
    }
  }
}

$resultObj = [PSCustomObject]@{
  outcomes = $outcomes
  logs = @($logs)
}
$json = $resultObj | ConvertTo-Json -Depth 6 -Compress
[System.IO.File]::WriteAllText('${safeResultPath}', $json, $utf8NoBom)
exit 0
`;
}

/**
 * Builds a strictly READ-ONLY UAC-elevated PowerShell script that measures the
 * total bytes and file counts inside allowlisted system folders that returned
 * access denied during a standard scan (such as `C:\Windows\Temp` or
 * `C:\Windows\Minidump`).
 *
 * Security invariants:
 *   - Strictly read-only (never deletes, modifies, or stops services)
 *   - Filters every target through `hasUnsafePathSyntax` and `isProtectedPath`
 *   - Skips any NTFS `ReparsePoint` symlinks or junctions
 *
 * @param {{
 *   resultJsonPath: string,
 *   dirs: string[],
 *   env?: NodeJS.ProcessEnv,
 *   maxEntriesPerDir?: number
 * }} plan
 * @returns {string}
 */
function buildElevatedMeasureScript(plan) {
  const env = plan.env || process.env;
  const safeResultPath = psSingleQuote(plan.resultJsonPath);
  const maxEntries =
    typeof plan.maxEntriesPerDir === 'number' && plan.maxEntriesPerDir > 0
      ? Math.round(plan.maxEntriesPerDir)
      : DEFAULT_MAX_SCAN_ENTRIES;

  const safeTargets = (plan.dirs || [])
    .filter((d) => !hasUnsafePathSyntax(d) && !isProtectedPath(d, env))
    .map((d) => {
      const key = normalizeComparePath(d);
      return `@{ key = '${psSingleQuote(key)}'; path = '${psSingleQuote(d)}' }`;
    })
    .join(', ');

  return `
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$maxEntries = ${maxEntries}
$results = @{}

function Test-IsReparsePoint([System.IO.FileSystemInfo]$item) {
  return (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
}

$targets = @(${safeTargets})
foreach ($t in $targets) {
  $dirPath = [string]$t.path
  $key = [string]$t.key
  $bytes = [int64]0
  $itemCount = [int]0
  $skippedCount = [int]0
  $visited = [int]0
  $truncated = $false

  if ($dirPath -and (Test-Path -LiteralPath $dirPath)) {
    $rootInfo = Get-Item -LiteralPath $dirPath -Force -ErrorAction SilentlyContinue
    if ($rootInfo -and ($rootInfo -is [System.IO.DirectoryInfo]) -and -not (Test-IsReparsePoint $rootInfo)) {
      $stack = New-Object System.Collections.Generic.Stack[System.IO.DirectoryInfo]
      $stack.Push($rootInfo)
      while ($stack.Count -gt 0 -and $visited -lt $maxEntries) {
        $cur = $stack.Pop()
        $children = @()
        try {
          $children = $cur.GetFileSystemInfos()
        } catch {
          $skippedCount++
          continue
        }
        foreach ($child in $children) {
          if ($visited -ge $maxEntries) {
            $truncated = $true
            break
          }
          $visited++
          if (Test-IsReparsePoint $child) {
            $skippedCount++
            continue
          }
          if ($child -is [System.IO.DirectoryInfo]) {
            $stack.Push($child)
          } else {
            $bytes += [int64]$child.Length
            $itemCount++
          }
        }
      }
      if ($stack.Count -gt 0 -and $visited -ge $maxEntries) {
        $truncated = $true
      }
    }
  }

  $results[$key] = [PSCustomObject]@{
    bytes = $bytes
    itemCount = $itemCount
    skippedCount = $skippedCount
    truncated = $truncated
  }
}

$json = ([PSCustomObject]@{ results = $results }) | ConvertTo-Json -Depth 5 -Compress
[System.IO.File]::WriteAllText('${safeResultPath}', $json, $utf8NoBom)
exit 0
`;
}

// ---------------------------------------------------------------------------
// PowerShell Runners
// ---------------------------------------------------------------------------

/**
 * Runs a PowerShell script non-elevated via `-EncodedCommand` (UTF-16LE Base64)
 * and parses its JSON stdout.
 *
 * @param {string} script
 * @param {number} [timeoutMs=35000]
 * @returns {Promise<object>}
 */
function execPowerShellJson(script, timeoutMs = 35000) {
  return execPowerShellJsonShared(script, {
    timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    failMessage: 'Windows disk scan failed.',
    emptyMessage: 'Windows returned no disk information.',
    parseMessage: "Couldn't read the disk scan results from Windows.",
  });
}

/**
 * Empties the current user's Recycle Bin via PowerShell `Clear-RecycleBin -Force`.
 *
 * @returns {Promise<{ success: boolean, error?: string }>}
 */
function clearRecycleBinWindows() {
  return new Promise((resolve) => {
    const script = `Clear-RecycleBin -Force -ErrorAction Stop`;
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 30000 },
      (error, _stdout, stderr) => {
        if (error) {
          resolve({
            success: false,
            error: (stderr || error.message || "Couldn't empty the Recycle Bin.").trim(),
          });
          return;
        }
        resolve({ success: true });
      }
    );
  });
}

// ---------------------------------------------------------------------------
// Live Read-Only Disk Scan (`scan-disk-usage`)
// ---------------------------------------------------------------------------

/**
 * Executes a full read-only disk usage and reclaimable storage scan across
 * logical volumes and all 8 allowlisted cleanup categories.
 *
 * When `opts.includeAdminFolders` is `true` and one or more allowlisted system
 * folders returned access denied, invokes a single strictly read-only elevated
 * PowerShell measurement pass (`buildElevatedMeasureScript`) via
 * `opts.runElevatedScript` to populate exact sizes for those locked folders.
 *
 * @param {{
 *   platform?: string,
 *   env?: NodeJS.ProcessEnv,
 *   sdioDriversDir?: string | null,
 *   overridePaths?: Partial<Record<string, string[]>>,
 *   includeAdminFolders?: boolean,
 *   execPowerShell?: (script: string) => Promise<object>,
 *   runElevatedScript?: (scriptPath: string) => Promise<{ error: Error | null, stderr: string, canceled: boolean }>
 * }} [opts]
 * @returns {Promise<object>} {@link DiskScanPayload}
 */
async function scanDiskUsage(opts = {}) {
  const startedAt = Date.now();
  const scannedAt = new Date(startedAt).toISOString();
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;

  if (platform !== 'win32') {
    return {
      scannedAt,
      status: 'unavailable',
      volumes: [],
      categories: [],
      totalReclaimableBytes: 0,
      warnings: ['Disk Cleanup only works in the PatchBay Windows desktop app.'],
      error: 'UNSUPPORTED_PLATFORM',
    };
  }

  const runPs =
    typeof opts.execPowerShell === 'function' ? opts.execPowerShell : execPowerShellJson;
  const warnings = [];

  let rawPs = null;
  try {
    rawPs = await runPs(buildDiskScanPowerShellScript());
  } catch (err) {
    warnings.push(err?.message || "Couldn't read Windows drive and driver store details.");
  }

  if (rawPs && rawPs.warnings) {
    for (const w of toArray(rawPs.warnings)) {
      const text = String(w || '').trim();
      if (text) warnings.push(text);
    }
  }

  const sysDrive = (env.SystemDrive || 'C:').replace(/\\+$/, '');
  const volumes = rawPs ? parseDriveVolumes(rawPs.volumes, sysDrive) : [];

  const pathMap = resolveCategoryPaths({
    env,
    sdioDriversDir: opts.sdioDriversDir,
    overridePaths: opts.overridePaths,
  });

  // Helper to aggregate measurements asynchronously across one or more allowlisted folders.
  const measureDir =
    typeof opts.measureDir === 'function' ? opts.measureDir : measureDirectorySafeAsync;
  let totalFoldersChecked = 0;
  let totalFilesScanned = 0;
  let totalSkippedEntries = 0;
  const lockedSystemDirs = [];
  const seenLockedNorm = new Set();

  async function measureMultiple(dirs, measureOpts = {}) {
    let bytes = 0;
    let itemCount = 0;
    let accessDenied = false;
    const displayPaths = [];
    const items = [];
    const deniedDirs = [];
    let firstWarning = null;

    for (const dir of dirs) {
      totalFoldersChecked++;
      const m = await measureDir(dir, { env, ...measureOpts });
      if (m.exists) {
        displayPaths.push(m.canonicalPath || dir);
      } else {
        displayPaths.push(dir);
      }
      bytes += m.bytes;
      itemCount += m.itemCount;
      totalFilesScanned += m.itemCount;
      totalSkippedEntries += m.skippedCount;
      if (m.accessDenied) {
        accessDenied = true;
        deniedDirs.push(dir);
        const norm = normalizeComparePath(dir);
        if (norm && !seenLockedNorm.has(norm)) {
          seenLockedNorm.add(norm);
          lockedSystemDirs.push(dir);
        }
      }
      if (m.warning && !firstWarning) firstWarning = m.warning;
      if (m.items.length > 0) items.push(...m.items);
    }

    return { bytes, itemCount, accessDenied, deniedDirs, displayPaths, items, warning: firstWarning };
  }

  // 1. User Temp
  const userTempStats = await measureMultiple(pathMap.user_temp);
  const userTempCategory = {
    ...CATEGORY_DEFINITIONS.user_temp,
    reclaimableBytes: userTempStats.bytes,
    itemCount: userTempStats.itemCount,
    displayPaths: userTempStats.displayPaths,
    ...(userTempStats.warning ? { warning: userTempStats.warning } : {}),
  };

  // 2. Windows Temp
  const winTempStats = await measureMultiple(pathMap.windows_temp);
  const winTempCategory = {
    ...CATEGORY_DEFINITIONS.windows_temp,
    reclaimableBytes: winTempStats.bytes,
    itemCount: winTempStats.itemCount,
    displayPaths: winTempStats.displayPaths,
    ...(winTempStats.warning ? { warning: winTempStats.warning } : {}),
  };

  // 3. Stale Driver Store (`oemXX.inf` excluding active drivers)
  const activeInfs = rawPs ? toArray(rawPs.activeInfs) : [];
  const parsedEnumDrivers = rawPs ? parsePnputilEnumDrivers(rawPs.pnputilText || '') : [];
  const staleDriverItems =
    activeInfs.length > 0
      ? identifyStaleDrivers(parsedEnumDrivers, activeInfs, rawPs?.repoSizes || {})
      : [];
  const staleDriverBytes = staleDriverItems.reduce((sum, item) => sum + item.sizeBytes, 0);
  const staleDriverCategory = {
    ...CATEGORY_DEFINITIONS.stale_driver_store,
    reclaimableBytes: staleDriverBytes,
    itemCount: staleDriverItems.length,
    displayPaths: [path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'DriverStore', 'FileRepository')],
    items: staleDriverItems,
    ...(activeInfs.length === 0
      ? { warning: "Couldn't confirm active drivers, so old driver cleanup is paused for safety." }
      : {}),
  };

  // 4. SDIO Cached Driver Packs (`.7z` files only)
  const sdioStats = await measureMultiple(pathMap.sdio_cache, {
    fileFilter: (name) => RE_VALID_SDIO_PACK_NAME.test(name),
    collectItems: true,
  });
  const sdioItems = sdioStats.items
    .map((f) => ({
      id: f.name,
      label: f.name,
      detail: 'Downloaded driver pack',
      sizeBytes: f.sizeBytes,
      itemCount: 1,
      lastModified: new Date(f.mtimeMs).toISOString(),
    }))
    .sort((a, b) => b.sizeBytes - a.sizeBytes || a.label.localeCompare(b.label));
  const sdioCategory = {
    ...CATEGORY_DEFINITIONS.sdio_cache,
    reclaimableBytes: sdioStats.bytes,
    itemCount: sdioStats.itemCount,
    displayPaths: sdioStats.displayPaths,
    items: sdioItems,
    ...(pathMap.sdio_cache.length === 0
      ? { warning: 'Extra Driver Library is not set up on this PC yet.' }
      : sdioStats.warning
        ? { warning: sdioStats.warning }
        : {}),
  };

  // 5. Recycle Bin
  const rbBytes = Math.max(0, Math.round(Number(rawPs?.recycleBin?.bytes || 0) || 0));
  const rbCount = Math.max(0, Math.round(Number(rawPs?.recycleBin?.itemCount || 0) || 0));
  const rbWarning = rawPs?.recycleBin?.warning ? String(rawPs.recycleBin.warning) : undefined;
  const recycleBinCategory = {
    ...CATEGORY_DEFINITIONS.recycle_bin,
    reclaimableBytes: rbBytes,
    itemCount: rbCount,
    displayPaths: ['Windows Recycle Bin'],
    ...(rbWarning ? { warning: rbWarning } : {}),
  };

  // 6. Crash Reports & WER Dumps (user + system folders)
  const crashUserStats = await measureMultiple(pathMap.crash_dumps_wer_user);
  const crashSysStats = await measureMultiple(pathMap.crash_dumps_wer_system);
  const crashNeedsAdmin = crashSysStats.itemCount > 0 || crashSysStats.accessDenied;
  const crashCategory = {
    ...CATEGORY_DEFINITIONS.crash_dumps_wer,
    requiresElevation: crashNeedsAdmin,
    reclaimableBytes: crashUserStats.bytes + crashSysStats.bytes,
    itemCount: crashUserStats.itemCount + crashSysStats.itemCount,
    displayPaths: [...crashUserStats.displayPaths, ...crashSysStats.displayPaths],
    ...(crashSysStats.warning || crashUserStats.warning
      ? { warning: crashSysStats.warning || crashUserStats.warning }
      : {}),
  };

  // 7. Windows Update Download Cache
  const wuStats = await measureMultiple(pathMap.windows_update_cache);
  const wuCategory = {
    ...CATEGORY_DEFINITIONS.windows_update_cache,
    reclaimableBytes: wuStats.bytes,
    itemCount: wuStats.itemCount,
    displayPaths: wuStats.displayPaths,
    ...(wuStats.warning ? { warning: wuStats.warning } : {}),
  };

  // 8. GPU Shader Cache
  const gpuStats = await measureMultiple(pathMap.gpu_shader_cache);
  const gpuCategory = {
    ...CATEGORY_DEFINITIONS.gpu_shader_cache,
    reclaimableBytes: gpuStats.bytes,
    itemCount: gpuStats.itemCount,
    displayPaths: gpuStats.displayPaths,
    ...(gpuStats.warning ? { warning: gpuStats.warning } : {}),
  };

  const categories = [
    userTempCategory,
    winTempCategory,
    staleDriverCategory,
    sdioCategory,
    recycleBinCategory,
    crashCategory,
    wuCategory,
    gpuCategory,
  ];

  // Optional read-only elevated measurement pass for locked system folders
  // (`C:\Windows\Temp`, `C:\Windows\Minidump`, etc.) when explicitly requested.
  let adminScanUsed = false;
  let hasLockedFolders = lockedSystemDirs.length > 0;

  if (opts.includeAdminFolders && lockedSystemDirs.length > 0) {
    if (typeof opts.runElevatedScript !== 'function') {
      warnings.push("Couldn't request Windows administrator permission to inspect locked system folders.");
    } else {
      const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-measure-'));
      const scriptPath = path.join(jobDir, 'measure.ps1');
      const resultJsonPath = path.join(jobDir, 'measure.json');

      try {
        const script = buildElevatedMeasureScript({
          resultJsonPath,
          dirs: lockedSystemDirs,
          env,
        });
        fs.writeFileSync(scriptPath, script, 'utf8');
        const { error, stderr, canceled } = await opts.runElevatedScript(scriptPath);

        if (canceled) {
          warnings.push(
            'Windows administrator permission was canceled, so locked system folders were not inspected.'
          );
        } else if (fs.existsSync(resultJsonPath)) {
          const parsed = JSON.parse(fs.readFileSync(resultJsonPath, 'utf8'));
          const elevatedByKey = parsed?.results || {};
          adminScanUsed = true;
          hasLockedFolders = false;

          const applyElevatedStats = (category, statsObj) => {
            if (!statsObj.deniedDirs || statsObj.deniedDirs.length === 0) return;
            let addedBytes = 0;
            let addedItems = 0;
            let addedSkipped = 0;
            let anyTruncated = false;

            for (const dir of statsObj.deniedDirs) {
              const entry = elevatedByKey[normalizeComparePath(dir)];
              if (!entry) continue;
              addedBytes += Math.max(0, Number(entry.bytes) || 0);
              addedItems += Math.max(0, Number(entry.itemCount) || 0);
              addedSkipped += Math.max(0, Number(entry.skippedCount) || 0);
              if (entry.truncated) anyTruncated = true;
            }

            category.reclaimableBytes += addedBytes;
            category.itemCount += addedItems;
            totalFilesScanned += addedItems;
            totalSkippedEntries += addedSkipped;
            if (anyTruncated) {
              category.warning = `Stopped counting after ${DEFAULT_MAX_SCAN_ENTRIES.toLocaleString()} entries; actual size may be larger.`;
            } else {
              delete category.warning;
            }
          };

          applyElevatedStats(winTempCategory, winTempStats);
          applyElevatedStats(crashCategory, crashSysStats);
          applyElevatedStats(wuCategory, wuStats);
          if (crashCategory.itemCount > crashUserStats.itemCount) {
            crashCategory.requiresElevation = true;
          }
        } else {
          warnings.push(
            (stderr || error?.message || "Couldn't inspect locked system folders with administrator permission.").trim()
          );
        }
      } finally {
        try {
          fs.rmSync(jobDir, { recursive: true, force: true });
        } catch {
          // Ignore temp job cleanup errors.
        }
      }
    }
  }

  const totalReclaimableBytes = categories.reduce((sum, cat) => sum + cat.reclaimableBytes, 0);
  const hasAnyWarning = warnings.length > 0 || categories.some((c) => Boolean(c.warning));
  const scanStats = {
    durationMs: Math.max(0, Date.now() - startedAt),
    foldersChecked: totalFoldersChecked + 2, // + DriverStore + Recycle Bin
    filesScanned: totalFilesScanned + staleDriverItems.length + rbCount,
    skippedEntries: totalSkippedEntries,
  };

  return {
    scannedAt,
    status: rawPs === null && volumes.length === 0 ? 'partial' : hasAnyWarning ? 'partial' : 'ok',
    volumes,
    categories,
    totalReclaimableBytes,
    warnings,
    scanStats,
    hasLockedFolders,
    ...(adminScanUsed ? { adminScanUsed: true } : {}),
  };
}

// ---------------------------------------------------------------------------
// Safe Disk Cleanup Executor (`run-disk-cleanup`)
// ---------------------------------------------------------------------------

/**
 * Executes a preview (`dryRun: true`) or real allowlisted cleanup pass across
 * the requested categories.
 *
 * Security guarantees:
 *   - Ignores any raw filesystem path; only accepts allowlisted `CleanupCategoryId`s
 *   - Re-verifies `stale_driver_store` items against live active drivers right
 *     before removal and NEVER calls `pnputil /delete-driver /force`
 *   - Batches all elevated categories into a single UAC prompt
 *   - Emits streaming `DiskProgressEvent` updates via `opts.onProgress`
 *
 * @param {unknown} rawRequest
 * @param {{
 *   platform?: string,
 *   env?: NodeJS.ProcessEnv,
 *   sdioDriversDir?: string | null,
 *   overridePaths?: Partial<Record<string, string[]>>,
 *   execPowerShell?: (script: string) => Promise<object>,
 *   clearRecycleBin?: () => Promise<{ success: boolean, error?: string }>,
 *   runElevatedScript?: (scriptPath: string) => Promise<{ error: Error | null, stderr: string, canceled: boolean }>,
 *   onProgress?: (event: object) => void,
 *   unlinkFile?: (filePath: string) => void,
 *   removeDir?: (dirPath: string) => void
 * }} [opts]
 * @returns {Promise<object>} {@link DiskCleanupResult}
 */
async function runDiskCleanup(rawRequest, opts = {}) {
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const emit = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const sanitized = sanitizeCleanupRequest(rawRequest);
  const { categoryIds, specificItemIds, dryRun, rejectedCategoryIds } = sanitized;

  const logs = [];
  const log = (message) => {
    logs.push(message);
    emit({ type: 'log', message });
  };

  if (platform !== 'win32') {
    const msg = 'Disk Cleanup is only supported in the Windows desktop app.';
    return {
      success: false,
      dryRun,
      totalBytesFreed: 0,
      totalItemsRemoved: 0,
      totalSkippedLocked: 0,
      outcomes: [],
      logs: [msg],
      error: 'UNSUPPORTED_PLATFORM',
    };
  }

  if (rejectedCategoryIds.length > 0) {
    log(`Ignored unrecognized cleanup category: ${rejectedCategoryIds.join(', ')}.`);
  }

  if (categoryIds.length === 0) {
    const msg = 'No valid cleanup categories were selected.';
    emit({ type: 'complete', message: msg });
    return {
      success: false,
      dryRun,
      totalBytesFreed: 0,
      totalItemsRemoved: 0,
      totalSkippedLocked: 0,
      outcomes: [],
      logs: [...logs, msg],
      error: 'NO_VALID_CATEGORIES',
    };
  }

  const pathMap = resolveCategoryPaths({
    env,
    sdioDriversDir: opts.sdioDriversDir,
    overridePaths: opts.overridePaths,
  });

  const runPs =
    typeof opts.execPowerShell === 'function' ? opts.execPowerShell : execPowerShellJson;
  const clearRb =
    typeof opts.clearRecycleBin === 'function' ? opts.clearRecycleBin : clearRecycleBinWindows;

  const outcomesByCategory = new Map();

  // Lazily run read-only PowerShell snapshot only if stale_driver_store or recycle_bin is requested.
  let freshPsSnapshot = null;
  if (categoryIds.includes('stale_driver_store') || categoryIds.includes('recycle_bin')) {
    try {
      freshPsSnapshot = await runPs(buildDiskScanPowerShellScript());
    } catch (err) {
      log(
        `Warning: couldn't refresh Windows driver store / Recycle Bin details (${err?.message || 'unknown error'}).`
      );
    }
  }

  // Helper to run cleanDirectorySafe across multiple allowlisted folders.
  function cleanMultiple(dirs, cleanOpts = {}) {
    let bytesFreed = 0;
    let itemsRemoved = 0;
    let skippedLocked = 0;
    for (const dir of dirs) {
      const r = cleanDirectorySafe(dir, {
        dryRun,
        env,
        unlinkFile: opts.unlinkFile,
        removeDir: opts.removeDir,
        ...cleanOpts,
      });
      bytesFreed += r.bytesFreed;
      itemsRemoved += r.itemsRemoved;
      skippedLocked += r.skippedLocked;
      if (r.warning) log(r.warning);
    }
    return { bytesFreed, itemsRemoved, skippedLocked };
  }

  // Resolve verified stale driver items (strictly re-checked against active drivers).
  let verifiedStaleDrivers = [];
  if (categoryIds.includes('stale_driver_store')) {
    const activeInfs = freshPsSnapshot ? toArray(freshPsSnapshot.activeInfs) : [];
    const enumDrivers = freshPsSnapshot
      ? parsePnputilEnumDrivers(freshPsSnapshot.pnputilText || '')
      : [];
    const allStale =
      activeInfs.length > 0
        ? identifyStaleDrivers(enumDrivers, activeInfs, freshPsSnapshot?.repoSizes || {})
        : [];

    if (Array.isArray(specificItemIds.stale_driver_store)) {
      const allowedSet = new Set(specificItemIds.stale_driver_store);
      verifiedStaleDrivers = allStale.filter((item) => allowedSet.has(item.publishedInfName));
    } else {
      verifiedStaleDrivers = allStale;
    }
  }

  // -------------------------------------------------------------------------
  // Step 1: Execute Dry-Run OR Non-Elevated Categories
  // -------------------------------------------------------------------------

  const elevatedPlan = {
    windowsTempDirs: [],
    crashSystemDirs: [],
    windowsUpdateDirs: [],
    staleDriverItems: [],
  };
  let crashUserPartialOutcome = null;

  for (const catId of categoryIds) {
    const def = CATEGORY_DEFINITIONS[catId];
    emit({
      type: 'category',
      categoryId: catId,
      status: 'running',
      message: dryRun ? `Previewing ${def.title}...` : `Cleaning ${def.title}...`,
    });

    if (catId === 'user_temp') {
      const res = cleanMultiple(pathMap.user_temp);
      const status = res.skippedLocked > 0 ? 'partial' : 'done';
      const message = dryRun
        ? `Preview: ${res.itemsRemoved} temporary file(s) ready to remove.`
        : res.skippedLocked > 0
          ? `Removed ${res.itemsRemoved} file(s); skipped ${res.skippedLocked} file(s) currently in use.`
          : `Removed ${res.itemsRemoved} temporary file(s).`;
      outcomesByCategory.set(catId, { categoryId: catId, status, ...res, message });
      log(`${def.title}: ${message}`);
      emit({ type: 'category', categoryId: catId, status, message });
      continue;
    }

    if (catId === 'gpu_shader_cache') {
      const res = cleanMultiple(pathMap.gpu_shader_cache);
      const status = res.skippedLocked > 0 ? 'partial' : 'done';
      const message = dryRun
        ? `Preview: ${res.itemsRemoved} graphics cache file(s) ready to remove.`
        : res.skippedLocked > 0
          ? `Removed ${res.itemsRemoved} graphics cache file(s); skipped ${res.skippedLocked} in use.`
          : `Removed ${res.itemsRemoved} graphics cache file(s).`;
      outcomesByCategory.set(catId, { categoryId: catId, status, ...res, message });
      log(`${def.title}: ${message}`);
      emit({ type: 'category', categoryId: catId, status, message });
      continue;
    }

    if (catId === 'sdio_cache') {
      const requestedPacks = Array.isArray(specificItemIds.sdio_cache)
        ? new Set(specificItemIds.sdio_cache.map((p) => p.toLowerCase()))
        : null;
      const res = cleanMultiple(pathMap.sdio_cache, {
        fileFilter: (name) => {
          if (!RE_VALID_SDIO_PACK_NAME.test(name)) return false;
          if (requestedPacks) return requestedPacks.has(name.toLowerCase());
          return true;
        },
        removeEmptySubdirs: false,
      });
      const status = res.skippedLocked > 0 ? 'partial' : 'done';
      const message = dryRun
        ? `Preview: ${res.itemsRemoved} driver pack(s) ready to remove.`
        : res.skippedLocked > 0
          ? `Removed ${res.itemsRemoved} driver pack(s); skipped ${res.skippedLocked} currently in use.`
          : `Removed ${res.itemsRemoved} downloaded driver pack(s).`;
      outcomesByCategory.set(catId, { categoryId: catId, status, ...res, message });
      log(`${def.title}: ${message}`);
      emit({ type: 'category', categoryId: catId, status, message });
      continue;
    }

    if (catId === 'recycle_bin') {
      const rbBytes = Math.max(0, Math.round(Number(freshPsSnapshot?.recycleBin?.bytes || 0) || 0));
      const rbCount = Math.max(
        0,
        Math.round(Number(freshPsSnapshot?.recycleBin?.itemCount || 0) || 0)
      );
      if (dryRun) {
        const message = `Preview: ${rbCount} item(s) in the Recycle Bin would be permanently deleted.`;
        outcomesByCategory.set(catId, {
          categoryId: catId,
          status: 'done',
          bytesFreed: rbBytes,
          itemsRemoved: rbCount,
          skippedLocked: 0,
          message,
        });
        log(`${def.title}: ${message}`);
        emit({ type: 'category', categoryId: catId, status: 'done', message });
      } else if (rbCount === 0 && rbBytes === 0) {
        const message = 'Recycle Bin is already empty.';
        outcomesByCategory.set(catId, {
          categoryId: catId,
          status: 'done',
          bytesFreed: 0,
          itemsRemoved: 0,
          skippedLocked: 0,
          message,
        });
        log(`${def.title}: ${message}`);
        emit({ type: 'category', categoryId: catId, status: 'done', message });
      } else {
        const rbRes = await clearRb();
        const status = rbRes.success ? 'done' : 'failed';
        const message = rbRes.success
          ? `Emptied ${rbCount} item(s) from the Recycle Bin.`
          : rbRes.error || "Couldn't empty the Recycle Bin.";
        outcomesByCategory.set(catId, {
          categoryId: catId,
          status,
          bytesFreed: rbRes.success ? rbBytes : 0,
          itemsRemoved: rbRes.success ? rbCount : 0,
          skippedLocked: 0,
          message,
        });
        log(`${def.title}: ${message}`);
        emit({ type: 'category', categoryId: catId, status, message });
      }
      continue;
    }

    if (catId === 'crash_dumps_wer') {
      const userRes = cleanMultiple(pathMap.crash_dumps_wer_user);
      if (dryRun) {
        const sysRes = cleanMultiple(pathMap.crash_dumps_wer_system);
        const totalRemoved = userRes.itemsRemoved + sysRes.itemsRemoved;
        const totalBytes = userRes.bytesFreed + sysRes.bytesFreed;
        const message = `Preview: ${totalRemoved} crash report file(s) ready to remove.`;
        outcomesByCategory.set(catId, {
          categoryId: catId,
          status: 'done',
          bytesFreed: totalBytes,
          itemsRemoved: totalRemoved,
          skippedLocked: userRes.skippedLocked + sysRes.skippedLocked,
          message,
        });
        log(`${def.title}: ${message}`);
        emit({ type: 'category', categoryId: catId, status: 'done', message });
      } else {
        crashUserPartialOutcome = userRes;
        // Only escalate to UAC for system crash folders if they actually exist & have items or require admin.
        const sysExists = pathMap.crash_dumps_wer_system.filter((dir) => {
          const check = resolveSafeCleanupRoot(dir, env);
          if (check.reason === 'access_denied') return true;
          if (!check.ok) return false;
          const m = measureDirectorySafe(dir, { env });
          return m.itemCount > 0 || m.accessDenied;
        });
        if (sysExists.length > 0) {
          elevatedPlan.crashSystemDirs.push(...sysExists);
        } else {
          const status = userRes.skippedLocked > 0 ? 'partial' : 'done';
          const message = `Removed ${userRes.itemsRemoved} crash report file(s).`;
          outcomesByCategory.set(catId, { categoryId: catId, status, ...userRes, message });
          log(`${def.title}: ${message}`);
          emit({ type: 'category', categoryId: catId, status, message });
        }
      }
      continue;
    }

    if (catId === 'windows_temp') {
      if (dryRun) {
        const res = cleanMultiple(pathMap.windows_temp);
        const message = `Preview: ${res.itemsRemoved} Windows temporary file(s) ready to remove (requires administrator permission).`;
        outcomesByCategory.set(catId, {
          categoryId: catId,
          status: 'done',
          ...res,
          message,
        });
        log(`${def.title}: ${message}`);
        emit({ type: 'category', categoryId: catId, status: 'done', message });
      } else {
        elevatedPlan.windowsTempDirs.push(...pathMap.windows_temp);
      }
      continue;
    }

    if (catId === 'windows_update_cache') {
      if (dryRun) {
        const res = cleanMultiple(pathMap.windows_update_cache);
        const message = `Preview: ${res.itemsRemoved} cached Windows Update file(s) ready to clear (requires administrator permission).`;
        outcomesByCategory.set(catId, {
          categoryId: catId,
          status: 'done',
          ...res,
          message,
        });
        log(`${def.title}: ${message}`);
        emit({ type: 'category', categoryId: catId, status: 'done', message });
      } else {
        elevatedPlan.windowsUpdateDirs.push(...pathMap.windows_update_cache);
      }
      continue;
    }

    if (catId === 'stale_driver_store') {
      const totalStaleBytes = verifiedStaleDrivers.reduce((sum, item) => sum + item.sizeBytes, 0);
      if (dryRun) {
        const message =
          verifiedStaleDrivers.length > 0
            ? `Preview: ${verifiedStaleDrivers.length} old unused driver package(s) ready to remove (active drivers protected).`
            : 'No unused third-party driver packages found to remove.';
        outcomesByCategory.set(catId, {
          categoryId: catId,
          status: 'done',
          bytesFreed: totalStaleBytes,
          itemsRemoved: verifiedStaleDrivers.length,
          skippedLocked: 0,
          message,
        });
        log(`${def.title}: ${message}`);
        emit({ type: 'category', categoryId: catId, status: 'done', message });
      } else if (verifiedStaleDrivers.length === 0) {
        const message = 'No unused third-party driver packages were eligible for safe removal.';
        outcomesByCategory.set(catId, {
          categoryId: catId,
          status: 'skipped',
          bytesFreed: 0,
          itemsRemoved: 0,
          skippedLocked: 0,
          message,
        });
        log(`${def.title}: ${message}`);
        emit({ type: 'category', categoryId: catId, status: 'skipped', message });
      } else {
        elevatedPlan.staleDriverItems.push(...verifiedStaleDrivers);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Step 2: Single-UAC Elevated Batch (only when !dryRun and needed)
  // -------------------------------------------------------------------------

  const needsElevation =
    !dryRun &&
    (elevatedPlan.windowsTempDirs.length > 0 ||
      elevatedPlan.crashSystemDirs.length > 0 ||
      elevatedPlan.windowsUpdateDirs.length > 0 ||
      elevatedPlan.staleDriverItems.length > 0);

  let canceledByUser = false;

  if (needsElevation) {
    const pendingElevatedIds = [];
    if (elevatedPlan.windowsTempDirs.length > 0) pendingElevatedIds.push('windows_temp');
    if (elevatedPlan.crashSystemDirs.length > 0) pendingElevatedIds.push('crash_dumps_wer');
    if (elevatedPlan.windowsUpdateDirs.length > 0) pendingElevatedIds.push('windows_update_cache');
    if (elevatedPlan.staleDriverItems.length > 0) pendingElevatedIds.push('stale_driver_store');

    if (typeof opts.runElevatedScript !== 'function') {
      const errMsg = "Couldn't request Windows administrator permission for system cleanup.";
      log(errMsg);
      for (const catId of pendingElevatedIds) {
        outcomesByCategory.set(catId, {
          categoryId: catId,
          status: 'failed',
          bytesFreed: 0,
          itemsRemoved: 0,
          skippedLocked: 0,
          message: errMsg,
        });
        emit({ type: 'category', categoryId: catId, status: 'failed', message: errMsg });
      }
    } else {
      const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-disk-'));
      const scriptPath = path.join(jobDir, 'cleanup.ps1');
      const resultJsonPath = path.join(jobDir, 'result.json');

      try {
        const script = buildElevatedCleanupScript({
          resultJsonPath,
          env,
          ...elevatedPlan,
        });
        fs.writeFileSync(scriptPath, script, 'utf8');
        log('Requesting Windows administrator permission for system cleanup...');
        const { error, stderr, canceled } = await opts.runElevatedScript(scriptPath);

        if (canceled) {
          canceledByUser = true;
          const cancelMsg =
            'Windows administrator permission was canceled, so system folders were not modified.';
          log(cancelMsg);
          for (const catId of pendingElevatedIds) {
            if (catId === 'crash_dumps_wer' && crashUserPartialOutcome) {
              outcomesByCategory.set(catId, {
                categoryId: catId,
                status: crashUserPartialOutcome.itemsRemoved > 0 ? 'partial' : 'skipped',
                ...crashUserPartialOutcome,
                message:
                  crashUserPartialOutcome.itemsRemoved > 0
                    ? `Removed ${crashUserPartialOutcome.itemsRemoved} user crash file(s); system crash reports were skipped because permission was canceled.`
                    : cancelMsg,
              });
            } else {
              outcomesByCategory.set(catId, {
                categoryId: catId,
                status: 'skipped',
                bytesFreed: 0,
                itemsRemoved: 0,
                skippedLocked: 0,
                message: cancelMsg,
              });
            }
            emit({ type: 'category', categoryId: catId, status: 'partial', message: cancelMsg });
          }
        } else if (fs.existsSync(resultJsonPath)) {
          const parsed = JSON.parse(fs.readFileSync(resultJsonPath, 'utf8'));
          const psOutcomes = parsed?.outcomes || {};
          for (const line of toArray(parsed?.logs)) {
            if (line) log(String(line));
          }

          if (psOutcomes.windows_temp) {
            const o = psOutcomes.windows_temp;
            outcomesByCategory.set('windows_temp', {
              categoryId: 'windows_temp',
              status: o.status || 'done',
              bytesFreed: Math.max(0, Number(o.bytesFreed) || 0),
              itemsRemoved: Math.max(0, Number(o.itemsRemoved) || 0),
              skippedLocked: Math.max(0, Number(o.skippedLocked) || 0),
              message: String(o.message || 'Cleaned Windows temporary files.'),
            });
            emit({
              type: 'category',
              categoryId: 'windows_temp',
              status: o.status || 'done',
              message: String(o.message || 'Cleaned Windows temporary files.'),
            });
          }

          if (elevatedPlan.crashSystemDirs.length > 0) {
            const sysOut = psOutcomes.crash_dumps_wer_system || {
              bytesFreed: 0,
              itemsRemoved: 0,
              skippedLocked: 0,
              status: 'done',
            };
            const base = crashUserPartialOutcome || {
              bytesFreed: 0,
              itemsRemoved: 0,
              skippedLocked: 0,
            };
            const mergedBytes = base.bytesFreed + Math.max(0, Number(sysOut.bytesFreed) || 0);
            const mergedItems = base.itemsRemoved + Math.max(0, Number(sysOut.itemsRemoved) || 0);
            const mergedLocked =
              base.skippedLocked + Math.max(0, Number(sysOut.skippedLocked) || 0);
            const status = mergedLocked > 0 ? 'partial' : 'done';
            const message =
              mergedLocked > 0
                ? `Removed ${mergedItems} crash report file(s); skipped ${mergedLocked} in use.`
                : `Removed ${mergedItems} crash report file(s).`;
            outcomesByCategory.set('crash_dumps_wer', {
              categoryId: 'crash_dumps_wer',
              status,
              bytesFreed: mergedBytes,
              itemsRemoved: mergedItems,
              skippedLocked: mergedLocked,
              message,
            });
            emit({ type: 'category', categoryId: 'crash_dumps_wer', status, message });
          }

          if (psOutcomes.windows_update_cache) {
            const o = psOutcomes.windows_update_cache;
            outcomesByCategory.set('windows_update_cache', {
              categoryId: 'windows_update_cache',
              status: o.status || 'done',
              bytesFreed: Math.max(0, Number(o.bytesFreed) || 0),
              itemsRemoved: Math.max(0, Number(o.itemsRemoved) || 0),
              skippedLocked: Math.max(0, Number(o.skippedLocked) || 0),
              message: String(o.message || 'Cleared Windows Update download cache.'),
            });
            emit({
              type: 'category',
              categoryId: 'windows_update_cache',
              status: o.status || 'done',
              message: String(o.message || 'Cleared Windows Update download cache.'),
            });
          }

          if (psOutcomes.stale_driver_store) {
            const o = psOutcomes.stale_driver_store;
            outcomesByCategory.set('stale_driver_store', {
              categoryId: 'stale_driver_store',
              status: o.status || 'done',
              bytesFreed: Math.max(0, Number(o.bytesFreed) || 0),
              itemsRemoved: Math.max(0, Number(o.itemsRemoved) || 0),
              skippedLocked: Math.max(0, Number(o.skippedLocked) || 0),
              message: String(o.message || 'Cleaned old unused driver packages.'),
            });
            emit({
              type: 'category',
              categoryId: 'stale_driver_store',
              status: o.status || 'done',
              message: String(o.message || 'Cleaned old unused driver packages.'),
            });
          }
        } else {
          const errMsg =
            (stderr || error?.message || "System cleanup didn't finish properly.").trim();
          log(errMsg);
          for (const catId of pendingElevatedIds) {
            outcomesByCategory.set(catId, {
              categoryId: catId,
              status: 'failed',
              bytesFreed: 0,
              itemsRemoved: 0,
              skippedLocked: 0,
              message: errMsg,
            });
            emit({ type: 'category', categoryId: catId, status: 'failed', message: errMsg });
          }
        }
      } finally {
        try {
          fs.rmSync(jobDir, { recursive: true, force: true });
        } catch {
          // Ignore temp job folder cleanup failure.
        }
      }
    }
  }

  // Assemble ordered outcomes matching requested categories.
  const outcomes = categoryIds
    .map((id) => outcomesByCategory.get(id))
    .filter(Boolean);

  const totalBytesFreed = outcomes.reduce((sum, o) => sum + o.bytesFreed, 0);
  const totalItemsRemoved = outcomes.reduce((sum, o) => sum + o.itemsRemoved, 0);
  const totalSkippedLocked = outcomes.reduce((sum, o) => sum + o.skippedLocked, 0);

  const hasFailure = outcomes.some((o) => o.status === 'failed');
  const allSkipped = outcomes.length > 0 && outcomes.every((o) => o.status === 'skipped');
  const success = !hasFailure && !(canceledByUser && allSkipped);

  const summaryMsg = dryRun
    ? `Preview complete: ${totalItemsRemoved} item(s) eligible across ${outcomes.length} category(s).`
    : canceledByUser && allSkipped
      ? 'Cleanup was canceled at the Windows administrator prompt.'
      : `Cleanup complete: removed ${totalItemsRemoved} item(s)${totalSkippedLocked > 0 ? ` (${totalSkippedLocked} in use were safely skipped)` : ''}.`;

  emit({ type: 'complete', message: summaryMsg });

  return {
    success,
    dryRun,
    ...(canceledByUser ? { canceledByUser: true } : {}),
    totalBytesFreed,
    totalItemsRemoved,
    totalSkippedLocked,
    outcomes,
    logs,
    ...(!success && canceledByUser ? { error: 'UAC_CANCELED' } : {}),
    ...(!success && hasFailure ? { error: 'CLEANUP_PARTIAL_FAILURE' } : {}),
  };
}

module.exports = {
  ALLOWLISTED_CATEGORY_IDS,
  CATEGORY_DEFINITIONS,
  normalizeComparePath,
  hasUnsafePathSyntax,
  isPathStrictlyInsideRoot,
  isProtectedPath,
  resolveSafeCleanupRoot,
  validatePublishedInfName,
  validateSdioPackFilename,
  sanitizeCleanupRequest,
  resolveCategoryPaths,
  measureDirectorySafe,
  measureDirectorySafeAsync,
  cleanDirectorySafe,
  clampAnalyzeDepth,
  analyzeFolderUsage,
  analyzeFolderUsageAsync,
  normalizeDriveLetter,
  classifyDriveMediaType,
  parseDriveVolumes,
  parsePnputilEnumDrivers,
  identifyStaleDrivers,
  buildDiskScanPowerShellScript,
  buildElevatedMeasureScript,
  buildElevatedCleanupScript,
  scanDiskUsage,
  runDiskCleanup,
};
