/**
 * @fileoverview Section 4 Core Engine: Installed Apps Manager.
 *
 * Implements offline Windows application discovery, layered plain-English
 * explanations, sequential official uninstallation, and previewed allowlisted
 * leftover file cleanup:
 *   1. Read-only discovery across three Windows sources:
 *        - Win32 / MSI Uninstall registry keys (HKLM 64-bit, WOW6432Node, HKCU)
 *          with best-effort PE `FileDescription` metadata extraction
 *        - Microsoft Store AppX packages (`Get-AppxPackage`)
 *        - `winget list` ID reconciliation (optional, graceful fallback if absent)
 *   2. Offline 3-layer classification via `electron/appKnowledgeBase.cjs`.
 *   3. Strictly ID-only IPC security boundary:
 *        - The renderer NEVER sends raw uninstall commands or raw delete paths.
 *        - `cachedAppsById` and `cachedLeftoversById` live exclusively inside
 *          this module in the main process.
 *   4. Sequential uninstall mutex & protected-app gate:
 *        - Processes queued `appIds` strictly one-by-one (no Windows Installer
 *          mutex collisions).
 *        - Refuses `system_critical` apps unless `allowProtectedOverride: true`.
 *        - Optional Windows System Restore checkpoint before uninstalling.
 *   5. Allowlisted leftover scanner & cleaner:
 *        - Inspects only app-scoped folders (`install_dir`, `%LOCALAPPDATA%\<App>`,
 *          `%APPDATA%\<App>`, `%PROGRAMDATA%\<App>`, dead Start Menu `.lnk`s).
 *        - Blocks drive roots, `C:\Windows`, top-level `Program Files`, shared
 *          vendor roots (`Microsoft`, `Google`, `Adobe`, etc.), symlinks/reparse
 *          points, `..` traversal, UNC paths, and any folder still referenced by
 *          another installed app's `installLocation`.
 *        - Reports locked files honestly under `skippedLocked`.
 *
 * All pure parsing, deduplication, uninstall planning, and path-safety helpers
 * are exported so `tests/core/appManager.test.ts` and
 * `tests/core/powershellSyntax.test.ts` can verify them completely offline.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { classifyAndExplainApp } = require('./appKnowledgeBase.cjs');
const {
  normalizeComparePath,
  hasUnsafePathSyntax: hasUnsafePathPattern,
  execPowerShellEncoded,
} = require('./utils.cjs');

// ---------------------------------------------------------------------------
// Constants & Protected Path Lists
// ---------------------------------------------------------------------------

const RE_GUID = /\{[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}/;
const RE_SAFE_WINGET_ID = /^[A-Za-z0-9][A-Za-z0-9._\-+]{1,127}$/;
const RE_SAFE_APPX_FULL_NAME = /^[A-Za-z0-9._\-+]{3,200}$/;
const RE_DRIVE_ROOT = /^[a-zA-Z]:\\?$/;

/**
 * Shared vendor root directory names under `%LOCALAPPDATA%`, `%APPDATA%`, or
 * `%PROGRAMDATA%` that MUST NEVER be flagged or deleted as a single app's
 * leftover directory because multiple products from the same vendor share them.
 */
const PROTECTED_SHARED_VENDOR_DIRS = new Set([
  'microsoft',
  'windows',
  'windowsapps',
  'packages',
  'temp',
  'google',
  'adobe',
  'apple',
  'apple computer',
  'nvidia',
  'nvidia corporation',
  'amd',
  'ati',
  'intel',
  'realtek',
  'common files',
  'package cache',
  'mozilla',
  'jetbrains',
  'valve',
  'steam',
  'epic',
  'epicgames',
  'electronic arts',
  'ubisoft',
  'blizzard entertainment',
  'battle.net',
  'logitech',
  'logishrd',
  'razer',
  'corsair',
  'asus',
  'msi',
  'dell',
  'hp',
  'hewlett-packard',
  'lenovo',
  'acer',
  'oracle',
  'java',
  'python',
  'npm',
  'npm-cache',
  'yarn',
  'pnpm',
  'programs',
  'start menu',
  'desktop',
  'documents',
  'downloads',
  'pictures',
  'videos',
  'music',
  'appdata',
]);

const MAX_LEFTOVER_WALK_ENTRIES = 100000;
const MAX_CACHED_LEFTOVERS = 250;
const LEFTOVER_CACHE_TTL_MS = 60 * 60 * 1000; // 60 minutes

// ---------------------------------------------------------------------------
// Server-Side In-Memory Snapshot Cache & Sequential Mutex
// ---------------------------------------------------------------------------

/** @type {Map<string, object>} Private server-side app records keyed by opaque `app_*` ID. */
const cachedAppsById = new Map();

/** @type {Map<string, object>} Private server-side leftover records keyed by opaque `lft_*` ID. */
const cachedLeftoversById = new Map();

/** @type {string[]} Normalized install locations of ALL discovered apps (including hidden protected ones). */
let cachedAllInstallLocations = [];

/** Module-level mutex preventing concurrent uninstall runs (avoids MSI mutex collisions). */
let uninstallInProgress = false;

/**
 * Evicts expired or excess entries from `cachedLeftoversById` so dismissed or
 * failed leftover records never accumulate unboundedly over a long session.
 */
function pruneLeftoversCache(nowMs = Date.now()) {
  for (const [id, entry] of cachedLeftoversById.entries()) {
    if (typeof entry?.cachedAt === 'number' && nowMs - entry.cachedAt > LEFTOVER_CACHE_TTL_MS) {
      cachedLeftoversById.delete(id);
    }
  }
  while (cachedLeftoversById.size > MAX_CACHED_LEFTOVERS) {
    const oldestKey = cachedLeftoversById.keys().next().value;
    if (oldestKey === undefined) break;
    cachedLeftoversById.delete(oldestKey);
  }
}

// ---------------------------------------------------------------------------
// Normalization & ID Helpers
// ---------------------------------------------------------------------------

/**
 * Generates a deterministic, opaque server-side identifier using SHA-256.
 *
 * @param {'app' | 'lft'} prefix
 * @param {string} seed
 * @returns {string}
 */
function createOpaqueId(prefix, seed) {
  const digest = crypto.createHash('sha256').update(String(seed)).digest('hex').slice(0, 16);
  return `${prefix}_${digest}`;
}

/**
 * Normalizes an application display name for deduplication and Winget matching.
 *
 * @param {string} name
 * @returns {string}
 */
function normalizeAppNameKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\((x64|x86|64-bit|32-bit|en-us|user|machine)\)/gi, '')
    .replace(/\b(x64|x86|64-bit|32-bit)\b/gi, '')
    .replace(/\bv?\d+(\.\d+){1,3}\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Formats Windows Registry `InstallDate` (`YYYYMMDD` or ISO) into `YYYY-MM-DD`.
 *
 * @param {unknown} rawDate
 * @returns {string | undefined}
 */
function formatInstallDate(rawDate) {
  if (!rawDate || typeof rawDate !== 'string') return undefined;
  const trimmed = rawDate.trim();
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  if (compact) {
    return `${compact[1]}-${compact[2]}-${compact[3]}`;
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (iso) {
    return `${iso[1]}-${iso[2]}-${iso[3]}`;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    const d = new Date(parsed);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    if (yyyy >= 1995 && yyyy <= 2100) {
      return `${yyyy}-${mm}-${dd}`;
    }
  }
  return undefined;
}

/**
 * Humanizes a raw Store AppX package identifier (e.g., `Microsoft.WindowsCalculator`)
 * when the manifest does not supply a plain DisplayName.
 *
 * @param {string} packageName
 * @returns {string}
 */
function humanizeAppxName(packageName) {
  const raw = String(packageName || '').trim();
  if (!raw) return 'Store App';
  const parts = raw.split('.');
  const tail = parts.length > 1 ? parts.slice(1).join(' ') : raw;
  const spaced = tail
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return spaced || raw;
}

/**
 * Cleans an AppX `Publisher` X.500 string (`CN=Microsoft Corporation, O=...`)
 * into a human-readable publisher name.
 *
 * @param {unknown} rawPublisher
 * @returns {string}
 */
function cleanPublisherName(rawPublisher) {
  if (!rawPublisher || typeof rawPublisher !== 'string') return 'Unknown Publisher';
  const trimmed = rawPublisher.trim();
  if (!trimmed) return 'Unknown Publisher';
  const cnMatch = /CN=([^,]+)/i.exec(trimmed);
  const cleaned = (cnMatch ? cnMatch[1] : trimmed).replace(/^"+|"+$/g, '').trim();
  return cleaned || 'Unknown Publisher';
}

// ---------------------------------------------------------------------------
// Winget Output Parser & Deduplication / Reconciliation
// ---------------------------------------------------------------------------

/**
 * Parses `winget list` tabular stdout into structured `{ name, id, version, source }`
 * records. Tolerates progress spinner lines (`\r`, `-`, `\`, `|`, `/`) and missing
 * optional columns.
 *
 * @param {string} rawOutput
 * @returns {Array<{ name: string, id: string, version: string, source: string }>}
 */
function parseWingetListOutput(rawOutput) {
  if (!rawOutput || typeof rawOutput !== 'string') return [];

  // Normalize carriage-return spinner frames into clean lines.
  const lines = rawOutput
    .split(/\r?\n/)
    .map((line) => {
      const parts = line.split('\r');
      return parts[parts.length - 1];
    })
    .filter((line) => line.trim().length > 0);

  let headerIdx = -1;
  for (let i = 0; i < lines.length - 1; i++) {
    if (/\bName\b/.test(lines[i]) && /\bId\b/.test(lines[i]) && /^-{10,}/.test(lines[i + 1].trim())) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) return [];

  const header = lines[headerIdx];
  const idIdx = header.indexOf('Id');
  const versionIdx = header.indexOf('Version');
  const availableIdx = header.indexOf('Available');
  const sourceIdx = header.indexOf('Source');
  if (idIdx < 0 || versionIdx < 0) return [];

  const results = [];
  for (let i = headerIdx + 2; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /^\d+\s+upgrades?\s+available/i.test(line.trim())) continue;

    // Slice by header column offsets first; fall back to multi-space split if
    // multibyte Unicode characters shifted the column offsets.
    let name = line.slice(0, idIdx).trim();
    let id = line.slice(idIdx, versionIdx).trim();
    const versionEnd = availableIdx > versionIdx ? availableIdx : sourceIdx > versionIdx ? sourceIdx : line.length;
    let version = line.slice(versionIdx, versionEnd).trim();
    let source = sourceIdx > 0 ? line.slice(sourceIdx).trim() : '';

    if (!id || /\s/.test(id)) {
      const cols = line.trim().split(/\s{2,}/);
      if (cols.length >= 3) {
        name = cols[0].trim();
        id = cols[1].trim();
        version = cols[2].trim();
        source = cols.length >= 4 ? cols[cols.length - 1].trim() : '';
      }
    }

    if (!name || !id) continue;
    results.push({ name, id, version, source });
  }

  return results;
}

/**
 * Extracts a `{GUID}` MSI ProductCode from a registry key name or uninstall string.
 *
 * @param {string | undefined} keyName
 * @param {string | undefined} uninstallString
 * @returns {string | undefined}
 */
function extractMsiProductCode(keyName, uninstallString) {
  const fromKey = RE_GUID.exec(String(keyName || ''));
  if (fromKey) return fromKey[0].toUpperCase();
  const cmd = String(uninstallString || '');
  if (/msiexec/i.test(cmd)) {
    const fromCmd = RE_GUID.exec(cmd);
    if (fromCmd) return fromCmd[0].toUpperCase();
  }
  return undefined;
}

/**
 * Parses a Windows `UninstallString` / `QuietUninstallString` into an executable
 * path and argument string without invoking a shell interpreter.
 *
 * @param {string | undefined} rawCommand
 * @returns {{ exePath: string, args: string } | null}
 */
function parseUninstallCommandLine(rawCommand) {
  if (!rawCommand || typeof rawCommand !== 'string') return null;
  const trimmed = rawCommand.trim();
  if (!trimmed || trimmed.length > 1024) return null;

  let exePath = '';
  let args = '';

  if (trimmed.startsWith('"')) {
    const endQuote = trimmed.indexOf('"', 1);
    if (endQuote <= 1) return null;
    exePath = trimmed.slice(1, endQuote).trim();
    args = trimmed.slice(endQuote + 1).trim();
  } else {
    const exeMatch = /^(.+?\.exe)(?:\s+(.*))?$/i.exec(trimmed);
    if (exeMatch) {
      exePath = exeMatch[1].trim();
      args = (exeMatch[2] || '').trim();
    } else {
      const firstSpace = trimmed.indexOf(' ');
      if (firstSpace === -1) {
        exePath = trimmed;
      } else {
        exePath = trimmed.slice(0, firstSpace).trim();
        args = trimmed.slice(firstSpace + 1).trim();
      }
    }
  }

  if (!exePath) return null;
  // Reject shell metacharacters in the executable path itself.
  if (/[&|;<>`$\r\n\0]/.test(exePath)) return null;
  return { exePath, args };
}

/**
 * Detects whether a Win32/MSI/Store/Winget app supports quiet/silent uninstall.
 *
 * @param {object} raw
 * @returns {boolean}
 */
function detectSupportsSilentUninstall(raw) {
  if (raw.source === 'store_appx') return true;
  if (raw.wingetId && RE_SAFE_WINGET_ID.test(raw.wingetId)) return true;
  if (raw.msiProductCode) return true;
  if (raw.quietUninstallString && String(raw.quietUninstallString).trim().length > 0) return true;
  const cmd = String(raw.uninstallString || '');
  if (/unins\d+\.exe/i.test(cmd)) return true; // Inno Setup supports /VERYSILENT /NORESTART
  if (/msiexec/i.test(cmd) && RE_GUID.test(cmd)) return true;
  return false;
}

/**
 * Deduplicates Win32/MSI, Store AppX, and `winget list` rows into unified
 * server-side records and public `InstalledAppItem` models.
 *
 * @param {{
 *   win32Apps?: Array<object>,
 *   storeApps?: Array<object>,
 *   wingetEntries?: Array<{ name: string, id: string, version: string, source: string }>,
 *   includeSystemApps?: boolean,
 * }} input
 * @returns {{
 *   publicApps: Array<object>,
 *   serverRecords: Array<object>,
 *   allInstallLocations: string[],
 *   protectedHiddenCount: number,
 *   stats: {
 *     win32Count: number,
 *     storeCount: number,
 *     wingetMatchedCount: number,
 *     protectedHiddenCount: number,
 *   }
 * }}
 */
function reconcileDiscoveredApps(input = {}) {
  const win32Apps = Array.isArray(input.win32Apps) ? input.win32Apps : [];
  const storeApps = Array.isArray(input.storeApps) ? input.storeApps : [];
  const wingetEntries = Array.isArray(input.wingetEntries) ? input.wingetEntries : [];
  const includeSystemApps = Boolean(input.includeSystemApps);

  // Build Winget lookup maps (only true Winget/MSStore package IDs, not ARP\ pseudo-IDs).
  const wingetByNormName = new Map();
  const wingetByAppxFamily = new Map();
  for (const w of wingetEntries) {
    if (!w || !w.id || /^ARP\\/i.test(w.id)) continue;
    const isGenuineWinget =
      RE_SAFE_WINGET_ID.test(w.id) &&
      (w.source?.toLowerCase() === 'winget' ||
        w.source?.toLowerCase() === 'msstore' ||
        w.id.includes('.'));
    if (!isGenuineWinget) continue;

    const normName = normalizeAppNameKey(w.name);
    if (normName && !wingetByNormName.has(normName)) {
      wingetByNormName.set(normName, w);
    }
    if (/^MSIX\\/i.test(w.id)) {
      const fam = w.id.replace(/^MSIX\\/i, '').toLowerCase();
      wingetByAppxFamily.set(fam, w);
    }
  }

  // Deduplicate Win32/MSI records by normalized (name + version) or MSI ProductCode.
  const dedupedWin32 = new Map();
  for (const row of win32Apps) {
    const name = String(row.DisplayName || row.name || '').trim();
    if (!name) continue;

    const uninstallString = String(row.UninstallString || row.uninstallString || '').trim();
    const quietUninstallString = String(
      row.QuietUninstallString || row.quietUninstallString || ''
    ).trim();
    if (!uninstallString && !quietUninstallString) continue;

    const publisher = cleanPublisherName(row.Publisher || row.publisher);
    const version = String(row.DisplayVersion || row.version || '').trim() || 'Unknown';
    const keyName = String(row.RegistryKeyName || row.registryKeyName || '').trim();
    const msiProductCode = extractMsiProductCode(keyName, uninstallString || quietUninstallString);
    const isMsi = Boolean(row.WindowsInstaller === 1 || row.WindowsInstaller === true || msiProductCode);
    const estimatedSizeKb = Number(row.EstimatedSize || row.estimatedSizeKb || 0);
    const estimatedSizeBytes =
      Number.isFinite(estimatedSizeKb) && estimatedSizeKb > 0
        ? Math.round(estimatedSizeKb * 1024)
        : undefined;
    const installLocation = String(row.InstallLocation || row.installLocation || '').trim() || undefined;
    const installDate = formatInstallDate(row.InstallDate || row.installDate);
    const hive = String(row.Hive || row.hive || 'HKLM64');

    const dedupeKey = msiProductCode
      ? `msi:${msiProductCode}`
      : `win32:${normalizeAppNameKey(name)}::${version.toLowerCase()}`;

    const candidate = {
      discoveryKey: `${hive}:${keyName || dedupeKey}`,
      name,
      publisher,
      version,
      installDate,
      estimatedSizeBytes,
      source: isMsi ? 'msi' : 'win32',
      installLocation,
      uninstallString,
      quietUninstallString,
      msiProductCode,
      hive,
      fileDescription: String(row.FileDescription || row.fileDescription || '').trim() || undefined,
      comments: String(row.Comments || row.comments || '').trim() || undefined,
    };

    const existing = dedupedWin32.get(dedupeKey);
    if (!existing) {
      dedupedWin32.set(dedupeKey, candidate);
    } else {
      // Merge richer fields (prefer quiet uninstall, non-empty size, install location, HKLM64).
      dedupedWin32.set(dedupeKey, {
        ...existing,
        estimatedSizeBytes: existing.estimatedSizeBytes || candidate.estimatedSizeBytes,
        installLocation: existing.installLocation || candidate.installLocation,
        installDate: existing.installDate || candidate.installDate,
        quietUninstallString: existing.quietUninstallString || candidate.quietUninstallString,
        fileDescription: existing.fileDescription || candidate.fileDescription,
        comments: existing.comments || candidate.comments,
      });
    }
  }

  const allServerRecords = [];
  const seenNormalizedNames = new Set();
  let wingetMatchedCount = 0;

  // 1. Convert Win32/MSI entries and attach Winget matches.
  for (const rec of dedupedWin32.values()) {
    const normName = normalizeAppNameKey(rec.name);
    seenNormalizedNames.add(normName);

    const wingetMatch = wingetByNormName.get(normName);
    const wingetId = wingetMatch && !/^MSIX\\/i.test(wingetMatch.id) ? wingetMatch.id : undefined;
    if (wingetId) wingetMatchedCount++;

    const finalSource = wingetId ? 'winget_matched' : rec.source;
    const classification = classifyAndExplainApp({
      name: rec.name,
      publisher: rec.publisher,
      source: finalSource,
      wingetId,
      fileDescription: rec.fileDescription,
      comments: rec.comments,
      installLocation: rec.installLocation,
    });

    const id = createOpaqueId('app', rec.discoveryKey);
    const supportsSilentUninstall = detectSupportsSilentUninstall({
      ...rec,
      source: finalSource,
      wingetId,
    });

    const publicItem = {
      id,
      name: rec.name,
      publisher: rec.publisher,
      version: rec.version,
      ...(rec.installDate ? { installDate: rec.installDate } : {}),
      ...(typeof rec.estimatedSizeBytes === 'number'
        ? { estimatedSizeBytes: rec.estimatedSizeBytes }
        : {}),
      source: finalSource,
      ...(wingetId ? { wingetId } : {}),
      ...(rec.installLocation ? { installLocation: rec.installLocation } : {}),
      supportsSilentUninstall,
      category: classification.category,
      safetyTier: classification.safetyTier,
      explanation: classification.explanation,
      ...(classification.matchedDriverHint
        ? { matchedDriverHint: classification.matchedDriverHint }
        : {}),
      isProtectedSystemApp: classification.isProtectedSystemApp,
    };

    allServerRecords.push({
      id,
      publicItem,
      uninstallString: rec.uninstallString,
      quietUninstallString: rec.quietUninstallString,
      msiProductCode: rec.msiProductCode,
      wingetId,
      hive: rec.hive,
      installLocation: rec.installLocation,
    });
  }

  // 2. Convert Microsoft Store AppX entries.
  let storeCount = 0;
  const seenAppxFullNames = new Set();
  for (const pkg of storeApps) {
    const fullName = String(pkg.PackageFullName || pkg.packageFullName || '').trim();
    const pkgName = String(pkg.Name || pkg.name || '').trim();
    if (!fullName || !pkgName || seenAppxFullNames.has(fullName.toLowerCase())) continue;
    seenAppxFullNames.add(fullName.toLowerCase());

    const rawDisplay = String(pkg.DisplayName || pkg.displayName || '').trim();
    const displayName =
      rawDisplay && !/^ms-resource:/i.test(rawDisplay) ? rawDisplay : humanizeAppxName(pkgName);
    const normName = normalizeAppNameKey(displayName);
    // Avoid duplicating an app already represented cleanly as a Win32 entry with the same name.
    if (normName && seenNormalizedNames.has(normName) && !pkg.IsFramework && !pkg.NonRemovable) {
      continue;
    }

    const publisher = cleanPublisherName(pkg.PublisherDisplayName || pkg.Publisher || pkg.publisher);
    const version = String(pkg.Version || pkg.version || '').trim() || 'Unknown';
    const installLocation = String(pkg.InstallLocation || pkg.installLocation || '').trim() || undefined;
    const isFramework = Boolean(pkg.IsFramework || pkg.isFramework);
    const nonRemovable = Boolean(pkg.NonRemovable || pkg.nonRemovable);
    const familyLower = String(pkg.PackageFamilyName || '').toLowerCase();

    const wingetMatch = wingetByNormName.get(normName) || wingetByAppxFamily.get(familyLower);
    const wingetId =
      wingetMatch && !/^MSIX\\/i.test(wingetMatch.id) && RE_SAFE_WINGET_ID.test(wingetMatch.id)
        ? wingetMatch.id
        : undefined;
    if (wingetId) wingetMatchedCount++;

    const classification = classifyAndExplainApp({
      name: displayName,
      publisher,
      source: 'store_appx',
      appxPackageFullName: fullName,
      appxName: pkgName,
      wingetId,
      installLocation,
      isFramework,
      nonRemovable,
    });

    const id = createOpaqueId('app', `appx:${fullName}`);
    storeCount++;

    const publicItem = {
      id,
      name: displayName,
      publisher,
      version,
      source: 'store_appx',
      ...(wingetId ? { wingetId } : {}),
      appxPackageFullName: fullName,
      ...(installLocation ? { installLocation } : {}),
      supportsSilentUninstall: true,
      category: classification.category,
      safetyTier: classification.safetyTier,
      explanation: classification.explanation,
      ...(classification.matchedDriverHint
        ? { matchedDriverHint: classification.matchedDriverHint }
        : {}),
      isProtectedSystemApp: classification.isProtectedSystemApp,
    };

    allServerRecords.push({
      id,
      publicItem,
      appxPackageFullName: fullName,
      wingetId,
      hive: 'APPX',
      installLocation,
    });
  }

  // Record ALL install locations (including protected system apps) for leftover overlap checks.
  const allInstallLocations = Array.from(
    new Set(
      allServerRecords
        .map((r) => normalizeComparePath(r.installLocation))
        .filter((p) => p.length > 3)
    )
  );

  // Filter protected system apps unless explicitly requested.
  let protectedHiddenCount = 0;
  const visiblePublicApps = [];
  for (const rec of allServerRecords) {
    if (rec.publicItem.isProtectedSystemApp && !includeSystemApps) {
      protectedHiddenCount++;
      continue;
    }
    visiblePublicApps.push(rec.publicItem);
  }

  // Sort alphabetically by default for deterministic rendering.
  visiblePublicApps.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  return {
    publicApps: visiblePublicApps,
    serverRecords: allServerRecords,
    allInstallLocations,
    protectedHiddenCount,
    stats: {
      win32Count: dedupedWin32.size,
      storeCount,
      wingetMatchedCount,
      protectedHiddenCount,
    },
  };
}

// ---------------------------------------------------------------------------
// Leftover Path Safety Guardrails
// ---------------------------------------------------------------------------

/**
 * Validates that a candidate leftover directory or Start Menu shortcut is strictly
 * allowlisted, non-protected, non-symlink, and does not overlap any other installed
 * application's `installLocation`.
 *
 * @param {string} candidatePath
 * @param {{
 *   kind: 'install_dir' | 'appdata_local' | 'appdata_roaming' | 'program_data' | 'start_menu_shortcut',
 *   activeInstallLocations?: string[],
 *   uninstalledAppInstallLocation?: string,
 *   env?: NodeJS.ProcessEnv,
 *   skipFsCheck?: boolean,
 * }} options
 * @returns {{ safe: boolean, canonicalPath?: string, reason?: string }}
 */
function validateLeftoverPath(candidatePath, options) {
  const {
    kind,
    activeInstallLocations = [],
    uninstalledAppInstallLocation,
    env = process.env,
    skipFsCheck = false,
  } = options || {};

  if (hasUnsafePathPattern(candidatePath)) {
    return { safe: false, reason: 'Path contains traversal, null bytes, or UNC network prefix.' };
  }

  const resolved = path.resolve(candidatePath);
  const norm = normalizeComparePath(resolved);

  // Reject drive roots (C:\, D:\, /).
  if (RE_DRIVE_ROOT.test(resolved) || norm === '/' || norm.length <= 3) {
    return { safe: false, reason: 'Drive root directories are protected.' };
  }

  const sysRoot = normalizeComparePath(env.SystemRoot || env.WINDIR || 'C:\\Windows');
  const progFiles = normalizeComparePath(env.ProgramFiles || 'C:\\Program Files');
  const progFilesX86 = normalizeComparePath(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)');
  const programData = normalizeComparePath(env.ProgramData || 'C:\\ProgramData');
  const localAppData = normalizeComparePath(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'));
  const appData = normalizeComparePath(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'));
  const userProfile = normalizeComparePath(env.USERPROFILE || os.homedir());
  const usersRoot = path.dirname(userProfile).toLowerCase();

  // Block Windows directory and everything inside it.
  if (norm === sysRoot || norm.startsWith(`${sysRoot}\\`)) {
    return { safe: false, reason: 'Windows system directory is protected.' };
  }

  // Block exact top-level system & user profile directories.
  const exactProtected = new Set([
    progFiles,
    progFilesX86,
    programData,
    localAppData,
    appData,
    userProfile,
    usersRoot,
    `${userProfile}\\desktop`,
    `${userProfile}\\documents`,
    `${userProfile}\\downloads`,
    `${userProfile}\\pictures`,
    `${userProfile}\\videos`,
    `${userProfile}\\music`,
    `${userProfile}\\appdata`,
  ]);
  if (exactProtected.has(norm)) {
    return { safe: false, reason: 'Protected top-level Windows or user folder cannot be removed.' };
  }

  // Validate kind-specific containment & shared-vendor-root blocks.
  const leafName = path.basename(norm).toLowerCase();
  if (kind === 'appdata_local') {
    if (!norm.startsWith(`${localAppData}\\`)) {
      return { safe: false, reason: 'Candidate is outside %LOCALAPPDATA%.' };
    }
    const rel = norm.slice(localAppData.length + 1).split('\\');
    if (rel.length === 1 && PROTECTED_SHARED_VENDOR_DIRS.has(rel[0])) {
      return { safe: false, reason: `Shared vendor directory "${rel[0]}" is protected.` };
    }
  } else if (kind === 'appdata_roaming') {
    if (!norm.startsWith(`${appData}\\`)) {
      return { safe: false, reason: 'Candidate is outside %APPDATA%.' };
    }
    const rel = norm.slice(appData.length + 1).split('\\');
    if (rel.length === 1 && PROTECTED_SHARED_VENDOR_DIRS.has(rel[0])) {
      return { safe: false, reason: `Shared vendor directory "${rel[0]}" is protected.` };
    }
  } else if (kind === 'program_data') {
    if (!norm.startsWith(`${programData}\\`)) {
      return { safe: false, reason: 'Candidate is outside %PROGRAMDATA%.' };
    }
    const rel = norm.slice(programData.length + 1).split('\\');
    if (rel.length === 1 && PROTECTED_SHARED_VENDOR_DIRS.has(rel[0])) {
      return { safe: false, reason: `Shared vendor directory "${rel[0]}" is protected.` };
    }
  } else if (kind === 'start_menu_shortcut') {
    const userStart = `${appData}\\microsoft\\windows\\start menu\\programs`;
    const commonStart = `${programData}\\microsoft\\windows\\start menu\\programs`;
    const inStartMenu = norm.startsWith(`${userStart}\\`) || norm.startsWith(`${commonStart}\\`);
    if (!inStartMenu || !norm.endsWith('.lnk')) {
      return { safe: false, reason: 'Only .lnk shortcuts inside Start Menu Programs are allowed.' };
    }
  } else if (kind === 'install_dir') {
    // Reject top-level shared vendor directory inside Program Files (e.g. C:\Program Files\Microsoft).
    for (const pfRoot of [progFiles, progFilesX86]) {
      if (norm.startsWith(`${pfRoot}\\`)) {
        const rel = norm.slice(pfRoot.length + 1).split('\\');
        if (rel.length === 1 && PROTECTED_SHARED_VENDOR_DIRS.has(rel[0])) {
          return { safe: false, reason: `Shared vendor root "${rel[0]}" in Program Files is protected.` };
        }
      }
    }
    if (PROTECTED_SHARED_VENDOR_DIRS.has(leafName) && norm.split('\\').length <= 3) {
      return { safe: false, reason: `Protected directory "${leafName}" cannot be removed.` };
    }
  } else {
    return { safe: false, reason: 'Unrecognized leftover category.' };
  }

  // Overlap guard: refuse any folder that equals, contains, or sits inside another installed app.
  const normSelf = uninstalledAppInstallLocation
    ? normalizeComparePath(uninstalledAppInstallLocation)
    : '';
  for (const otherRaw of activeInstallLocations) {
    const other = normalizeComparePath(otherRaw);
    if (!other || other === normSelf) continue;
    if (norm === other || other.startsWith(`${norm}\\`) || norm.startsWith(`${other}\\`)) {
      return {
        safe: false,
        reason: 'Directory overlaps with another currently installed application.',
      };
    }
  }

  if (skipFsCheck) {
    return { safe: true, canonicalPath: resolved };
  }

  // Live filesystem verification: reject missing targets and symlinks / NTFS reparse points.
  try {
    const lstat = fs.lstatSync(resolved);
    if (lstat.isSymbolicLink()) {
      return { safe: false, reason: 'Symbolic links and junctions are never followed or deleted.' };
    }
    const real = fs.realpathSync(resolved);
    if (normalizeComparePath(real) !== norm) {
      return { safe: false, reason: 'Canonical path differs (reparse point / junction detected).' };
    }
    if (kind === 'start_menu_shortcut' && !lstat.isFile()) {
      return { safe: false, reason: 'Start Menu leftover must be a shortcut file.' };
    }
    if (kind !== 'start_menu_shortcut' && !lstat.isDirectory()) {
      return { safe: false, reason: 'Leftover target must be a directory.' };
    }
    return { safe: true, canonicalPath: real };
  } catch {
    return { safe: false, reason: 'Target no longer exists or is inaccessible.' };
  }
}

// ---------------------------------------------------------------------------
// PowerShell Script Builders (Exported for Native PowerShell AST Testing)
// ---------------------------------------------------------------------------

/**
 * Generates the strictly read-only, non-elevated PowerShell script that collects
 * Win32/MSI Uninstall registry keys (with best-effort PE FileDescription) and
 * Microsoft Store AppX packages.
 *
 * @returns {string}
 */
function buildAppScanPowerShellScript() {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$ProgressPreference = 'SilentlyContinue'",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "",
    "$regSources = @(",
    "  @{ Path = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; Hive = 'HKLM64' },",
    "  @{ Path = 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; Hive = 'HKLM32' },",
    "  @{ Path = 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; Hive = 'HKCU' }",
    ")",
    "",
    "$win32List = New-Object System.Collections.Generic.List[object]",
    "$peLookups = 0",
    "foreach ($src in $regSources) {",
    "  $items = Get-ItemProperty -Path $src.Path -ErrorAction SilentlyContinue",
    "  foreach ($it in $items) {",
    "    if (-not $it.DisplayName) { continue }",
    "    if ($it.SystemComponent -eq 1) { continue }",
    "    if ($it.ParentKeyName) { continue }",
    "    if ($it.ReleaseType -and ($it.ReleaseType -match 'Update|Hotfix|Security Update')) { continue }",
    "    if (-not $it.UninstallString -and -not $it.QuietUninstallString) { continue }",
    "",
    "    $fileDesc = ''",
    "    if ($peLookups -lt 120 -and $it.DisplayIcon) {",
    "      $iconRaw = [string]$it.DisplayIcon",
    "      $iconPath = ($iconRaw -split ',')[0].Trim().Trim('\"')",
    "      if ($iconPath -match '\\.exe$' -and (Test-Path -LiteralPath $iconPath -PathType Leaf)) {",
    "        try {",
    "          $vi = (Get-Item -LiteralPath $iconPath -ErrorAction Stop).VersionInfo",
    "          if ($vi -and $vi.FileDescription) { $fileDesc = [string]$vi.FileDescription }",
    "          $peLookups++",
    "        } catch {}",
    "      }",
    "    }",
    "",
    "    $win32List.Add([PSCustomObject]@{",
    "      DisplayName          = [string]$it.DisplayName",
    "      Publisher            = if ($it.Publisher) { [string]$it.Publisher } else { '' }",
    "      DisplayVersion       = if ($it.DisplayVersion) { [string]$it.DisplayVersion } else { '' }",
    "      InstallDate          = if ($it.InstallDate) { [string]$it.InstallDate } else { '' }",
    "      EstimatedSize        = if ($it.EstimatedSize) { [int64]$it.EstimatedSize } else { 0 }",
    "      InstallLocation      = if ($it.InstallLocation) { [string]$it.InstallLocation } else { '' }",
    "      UninstallString      = if ($it.UninstallString) { [string]$it.UninstallString } else { '' }",
    "      QuietUninstallString = if ($it.QuietUninstallString) { [string]$it.QuietUninstallString } else { '' }",
    "      WindowsInstaller     = if ($it.WindowsInstaller -eq 1) { 1 } else { 0 }",
    "      Comments             = if ($it.Comments) { [string]$it.Comments } else { '' }",
    "      RegistryKeyName      = [string]$it.PSChildName",
    "      Hive                 = [string]$src.Hive",
    "      FileDescription      = $fileDesc",
    "    })",
    "  }",
    "}",
    "",
    "$storeList = New-Object System.Collections.Generic.List[object]",
    "$storeWarning = ''",
    "try {",
    "  $pkgs = Get-AppxPackage -ErrorAction Stop",
    "  foreach ($p in $pkgs) {",
    "    $dispName = ''",
    "    $pubDisp = ''",
    "    if ($p.InstallLocation) {",
    "      $manifestPath = Join-Path $p.InstallLocation 'AppxManifest.xml'",
    "      if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {",
    "        try {",
    "          [xml]$xml = Get-Content -LiteralPath $manifestPath -Raw -ErrorAction Stop",
    "          if ($xml.Package.Properties.DisplayName) {",
    "            $dispName = [string]$xml.Package.Properties.DisplayName",
    "          }",
    "          if ($xml.Package.Properties.PublisherDisplayName) {",
    "            $pubDisp = [string]$xml.Package.Properties.PublisherDisplayName",
    "          }",
    "        } catch {}",
    "      }",
    "    }",
    "    $storeList.Add([PSCustomObject]@{",
    "      Name                 = [string]$p.Name",
    "      DisplayName          = $dispName",
    "      PackageFullName      = [string]$p.PackageFullName",
    "      PackageFamilyName    = [string]$p.PackageFamilyName",
    "      Publisher            = [string]$p.Publisher",
    "      PublisherDisplayName = $pubDisp",
    "      Version              = [string]$p.Version",
    "      InstallLocation      = if ($p.InstallLocation) { [string]$p.InstallLocation } else { '' }",
    "      IsFramework          = [bool]$p.IsFramework",
    "      NonRemovable         = [bool]$p.NonRemovable",
    "    })",
    "  }",
    "} catch {",
    "  $storeWarning = $_.Exception.Message",
    "}",
    "",
    "$payload = [PSCustomObject]@{",
    "  win32Apps    = $win32List",
    "  storeApps    = $storeList",
    "  storeWarning = $storeWarning",
    "}",
    "$payload | ConvertTo-Json -Depth 5 -Compress",
  ].join('\n');
}

/**
 * Generates an elevated PowerShell script to create a System Restore point
 * before uninstalling applications.
 *
 * @param {string} resultJsonPath
 * @returns {string}
 */
function buildRestorePointPowerShellScript(resultJsonPath) {
  const safeOut = String(resultJsonPath).replace(/'/g, "''");
  return [
    "$ErrorActionPreference = 'Stop'",
    "$resultPath = '" + safeOut + "'",
    "$status = 'failed'",
    "$msg = ''",
    "try {",
    '  Enable-ComputerRestore -Drive "$env:SystemDrive\\" -ErrorAction SilentlyContinue',
    "  Checkpoint-Computer -Description 'PatchBay App Uninstall' -RestorePointType 'APPLICATION_UNINSTALL' -ErrorAction Stop",
    "  $status = 'created'",
    "  $msg = 'Created Windows System Restore point before uninstalling.'",
    "} catch {",
    "  $errText = $_.Exception.Message",
    "  if ($errText -match 'frequency|1440|already been created') {",
    "    $status = 'recent_exists'",
    "    $msg = 'A recent Windows System Restore point already exists (Windows limits how often restore points are created).'",
    "  } else {",
    "    $status = 'failed'",
    "    $msg = $errText",
    "  }",
    "}",
    "[PSCustomObject]@{ status = $status; message = $msg } | ConvertTo-Json -Compress | Set-Content -LiteralPath $resultPath -Encoding UTF8",
  ].join('\n');
}

/**
 * Generates a PowerShell script that invokes a single official uninstaller
 * (`msiexec`, `winget`, Win32 `.exe`, or `Remove-AppxPackage`) and writes a
 * structured JSON exit report to `resultJsonPath`.
 *
 * @param {{
 *   resultJsonPath: string,
 *   method: 'winget' | 'msiexec' | 'uninstaller' | 'appx',
 *   exePath?: string,
 *   args?: string,
 *   wingetId?: string,
 *   msiProductCode?: string,
 *   appxPackageFullName?: string,
 *   silent?: boolean,
 * }} plan
 * @returns {string}
 */
function buildUninstallStepPowerShellScript(plan) {
  const safeOut = String(plan.resultJsonPath).replace(/'/g, "''");
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    "$resultPath = '" + safeOut + "'",
    "$exitCode = -1",
    "$errMsg = ''",
    "try {",
  ];

  if (plan.method === 'appx') {
    const safePkg = String(plan.appxPackageFullName || '').replace(/'/g, "''");
    lines.push(`  Remove-AppxPackage -Package '${safePkg}' -ErrorAction Stop`);
    lines.push("  $exitCode = 0");
  } else if (plan.method === 'msiexec') {
    const safeGuid = String(plan.msiProductCode || '').replace(/'/g, "''");
    const msiArgs = plan.silent ? `/x ${safeGuid} /qn /norestart` : `/x ${safeGuid} /qb`;
    lines.push(
      `  $p = Start-Process -FilePath 'msiexec.exe' -ArgumentList '${msiArgs}' -Wait -PassThru`
    );
    lines.push("  $exitCode = [int]$p.ExitCode");
  } else if (plan.method === 'winget') {
    const safeId = String(plan.wingetId || '').replace(/'/g, "''");
    const modeFlag = plan.silent ? '--silent' : '--interactive';
    lines.push(
      `  $p = Start-Process -FilePath 'winget.exe' -ArgumentList @('uninstall','--id','${safeId}','--exact','${modeFlag}','--disable-interactivity','--accept-source-agreements') -Wait -PassThru -WindowStyle Hidden`
    );
    lines.push("  $exitCode = [int]$p.ExitCode");
  } else {
    const safeExe = String(plan.exePath || '').replace(/'/g, "''");
    const safeArgs = String(plan.args || '').replace(/'/g, "''");
    if (safeArgs) {
      lines.push(
        `  $p = Start-Process -FilePath '${safeExe}' -ArgumentList '${safeArgs}' -Wait -PassThru`
      );
    } else {
      lines.push(`  $p = Start-Process -FilePath '${safeExe}' -Wait -PassThru`);
    }
    lines.push("  $exitCode = [int]$p.ExitCode");
  }

  lines.push("} catch {");
  lines.push("  $errMsg = $_.Exception.Message");
  lines.push("  if ($exitCode -eq -1) { $exitCode = 1 }");
  lines.push("}");
  lines.push(
    "[PSCustomObject]@{ exitCode = $exitCode; error = $errMsg } | ConvertTo-Json -Compress | Set-Content -LiteralPath $resultPath -Encoding UTF8"
  );
  return lines.join('\n');
}

/**
 * Pure planner resolving the exact official uninstall strategy for a server-side
 * app record (never accepting commands from the renderer).
 *
 * @param {object} serverRecord
 * @param {{ silent?: boolean }} opts
 * @returns {{
 *   method: 'winget' | 'msiexec' | 'uninstaller' | 'appx',
 *   requiresElevation: boolean,
 *   exePath?: string,
 *   args?: string,
 *   wingetId?: string,
 *   msiProductCode?: string,
 *   appxPackageFullName?: string,
 *   silent: boolean,
 * } | null}
 */
function planUninstallExecution(serverRecord, opts = {}) {
  if (!serverRecord || !serverRecord.publicItem) return null;
  const silent = Boolean(opts.silent);
  const item = serverRecord.publicItem;

  // 1. Microsoft Store AppX package
  if (item.source === 'store_appx' && serverRecord.appxPackageFullName) {
    if (!RE_SAFE_APPX_FULL_NAME.test(serverRecord.appxPackageFullName)) return null;
    return {
      method: 'appx',
      requiresElevation: false,
      appxPackageFullName: serverRecord.appxPackageFullName,
      silent: true,
    };
  }

  // 2. Winget package ID (preferred when silent is requested and Winget ID is verified)
  if (silent && serverRecord.wingetId && RE_SAFE_WINGET_ID.test(serverRecord.wingetId)) {
    return {
      method: 'winget',
      requiresElevation: serverRecord.hive !== 'HKCU',
      wingetId: serverRecord.wingetId,
      silent: true,
    };
  }

  // 3. Windows Installer (MSI) ProductCode
  if (serverRecord.msiProductCode && RE_GUID.test(serverRecord.msiProductCode)) {
    return {
      method: 'msiexec',
      requiresElevation: serverRecord.hive !== 'HKCU',
      msiProductCode: serverRecord.msiProductCode,
      silent,
    };
  }

  // 4. Native Win32 QuietUninstallString / UninstallString
  const chosenRaw =
    silent && serverRecord.quietUninstallString
      ? serverRecord.quietUninstallString
      : serverRecord.uninstallString || serverRecord.quietUninstallString;
  const parsed = parseUninstallCommandLine(chosenRaw);
  if (parsed) {
    let args = parsed.args;
    if (silent && !serverRecord.quietUninstallString && /unins\d+\.exe$/i.test(parsed.exePath)) {
      args = `${args ? `${args} ` : ''}/VERYSILENT /SUPPRESSMSGBOXES /NORESTART`;
    }
    return {
      method: 'uninstaller',
      requiresElevation: serverRecord.hive !== 'HKCU',
      exePath: parsed.exePath,
      args,
      silent,
    };
  }

  // 5. Fallback to Winget interactive if available
  if (serverRecord.wingetId && RE_SAFE_WINGET_ID.test(serverRecord.wingetId)) {
    return {
      method: 'winget',
      requiresElevation: serverRecord.hive !== 'HKCU',
      wingetId: serverRecord.wingetId,
      silent,
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Directory Measurement & Safe Leftover Scanning / Cleaning
// ---------------------------------------------------------------------------

/**
 * Safely measures total byte size and file count of a file or directory without
 * following symlinks or exceeding the safety entry cap.
 *
 * @param {string} targetPath
 * @returns {{ sizeBytes: number, fileCount: number }}
 */
function measurePathSafe(targetPath) {
  let sizeBytes = 0;
  let fileCount = 0;
  let visited = 0;

  const stack = [targetPath];
  while (stack.length > 0 && visited < MAX_LEFTOVER_WALK_ENTRIES) {
    const current = stack.pop();
    let st;
    try {
      st = fs.lstatSync(current);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    visited++;

    if (st.isFile()) {
      sizeBytes += st.size || 0;
      fileCount++;
      continue;
    }

    if (st.isDirectory()) {
      let entries;
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        stack.push(path.join(current, entry.name));
      }
    }
  }

  return { sizeBytes, fileCount };
}

/**
 * Builds candidate app folder names (exact cleaned name) for AppData / ProgramData
 * leftover inspection, rejecting short/generic names that could match unrelated folders.
 *
 * @param {string} appName
 * @returns {string[]}
 */
function deriveAppFolderCandidates(appName) {
  const cleaned = String(appName || '')
    .replace(/\((x64|x86|64-bit|32-bit|en-us|user|machine)\)/gi, '')
    .replace(/[<>:"/\\|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const strippedVersion = cleaned.replace(/\s+v?\d+(\.\d+){1,3}$/i, '').trim();
  const candidates = new Set();
  for (const name of [cleaned, strippedVersion]) {
    if (name.length >= 3 && !PROTECTED_SHARED_VENDOR_DIRS.has(name.toLowerCase())) {
      candidates.add(name);
    }
  }
  return Array.from(candidates);
}

/**
 * Scans strictly allowlisted post-uninstall leftover locations for a single
 * uninstalled app and returns verified leftover entries (with canonical server paths).
 *
 * @param {{
 *   appId: string,
 *   appName: string,
 *   installLocation?: string,
 * }} uninstalledApp
 * @param {{
 *   activeInstallLocations?: string[],
 *   env?: NodeJS.ProcessEnv,
 * }} opts
 * @returns {Array<{ candidate: object, canonicalPath: string, kind: string }>}
 */
function discoverAppLeftovers(uninstalledApp, opts = {}) {
  const env = opts.env || process.env;
  const activeInstallLocations = opts.activeInstallLocations || cachedAllInstallLocations;
  const discovered = [];
  const seenCanonical = new Set();

  const tryRegister = (rawPath, kind) => {
    if (!rawPath) return;
    const check = validateLeftoverPath(rawPath, {
      kind,
      activeInstallLocations,
      uninstalledAppInstallLocation: uninstalledApp.installLocation,
      env,
    });
    if (!check.safe || !check.canonicalPath) return;

    const normKey = normalizeComparePath(check.canonicalPath);
    if (seenCanonical.has(normKey)) return;
    seenCanonical.add(normKey);

    const { sizeBytes, fileCount } = measurePathSafe(check.canonicalPath);
    if (fileCount === 0 && kind !== 'install_dir') return;

    const id = createOpaqueId('lft', `${uninstalledApp.appId}::${kind}::${normKey}`);
    discovered.push({
      canonicalPath: check.canonicalPath,
      kind,
      candidate: {
        id,
        appId: uninstalledApp.appId,
        appName: uninstalledApp.appName,
        displayPath: check.canonicalPath,
        kind,
        sizeBytes,
        fileCount,
      },
    });
  };

  // 1. Former InstallLocation (if still present after uninstaller exited)
  if (uninstalledApp.installLocation) {
    tryRegister(uninstalledApp.installLocation, 'install_dir');
  }

  // 2. App-named folders in %LOCALAPPDATA%, %APPDATA%, %PROGRAMDATA%
  const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const appData = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const programData = env.ProgramData || 'C:\\ProgramData';
  const folderNames = deriveAppFolderCandidates(uninstalledApp.appName);

  for (const folder of folderNames) {
    tryRegister(path.join(localAppData, folder), 'appdata_local');
    tryRegister(path.join(appData, folder), 'appdata_roaming');
    tryRegister(path.join(programData, folder), 'program_data');
  }

  // 3. Matching Start Menu .lnk shortcuts in user & common Start Menu Programs
  const startMenuDirs = [
    path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  ];
  const lowerNames = new Set(folderNames.map((n) => n.toLowerCase()));

  for (const menuDir of startMenuDirs) {
    let entries;
    try {
      entries = fs.readdirSync(menuDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.lnk')) {
        const base = entry.name.slice(0, -4).toLowerCase();
        if (lowerNames.has(base)) {
          tryRegister(path.join(menuDir, entry.name), 'start_menu_shortcut');
        }
      }
    }
  }

  return discovered;
}

/**
 * Deletes a verified file or directory tree safely without following symlinks,
 * counting locked files (`EBUSY`/`EPERM`/`EACCES`) honestly under `skippedLocked`.
 *
 * @param {string} targetPath
 * @returns {{ bytesFreed: number, itemsRemoved: number, skippedLocked: number }}
 */
/**
 * Returns `true` when a verified leftover path resides under an admin-protected
 * Windows location (`Program Files`, `Program Files (x86)`, or `ProgramData`)
 * where unprivileged deletion typically fails with `EPERM`/`EACCES`.
 *
 * @param {string} canonicalPath
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {boolean}
 */
function isAdminLeftoverPath(canonicalPath, env = process.env) {
  const norm = normalizeComparePath(canonicalPath);
  if (!norm) return false;
  const adminRoots = [
    normalizeComparePath(env.ProgramFiles || 'C:\\Program Files'),
    normalizeComparePath(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'),
    normalizeComparePath(env.ProgramData || 'C:\\ProgramData'),
  ].filter((r) => r.length > 3);
  return adminRoots.some((root) => norm === root || norm.startsWith(`${root}\\`));
}

/**
 * Generates an elevated PowerShell script that safely deletes verified
 * server-resolved leftover files or directories without ever following symlinks
 * or NTFS junctions, clearing Read-Only attributes and reporting genuinely
 * locked files honestly.
 *
 * @param {{
 *   resultJsonPath: string,
 *   targets: Array<{ leftoverId: string, path: string, isFile: boolean }>,
 * }} opts
 * @returns {string}
 */
function buildElevatedLeftoverCleanupScript(opts) {
  const safeOut = String(opts?.resultJsonPath || '').replace(/'/g, "''");
  const targets = Array.isArray(opts?.targets) ? opts.targets : [];
  const entriesPs = targets
    .map((t) => {
      const safeId = String(t.leftoverId || '').replace(/'/g, "''");
      const safePath = String(t.path || '').replace(/'/g, "''");
      const isFileLit = t.isFile ? '$true' : '$false';
      return `  @{ id = '${safeId}'; path = '${safePath}'; isFile = ${isFileLit} }`;
    })
    .join(',\n');

  return [
    "$ErrorActionPreference = 'Stop'",
    "$resultPath = '" + safeOut + "'",
    "$targets = @(",
    entriesPs,
    ")",
    "$results = New-Object System.Collections.Generic.List[object]",
    "",
    "function Remove-SafeTree([string]$dirPath, [ref]$bytesRef, [ref]$removedRef, [ref]$lockedRef) {",
    "  $dirItem = $null",
    "  try { $dirItem = Get-Item -LiteralPath $dirPath -Force -ErrorAction Stop } catch { return }",
    "  if (($dirItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { return }",
    "  $children = @()",
    "  try { $children = Get-ChildItem -LiteralPath $dirPath -Force -ErrorAction Stop } catch { $lockedRef.Value++; return }",
    "  foreach ($child in $children) {",
    "    if (($child.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { continue }",
    "    if ($child.PSIsContainer) {",
    "      Remove-SafeTree $child.FullName $bytesRef $removedRef $lockedRef",
    "    } else {",
    "      $sz = [int64]$child.Length",
    "      try {",
    "        if (($child.Attributes -band [System.IO.FileAttributes]::ReadOnly) -ne 0) {",
    "          $child.Attributes = $child.Attributes -band (-bnot [System.IO.FileAttributes]::ReadOnly)",
    "        }",
    "        Remove-Item -LiteralPath $child.FullName -Force -ErrorAction Stop",
    "        $bytesRef.Value += $sz",
    "        $removedRef.Value += 1",
    "      } catch {",
    "        $lockedRef.Value += 1",
    "      }",
    "    }",
    "  }",
    "  try {",
    "    if (($dirItem.Attributes -band [System.IO.FileAttributes]::ReadOnly) -ne 0) {",
    "      $dirItem.Attributes = $dirItem.Attributes -band (-bnot [System.IO.FileAttributes]::ReadOnly)",
    "    }",
    "    $remaining = @(Get-ChildItem -LiteralPath $dirPath -Force -ErrorAction SilentlyContinue)",
    "    if ($remaining.Count -eq 0) {",
    "      Remove-Item -LiteralPath $dirPath -Force -ErrorAction Stop",
    "    }",
    "  } catch {}",
    "}",
    "",
    "foreach ($t in $targets) {",
    "  $bytes = [int64]0",
    "  $removed = [int]0",
    "  $locked = [int]0",
    "  $rootRemoved = $false",
    "  if (-not (Test-Path -LiteralPath $t.path)) {",
    "    $rootRemoved = $true",
    "  } else {",
    "    $item = Get-Item -LiteralPath $t.path -Force -ErrorAction SilentlyContinue",
    "    if ($item -and (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -eq 0)) {",
    "      if ($t.isFile -or (-not $item.PSIsContainer)) {",
    "        $sz = [int64]$item.Length",
    "        try {",
    "          if (($item.Attributes -band [System.IO.FileAttributes]::ReadOnly) -ne 0) {",
    "            $item.Attributes = $item.Attributes -band (-bnot [System.IO.FileAttributes]::ReadOnly)",
    "          }",
    "          Remove-Item -LiteralPath $t.path -Force -ErrorAction Stop",
    "          $bytes += $sz",
    "          $removed += 1",
    "        } catch {",
    "          $locked += 1",
    "        }",
    "      } else {",
    "        Remove-SafeTree $t.path ([ref]$bytes) ([ref]$removed) ([ref]$locked)",
    "      }",
    "    }",
    "    $rootRemoved = -not (Test-Path -LiteralPath $t.path)",
    "  }",
    "  $results.Add([PSCustomObject]@{",
    "    leftoverId = $t.id",
    "    bytesFreed = $bytes",
    "    itemsRemoved = $removed",
    "    skippedLocked = $locked",
    "    rootRemoved = $rootRemoved",
    "  })",
    "}",
    "[PSCustomObject]@{ results = $results } | ConvertTo-Json -Depth 5 -Compress | Set-Content -LiteralPath $resultPath -Encoding UTF8",
  ].join('\n');
}

/**
 * Deletes a verified file or directory tree safely without following symlinks,
 * clearing Read-Only attributes before retrying on `EPERM` and distinguishing
 * permission denials (`EPERM`/`EACCES`) from genuinely locked files (`EBUSY`).
 *
 * @param {string} targetPath
 * @returns {{
 *   bytesFreed: number,
 *   itemsRemoved: number,
 *   skippedLocked: number,
 *   permissionDenied: number,
 *   rootRemoved: boolean,
 * }}
 */
function deleteVerifiedPathSafe(targetPath) {
  let bytesFreed = 0;
  let itemsRemoved = 0;
  let skippedLocked = 0;
  let permissionDenied = 0;

  const tryUnlinkFile = (filePath, size) => {
    try {
      fs.unlinkSync(filePath);
      bytesFreed += size;
      itemsRemoved += 1;
      return;
    } catch (err) {
      // On Windows, read-only files raise EPERM on unlink until writable bits are restored.
      if (err && err.code === 'EPERM') {
        try {
          fs.chmodSync(filePath, 0o666);
          fs.unlinkSync(filePath);
          bytesFreed += size;
          itemsRemoved += 1;
          return;
        } catch (retryErr) {
          err = retryErr;
        }
      }
      if (err && err.code === 'EBUSY') {
        skippedLocked += 1;
      } else if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        permissionDenied += 1;
      } else {
        skippedLocked += 1;
      }
    }
  };

  let rootStat;
  try {
    rootStat = fs.lstatSync(targetPath);
  } catch {
    return { bytesFreed, itemsRemoved, skippedLocked, permissionDenied, rootRemoved: true };
  }
  if (rootStat.isSymbolicLink()) {
    return { bytesFreed, itemsRemoved, skippedLocked, permissionDenied, rootRemoved: false };
  }

  if (rootStat.isFile()) {
    tryUnlinkFile(targetPath, rootStat.size || 0);
    return {
      bytesFreed,
      itemsRemoved,
      skippedLocked,
      permissionDenied,
      rootRemoved: !fs.existsSync(targetPath),
    };
  }

  const removeRecursive = (dirPath) => {
    let entries;
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        permissionDenied += 1;
      } else {
        skippedLocked += 1;
      }
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      let st;
      try {
        st = fs.lstatSync(fullPath);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;

      if (st.isDirectory()) {
        removeRecursive(fullPath);
      } else if (st.isFile()) {
        tryUnlinkFile(fullPath, st.size || 0);
      }
    }

    try {
      fs.rmdirSync(dirPath);
    } catch (err) {
      if (err && err.code === 'EPERM') {
        try {
          fs.chmodSync(dirPath, 0o777);
          fs.rmdirSync(dirPath);
          return;
        } catch (retryErr) {
          err = retryErr;
        }
      }
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        permissionDenied += 1;
      } else if (err && err.code === 'EBUSY') {
        skippedLocked += 1;
      }
      // ENOTEMPTY means a locked/protected child remains; already counted above.
    }
  };

  removeRecursive(targetPath);
  return {
    bytesFreed,
    itemsRemoved,
    skippedLocked,
    permissionDenied,
    rootRemoved: !fs.existsSync(targetPath),
  };
}

// ---------------------------------------------------------------------------
// Async Process Runners
// ---------------------------------------------------------------------------

/**
 * Executes a PowerShell script via UTF-16LE Base64 `-EncodedCommand` so arbitrary
 * paths or Unicode app names cannot break shell quoting. Never rejects; callers
 * inspect the returned `{ error, stdout, stderr }` tuple.
 *
 * @param {string} script
 * @param {number} [timeoutMs=45000]
 * @returns {Promise<{ error: Error | null, stdout: string, stderr: string }>}
 */
function runPowerShellEncoded(script, timeoutMs = 45000) {
  return execPowerShellEncoded(script, { timeoutMs, maxBuffer: 24 * 1024 * 1024 });
}

/**
 * Runs `winget list` non-interactively to enrich Win32/Store apps with Winget
 * package IDs. Gracefully degrades to `{ available: false, entries: [] }` on
 * systems where App Installer / `winget.exe` is absent or timed out.
 *
 * @param {number} [timeoutMs=15000]
 * @returns {Promise<{ available: boolean, entries: Array<{ name: string, id: string, version: string, source: string }> }>}
 */
function runWingetList(timeoutMs = 15000) {
  return new Promise((resolve) => {
    execFile(
      'winget.exe',
      ['list', '--disable-interactivity', '--accept-source-agreements'],
      {
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 12 * 1024 * 1024,
      },
      (error, stdout) => {
        if (error && !stdout) {
          resolve({ available: false, entries: [] });
          return;
        }
        resolve({
          available: true,
          entries: parseWingetListOutput(stdout || ''),
        });
      }
    );
  });
}

// ---------------------------------------------------------------------------
// Public IPC Operations
// ---------------------------------------------------------------------------

/**
 * Scans installed Win32/MSI apps, Microsoft Store AppX packages, and optional
 * Winget IDs, caches server-side records in memory, and returns the public
 * `InstalledAppsScanPayload`.
 *
 * @param {{ includeSystemApps?: boolean, includeWinget?: boolean }} opts
 */
async function scanInstalledApps(opts = {}) {
  const startedAt = Date.now();
  const includeSystemApps = Boolean(opts?.includeSystemApps);
  const includeWinget = opts?.includeWinget !== false;

  if (process.platform !== 'win32') {
    return {
      scannedAt: new Date().toISOString(),
      status: 'unavailable',
      apps: [],
      totalInstalledCount: 0,
      bloatwareCount: 0,
      protectedHiddenCount: 0,
      totalEstimatedBytes: 0,
      wingetAvailable: false,
      warnings: ['Installed Apps scanning is only available on Windows.'],
      error: 'Installed Apps scanning requires Windows.',
    };
  }

  const warnings = [];
  const psScript = buildAppScanPowerShellScript();

  const [psResult, wingetResult] = await Promise.all([
    runPowerShellEncoded(psScript, 45000),
    includeWinget ? runWingetList(15000) : Promise.resolve({ available: false, entries: [] }),
  ]);

  if (psResult.error && !psResult.stdout) {
    return {
      scannedAt: new Date().toISOString(),
      status: 'unavailable',
      apps: [],
      totalInstalledCount: 0,
      bloatwareCount: 0,
      protectedHiddenCount: 0,
      totalEstimatedBytes: 0,
      wingetAvailable: wingetResult.available,
      warnings: ['Could not read installed apps from Windows.'],
      error: psResult.stderr || psResult.error.message || 'Installed apps scan failed.',
    };
  }

  let parsed = { win32Apps: [], storeApps: [], storeWarning: '' };
  try {
    parsed = JSON.parse(psResult.stdout || '{}');
  } catch (err) {
    return {
      scannedAt: new Date().toISOString(),
      status: 'unavailable',
      apps: [],
      totalInstalledCount: 0,
      bloatwareCount: 0,
      protectedHiddenCount: 0,
      totalEstimatedBytes: 0,
      wingetAvailable: wingetResult.available,
      warnings: ['Windows returned an unexpected response while listing installed apps.'],
      error: err instanceof Error ? err.message : 'Failed to parse installed apps list.',
    };
  }

  if (parsed.storeWarning) {
    warnings.push(`Microsoft Store app list was partially unavailable: ${parsed.storeWarning}`);
  }
  if (includeWinget && !wingetResult.available) {
    warnings.push('Winget was not found on this PC; standard Windows uninstallers will be used.');
  }

  const reconciled = reconcileDiscoveredApps({
    win32Apps: parsed.win32Apps,
    storeApps: parsed.storeApps,
    wingetEntries: wingetResult.entries,
    includeSystemApps,
  });

  // Update server-side snapshot cache atomically and prune expired leftover entries.
  cachedAppsById.clear();
  for (const rec of reconciled.serverRecords) {
    cachedAppsById.set(rec.id, rec);
  }
  cachedAllInstallLocations = reconciled.allInstallLocations;
  pruneLeftoversCache();

  const bloatwareCount = reconciled.publicApps.filter((a) => a.safetyTier === 'bloatware_oem').length;
  const totalEstimatedBytes = reconciled.publicApps.reduce(
    (sum, a) => sum + (a.estimatedSizeBytes || 0),
    0
  );

  return {
    scannedAt: new Date().toISOString(),
    status: warnings.length > 0 ? 'partial' : 'ok',
    apps: reconciled.publicApps,
    totalInstalledCount: reconciled.publicApps.length,
    bloatwareCount,
    protectedHiddenCount: reconciled.protectedHiddenCount,
    totalEstimatedBytes,
    wingetAvailable: wingetResult.available,
    warnings,
    scanStats: {
      durationMs: Date.now() - startedAt,
      ...reconciled.stats,
    },
  };
}

/**
 * Executes a sequential batch of official uninstallers resolved strictly from
 * `cachedAppsById`, optionally creates a System Restore point first, and scans
 * allowlisted leftover locations for every app that finishes cleanly.
 *
 * @param {{
 *   appIds?: string[],
 *   silent?: boolean,
 *   createRestorePoint?: boolean,
 *   allowProtectedOverride?: boolean,
 * }} request
 * @param {{
 *   runElevatedScript?: (scriptPath: string) => Promise<{ error: Error | null, stderr: string, canceled: boolean }>,
 *   onProgress?: (event: object) => void,
 * }} runtimeOpts
 */
async function uninstallApps(request = {}, runtimeOpts = {}) {
  const emit = typeof runtimeOpts.onProgress === 'function' ? runtimeOpts.onProgress : () => {};
  const runElevatedScript = runtimeOpts.runElevatedScript;
  const logs = [];
  const log = (type, message, extra = {}) => {
    logs.push(message);
    emit({ type, message, ...extra });
  };

  if (uninstallInProgress) {
    return {
      success: false,
      outcomes: [],
      leftovers: [],
      logs: ['Another uninstall is already running. Please wait for it to finish first.'],
      error: 'UNINSTALL_IN_PROGRESS',
    };
  }

  const uniqueIds = Array.from(
    new Set(Array.isArray(request.appIds) ? request.appIds.filter((id) => typeof id === 'string') : [])
  );
  if (uniqueIds.length === 0) {
    return {
      success: false,
      outcomes: [],
      leftovers: [],
      logs: ['No apps were selected to uninstall.'],
      error: 'NO_APPS_SELECTED',
    };
  }

  const silent = Boolean(request.silent);
  const createRestorePoint = Boolean(request.createRestorePoint);
  const allowProtectedOverride = Boolean(request.allowProtectedOverride);

  // Pre-validate every requested app ID against server cache & protected-app gate.
  const targets = [];
  const outcomes = [];
  for (const appId of uniqueIds) {
    const rec = cachedAppsById.get(appId);
    if (!rec) {
      outcomes.push({
        appId,
        appName: 'Unknown App',
        status: 'skipped',
        message: 'App was not found in the latest scan. Please rescan your apps and try again.',
      });
      continue;
    }
    if (rec.publicItem.isProtectedSystemApp && !allowProtectedOverride) {
      outcomes.push({
        appId,
        appName: rec.publicItem.name,
        status: 'skipped',
        message:
          'Blocked: Protected Windows system package. Turn on Expert override to allow removing it.',
      });
      continue;
    }
    targets.push(rec);
  }

  if (targets.length === 0) {
    return {
      success: false,
      outcomes,
      leftovers: [],
      logs: outcomes.map((o) => `${o.appName}: ${o.message}`),
      error: 'NO_ELIGIBLE_TARGETS',
    };
  }

  uninstallInProgress = true;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-app-uninstall-'));
  let restorePointStatus = 'skipped';
  let restorePointMessage;
  const aggregatedLeftovers = [];

  try {
    // Optional System Restore checkpoint before modifying installed apps.
    if (createRestorePoint && process.platform === 'win32' && typeof runElevatedScript === 'function') {
      log('restore_point', 'Creating a Windows System Restore point...', { status: 'running' });
      const rpOut = path.join(tmpDir, 'restore-point.json');
      const rpScript = path.join(tmpDir, 'restore-point.ps1');
      fs.writeFileSync(rpScript, buildRestorePointPowerShellScript(rpOut), 'utf8');

      const rpExec = await runElevatedScript(rpScript);
      if (rpExec.canceled) {
        restorePointStatus = 'failed';
        restorePointMessage = 'Administrator permission was canceled before creating a restore point.';
        log('restore_point', restorePointMessage, { status: 'failed' });
        return {
          success: false,
          canceledByUser: true,
          restorePointStatus,
          restorePointMessage,
          outcomes: targets.map((t) => ({
            appId: t.id,
            appName: t.publicItem.name,
            status: 'canceled',
            message: 'Canceled because administrator permission was declined.',
          })),
          leftovers: [],
          logs,
          error: 'UAC_CANCELED',
        };
      }

      if (fs.existsSync(rpOut)) {
        try {
          const parsedRp = JSON.parse(fs.readFileSync(rpOut, 'utf8').replace(/^\uFEFF/, ''));
          restorePointStatus = parsedRp.status || 'failed';
          restorePointMessage = parsedRp.message || 'Restore point step finished.';
        } catch {
          restorePointStatus = 'failed';
          restorePointMessage = 'Could not verify System Restore point result.';
        }
      } else {
        restorePointStatus = 'failed';
        restorePointMessage = rpExec.stderr || 'Could not create System Restore point.';
      }
      log('restore_point', restorePointMessage, {
        status:
          restorePointStatus === 'created' || restorePointStatus === 'recent_exists'
            ? 'done'
            : 'failed',
      });
    }

    // Sequential uninstall loop — strictly one uninstaller at a time.
    for (let i = 0; i < targets.length; i++) {
      const rec = targets[i];
      const appName = rec.publicItem.name;
      const plan = planUninstallExecution(rec, { silent });

      if (!plan) {
        const msg = 'No safe official uninstaller command was found for this app.';
        outcomes.push({ appId: rec.id, appName, status: 'failed', message: msg });
        log('uninstall', `${appName}: ${msg}`, { appId: rec.id, status: 'failed' });
        continue;
      }

      log('uninstall', `Uninstalling ${appName} (${i + 1} of ${targets.length})...`, {
        appId: rec.id,
        status: 'running',
      });

      const stepOut = path.join(tmpDir, `step-${i}.json`);
      const stepScriptPath = path.join(tmpDir, `step-${i}.ps1`);
      const scriptText = buildUninstallStepPowerShellScript({
        ...plan,
        resultJsonPath: stepOut,
      });
      fs.writeFileSync(stepScriptPath, scriptText, 'utf8');

      let execCanceled = false;
      let execErrText = '';
      if (plan.requiresElevation && typeof runElevatedScript === 'function') {
        const elevated = await runElevatedScript(stepScriptPath);
        execCanceled = elevated.canceled;
        execErrText = elevated.stderr || elevated.error?.message || '';
      } else {
        const nonElev = await runPowerShellEncoded(scriptText, 180000);
        execErrText = nonElev.stderr || nonElev.error?.message || '';
      }

      if (execCanceled) {
        const msg = 'Administrator permission was canceled by the user.';
        outcomes.push({
          appId: rec.id,
          appName,
          status: 'canceled',
          method: plan.method,
          message: msg,
        });
        log('uninstall', `${appName}: ${msg}`, { appId: rec.id, status: 'failed' });
        continue;
      }

      let exitCode = -1;
      let stepErr = '';
      if (fs.existsSync(stepOut)) {
        try {
          const parsedStep = JSON.parse(fs.readFileSync(stepOut, 'utf8').replace(/^\uFEFF/, ''));
          exitCode = typeof parsedStep.exitCode === 'number' ? parsedStep.exitCode : -1;
          stepErr = parsedStep.error || '';
        } catch {
          stepErr = 'Uninstaller finished, but its status report could not be read.';
        }
      }

      const rebootRequired = exitCode === 3010;
      const userCanceledWizard = exitCode === 1602;
      const succeeded = exitCode === 0 || rebootRequired;

      if (succeeded) {
        const msg = rebootRequired
          ? 'Uninstalled successfully (restart your PC to finish removing locked files).'
          : 'Uninstalled successfully.';
        outcomes.push({
          appId: rec.id,
          appName,
          status: 'done',
          method: plan.method,
          exitCode,
          rebootRequired,
          message: msg,
        });
        log('uninstall', `${appName}: ${msg}`, { appId: rec.id, status: 'done' });

        // Give child installer cleanup processes a brief moment to release handles
        // before scanning for genuine leftover folders.
        if (process.platform === 'win32') {
          await new Promise((r) => setTimeout(r, 800));
        }

        // Scan allowlisted leftover locations for this newly uninstalled app.
        log('leftover_scan', `Checking for leftover files from ${appName}...`, {
          appId: rec.id,
          status: 'running',
        });
        const leftovers = discoverAppLeftovers(
          {
            appId: rec.id,
            appName,
            installLocation: rec.installLocation,
          },
          { activeInstallLocations: cachedAllInstallLocations }
        );
        const cachedAt = Date.now();
        for (const lft of leftovers) {
          cachedLeftoversById.set(lft.candidate.id, {
            ...lft,
            cachedAt,
            uninstalledAppInstallLocation: rec.installLocation,
          });
          aggregatedLeftovers.push(lft.candidate);
        }
        pruneLeftoversCache(cachedAt);
        log(
          'leftover_scan',
          leftovers.length > 0
            ? `Found ${leftovers.length} leftover ${leftovers.length === 1 ? 'item' : 'items'} for ${appName}.`
            : `No leftover folders found for ${appName}.`,
          { appId: rec.id, status: 'done' }
        );
      } else if (userCanceledWizard) {
        const msg = 'Uninstall was canceled inside the app’s uninstaller window.';
        outcomes.push({
          appId: rec.id,
          appName,
          status: 'canceled',
          method: plan.method,
          exitCode,
          message: msg,
        });
        log('uninstall', `${appName}: ${msg}`, { appId: rec.id, status: 'skipped' });
      } else {
        const msg = stepErr || execErrText || `Uninstaller exited with code ${exitCode}.`;
        outcomes.push({
          appId: rec.id,
          appName,
          status: 'failed',
          method: plan.method,
          exitCode,
          message: msg,
        });
        log('uninstall', `${appName}: ${msg}`, { appId: rec.id, status: 'failed' });
      }
    }

    const anySucceeded = outcomes.some((o) => o.status === 'done');
    const anyCanceled = outcomes.some((o) => o.status === 'canceled');
    return {
      success: anySucceeded,
      canceledByUser: !anySucceeded && anyCanceled,
      restorePointStatus,
      restorePointMessage,
      outcomes,
      leftovers: aggregatedLeftovers,
      logs,
    };
  } finally {
    uninstallInProgress = false;
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup failures.
    }
  }
}

/**
 * Safely previews or deletes user-approved leftover files/folders resolved
 * strictly from `cachedLeftoversById` (re-validating every path before deletion).
 * Automatically batches admin-protected leftovers (`Program Files`, `ProgramData`,
 * or paths returning `EPERM`/`EACCES`) into a single UAC-elevated cleanup step.
 *
 * @param {{ leftoverIds?: string[], dryRun?: boolean }} request
 * @param {{
 *   runElevatedScript?: (scriptPath: string) => Promise<{ error: Error | null, stderr: string, canceled: boolean }>,
 *   onProgress?: (event: object) => void,
 *   env?: NodeJS.ProcessEnv,
 * }} runtimeOpts
 */
async function cleanAppLeftovers(request = {}, runtimeOpts = {}) {
  const emit = typeof runtimeOpts.onProgress === 'function' ? runtimeOpts.onProgress : () => {};
  const runElevatedScript = runtimeOpts.runElevatedScript;
  const env = runtimeOpts.env || process.env;
  const dryRun = Boolean(request.dryRun);
  const ids = Array.from(
    new Set(
      Array.isArray(request.leftoverIds)
        ? request.leftoverIds.filter((id) => typeof id === 'string')
        : []
    )
  );

  const outcomes = [];
  const logs = [];
  let totalBytesFreed = 0;
  let totalItemsRemoved = 0;
  let totalSkippedLocked = 0;
  let canceledByUser = false;

  /** @type {Array<{ leftoverId: string, rec: object, canonicalPath: string, isFile: boolean, partialOutcomeIdx: number }>} */
  const needsElevationQueue = [];

  for (const leftoverId of ids) {
    const rec = cachedLeftoversById.get(leftoverId);
    if (!rec) {
      const msg = 'Leftover entry expired or was not found in server cache.';
      outcomes.push({
        leftoverId,
        displayPath: '(unknown)',
        status: 'skipped',
        bytesFreed: 0,
        itemsRemoved: 0,
        skippedLocked: 0,
        message: msg,
      });
      logs.push(`${leftoverId}: ${msg}`);
      continue;
    }

    // Re-validate canonical path & symlink / overlap safety immediately before acting.
    const check = validateLeftoverPath(rec.canonicalPath, {
      kind: rec.kind,
      activeInstallLocations: cachedAllInstallLocations,
      uninstalledAppInstallLocation: rec.uninstalledAppInstallLocation,
      env,
    });

    if (!check.safe || !check.canonicalPath) {
      const msg = `Blocked by safety check: ${check.reason || 'unsafe path'}`;
      outcomes.push({
        leftoverId,
        displayPath: rec.candidate.displayPath,
        status: 'skipped',
        bytesFreed: 0,
        itemsRemoved: 0,
        skippedLocked: 0,
        message: msg,
      });
      logs.push(`${rec.candidate.displayPath}: ${msg}`);
      continue;
    }

    if (dryRun) {
      const { sizeBytes, fileCount } = measurePathSafe(check.canonicalPath);
      totalBytesFreed += sizeBytes;
      totalItemsRemoved += fileCount;
      outcomes.push({
        leftoverId,
        displayPath: check.canonicalPath,
        status: 'done',
        bytesFreed: sizeBytes,
        itemsRemoved: fileCount,
        skippedLocked: 0,
        message: `Preview: ${fileCount} file(s) ready to remove.`,
      });
      continue;
    }

    const isFile = rec.kind === 'start_menu_shortcut';

    // Queue admin-protected locations directly for one combined elevated pass.
    if (isAdminLeftoverPath(check.canonicalPath, env) && typeof runElevatedScript === 'function') {
      const idx = outcomes.length;
      outcomes.push({
        leftoverId,
        displayPath: check.canonicalPath,
        status: 'skipped',
        bytesFreed: 0,
        itemsRemoved: 0,
        skippedLocked: 0,
        message: 'Waiting for administrator permission...',
      });
      needsElevationQueue.push({
        leftoverId,
        rec,
        canonicalPath: check.canonicalPath,
        isFile,
        partialOutcomeIdx: idx,
      });
      continue;
    }

    emit({
      type: 'leftover_clean',
      appId: rec.candidate.appId,
      status: 'running',
      message: `Removing leftover ${check.canonicalPath}...`,
    });

    const stats = deleteVerifiedPathSafe(check.canonicalPath);
    totalBytesFreed += stats.bytesFreed;
    totalItemsRemoved += stats.itemsRemoved;

    // If unprivileged deletion hit permissionDenied (EPERM/EACCES) and we can elevate,
    // retry remaining files in the combined administrator pass instead of falsely claiming they are locked.
    if (stats.permissionDenied > 0 && !stats.rootRemoved && typeof runElevatedScript === 'function') {
      const idx = outcomes.length;
      outcomes.push({
        leftoverId,
        displayPath: check.canonicalPath,
        status: stats.itemsRemoved > 0 ? 'partial' : 'skipped',
        bytesFreed: stats.bytesFreed,
        itemsRemoved: stats.itemsRemoved,
        skippedLocked: stats.skippedLocked,
        message: 'Retrying protected files with administrator permission...',
      });
      needsElevationQueue.push({
        leftoverId,
        rec,
        canonicalPath: check.canonicalPath,
        isFile,
        partialOutcomeIdx: idx,
      });
      continue;
    }

    const lockedCount = stats.skippedLocked + stats.permissionDenied;
    totalSkippedLocked += lockedCount;

    const status =
      stats.rootRemoved || lockedCount === 0
        ? 'done'
        : stats.itemsRemoved > 0
        ? 'partial'
        : 'skipped';
    const message =
      status === 'done'
        ? stats.itemsRemoved > 0
          ? `Removed ${stats.itemsRemoved} leftover file(s).`
          : 'Removed leftover folder.'
        : stats.permissionDenied > 0
        ? `Administrator permission required to remove ${stats.permissionDenied} protected file(s).`
        : `Removed ${stats.itemsRemoved} file(s); ${stats.skippedLocked} file(s) currently in use were skipped.`;

    outcomes.push({
      leftoverId,
      displayPath: check.canonicalPath,
      status,
      bytesFreed: stats.bytesFreed,
      itemsRemoved: stats.itemsRemoved,
      skippedLocked: lockedCount,
      message,
    });
    logs.push(`${check.canonicalPath}: ${message}`);
    emit({
      type: 'leftover_clean',
      appId: rec.candidate.appId,
      status: status === 'done' ? 'done' : 'skipped',
      message: `${check.canonicalPath}: ${message}`,
    });

    if (status === 'done') {
      cachedLeftoversById.delete(leftoverId);
    }
  }

  // Combined UAC-elevated cleanup pass for Program Files / ProgramData / permission-denied targets.
  if (!dryRun && needsElevationQueue.length > 0 && typeof runElevatedScript === 'function') {
    emit({
      type: 'leftover_clean',
      status: 'running',
      message: `Requesting administrator permission to remove ${needsElevationQueue.length} protected leftover item(s)...`,
    });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-leftover-elev-'));
    try {
      const outPath = path.join(tmpDir, 'leftover-result.json');
      const scriptPath = path.join(tmpDir, 'leftover-clean.ps1');
      const scriptText = buildElevatedLeftoverCleanupScript({
        resultJsonPath: outPath,
        targets: needsElevationQueue.map((item) => ({
          leftoverId: item.leftoverId,
          path: item.canonicalPath,
          isFile: item.isFile,
        })),
      });
      fs.writeFileSync(scriptPath, scriptText, 'utf8');

      const elevRes = await runElevatedScript(scriptPath);
      if (elevRes.canceled) {
        canceledByUser = true;
        for (const item of needsElevationQueue) {
          const prev = outcomes[item.partialOutcomeIdx];
          const msg = 'Administrator permission was canceled, so this protected leftover folder was not removed.';
          outcomes[item.partialOutcomeIdx] = {
            ...prev,
            status: prev.itemsRemoved > 0 ? 'partial' : 'skipped',
            message: msg,
          };
          logs.push(`${item.canonicalPath}: ${msg}`);
        }
      } else {
        let parsedRows = [];
        if (fs.existsSync(outPath)) {
          try {
            const parsed = JSON.parse(fs.readFileSync(outPath, 'utf8').replace(/^\uFEFF/, ''));
            const rows = parsed?.results;
            parsedRows = Array.isArray(rows) ? rows : rows ? [rows] : [];
          } catch {
            parsedRows = [];
          }
        }
        const byId = new Map(parsedRows.map((r) => [r.leftoverId, r]));

        for (const item of needsElevationQueue) {
          const prev = outcomes[item.partialOutcomeIdx];
          const row = byId.get(item.leftoverId);
          if (!row) {
            const msg = elevRes.stderr || 'Could not verify elevated leftover cleanup result.';
            outcomes[item.partialOutcomeIdx] = { ...prev, status: 'failed', message: msg };
            logs.push(`${item.canonicalPath}: ${msg}`);
            continue;
          }

          const addBytes = Number(row.bytesFreed) || 0;
          const addRemoved = Number(row.itemsRemoved) || 0;
          const elevLocked = Number(row.skippedLocked) || 0;
          const rootRemoved = Boolean(row.rootRemoved);

          totalBytesFreed += addBytes;
          totalItemsRemoved += addRemoved;
          totalSkippedLocked += prev.skippedLocked + elevLocked;

          const combinedBytes = prev.bytesFreed + addBytes;
          const combinedRemoved = prev.itemsRemoved + addRemoved;
          const combinedLocked = prev.skippedLocked + elevLocked;

          const status =
            rootRemoved || combinedLocked === 0
              ? 'done'
              : combinedRemoved > 0
              ? 'partial'
              : 'skipped';
          const message =
            status === 'done'
              ? combinedRemoved > 0
                ? `Removed ${combinedRemoved} leftover file(s) with administrator permission.`
                : 'Removed leftover folder with administrator permission.'
              : `Removed ${combinedRemoved} file(s); ${combinedLocked} file(s) still locked by Windows or a running process were skipped (restart your PC to clear remaining locks).`;

          outcomes[item.partialOutcomeIdx] = {
            leftoverId: item.leftoverId,
            displayPath: item.canonicalPath,
            status,
            bytesFreed: combinedBytes,
            itemsRemoved: combinedRemoved,
            skippedLocked: combinedLocked,
            message,
          };
          logs.push(`${item.canonicalPath}: ${message}`);
          emit({
            type: 'leftover_clean',
            appId: item.rec.candidate.appId,
            status: status === 'done' ? 'done' : 'skipped',
            message: `${item.canonicalPath}: ${message}`,
          });

          if (status === 'done') {
            cachedLeftoversById.delete(item.leftoverId);
          }
        }
      }
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Ignore temp cleanup failures.
      }
    }
  }

  return {
    success: outcomes.some((o) => o.status === 'done' || o.status === 'partial') || ids.length === 0,
    dryRun,
    ...(canceledByUser ? { canceledByUser: true } : {}),
    totalBytesFreed,
    totalItemsRemoved,
    totalSkippedLocked,
    outcomes,
    logs,
    ...(canceledByUser && !outcomes.some((o) => o.status === 'done' || o.status === 'partial')
      ? { error: 'UAC_CANCELED' }
      : {}),
  };
}

/**
 * Test-only helper allowing offline unit tests to seed or clear the server-side
 * in-memory app and leftover caches without executing PowerShell.
 */
function __setTestCaches({ apps = [], leftovers = [], allInstallLocations = [] } = {}) {
  cachedAppsById.clear();
  for (const a of apps) cachedAppsById.set(a.id, a);
  cachedLeftoversById.clear();
  for (const l of leftovers) cachedLeftoversById.set(l.candidate.id, l);
  cachedAllInstallLocations = [...allInstallLocations];
  uninstallInProgress = false;
}

module.exports = {
  PROTECTED_SHARED_VENDOR_DIRS,
  createOpaqueId,
  normalizeComparePath,
  normalizeAppNameKey,
  formatInstallDate,
  humanizeAppxName,
  cleanPublisherName,
  parseWingetListOutput,
  extractMsiProductCode,
  parseUninstallCommandLine,
  detectSupportsSilentUninstall,
  reconcileDiscoveredApps,
  hasUnsafePathPattern,
  validateLeftoverPath,
  deriveAppFolderCandidates,
  discoverAppLeftovers,
  isAdminLeftoverPath,
  buildElevatedLeftoverCleanupScript,
  deleteVerifiedPathSafe,
  planUninstallExecution,
  buildAppScanPowerShellScript,
  buildRestorePointPowerShellScript,
  buildUninstallStepPowerShellScript,
  scanInstalledApps,
  uninstallApps,
  cleanAppLeftovers,
  __setTestCaches,
};
