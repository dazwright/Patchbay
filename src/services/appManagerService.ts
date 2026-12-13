/**
 * @fileoverview Renderer service for Section 4 (Installed Apps Manager).
 *
 * Provides pure filtering, sorting, driver cross-linking, safety badge metadata,
 * and a realistic browser-preview dataset (used ONLY when running `npm run dev`
 * outside Electron, never in packaged Electron builds).
 */

import type { DriverItem } from '../types/driver';
import type {
  AppLeftoverCleanupRequest,
  AppLeftoverCleanupResult,
  AppSafetyTier,
  AppSource,
  AppUninstallRequest,
  AppUninstallResult,
  InstalledAppItem,
  InstalledAppsScanPayload,
  LeftoverKind,
} from '../types/apps';

/** Quick-filter presets displayed above the Installed Apps table. */
export type AppQuickFilter = 'all' | 'bloatware' | 'large' | 'store' | 'runtimes' | 'drivers';

/** Sortable table columns in `AppListTable`. */
export type AppSortField = 'name' | 'size' | 'installDate' | 'safety';

/** Column sort direction used by `AppListTable` and {@link filterAndSortApps}. */
export type SortDirection = 'asc' | 'desc';

/** Minimum estimated disk footprint (500 MB) required to match the `large` quick filter. */
const LARGE_APP_THRESHOLD_BYTES = 500 * 1024 * 1024; // 500 MB

/**
 * Ascending safety-sort priority: surfaces easiest-to-remove bloatware first and
 * keeps protected Windows system apps pinned to the bottom.
 */
const SAFETY_SORT_WEIGHT: Record<AppSafetyTier, number> = {
  bloatware_oem: 1,
  safe_to_remove: 2,
  unknown: 3,
  driver_suite: 4,
  shared_runtime: 5,
  system_critical: 6,
};

/** Visual and plain-English presentation metadata for each {@link AppSafetyTier}. */
export interface SafetyTierMeta {
  label: string;
  shortLabel: string;
  tone: 'amber' | 'emerald' | 'sky' | 'rose' | 'slate';
  badgeClass: string;
  bannerClass: string;
  needsLoudWarning: boolean;
}

/** Returns plain-English badge & warning styling for an app's safety verdict. */
export function getSafetyTierMeta(tier: AppSafetyTier): SafetyTierMeta {
  switch (tier) {
    case 'bloatware_oem':
      return {
        label: 'OEM / Bloatware — Safe to Remove',
        shortLabel: 'Bloatware / OEM',
        tone: 'amber',
        badgeClass: 'bg-[#FBBF24]/15 text-[#FBBF24] border-[#FBBF24]/40',
        bannerClass: 'border-[#FBBF24]/35 bg-[#FBBF24]/10 text-amber-100',
        needsLoudWarning: false,
      };
    case 'safe_to_remove':
      return {
        label: 'Safe to Remove',
        shortLabel: 'Safe to Remove',
        tone: 'emerald',
        badgeClass: 'bg-[#34D399]/15 text-[#34D399] border-[#34D399]/40',
        bannerClass: 'border-[#34D399]/30 bg-[#34D399]/10 text-emerald-100',
        needsLoudWarning: false,
      };
    case 'driver_suite':
      return {
        label: 'Hardware / Driver Suite',
        shortLabel: 'Driver Suite',
        tone: 'sky',
        badgeClass: 'bg-[#38BDF8]/15 text-[#38BDF8] border-[#38BDF8]/40',
        bannerClass: 'border-[#38BDF8]/40 bg-[#38BDF8]/10 text-sky-100',
        needsLoudWarning: true,
      };
    case 'shared_runtime':
      return {
        label: 'Shared Runtime — Keep Unless Sure',
        shortLabel: 'Shared Runtime',
        tone: 'amber',
        badgeClass: 'bg-orange-500/15 text-orange-300 border-orange-400/45',
        bannerClass: 'border-orange-400/45 bg-orange-500/10 text-orange-100',
        needsLoudWarning: true,
      };
    case 'system_critical':
      return {
        label: 'Protected Windows System App',
        shortLabel: 'System Protected',
        tone: 'rose',
        badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/45',
        bannerClass: 'border-rose-500/45 bg-rose-500/15 text-rose-100',
        needsLoudWarning: true,
      };
    case 'unknown':
    default:
      return {
        label: 'Unrecognized — Review Before Removing',
        shortLabel: 'Unknown',
        tone: 'slate',
        badgeClass: 'bg-slate-700/40 text-slate-300 border-slate-600/60',
        bannerClass: 'border-slate-600/50 bg-slate-800/40 text-slate-200',
        needsLoudWarning: false,
      };
  }
}

/** Returns short CAD pill text and styling for an app's discovery source. */
export function getSourceBadgeMeta(source: AppSource): { label: string; className: string } {
  switch (source) {
    case 'winget_matched':
      return {
        label: 'WINGET',
        className: 'bg-[#38BDF8]/10 text-[#38BDF8] border-[#38BDF8]/35',
      };
    case 'store_appx':
      return {
        label: 'STORE',
        className: 'bg-indigo-500/15 text-indigo-300 border-indigo-400/35',
      };
    case 'msi':
      return {
        label: 'MSI',
        className: 'bg-teal-500/15 text-teal-300 border-teal-400/35',
      };
    case 'win32':
    default:
      return {
        label: 'WIN32',
        className: 'bg-slate-700/40 text-slate-300 border-slate-600/50',
      };
  }
}

/** Returns a plain-English label for each allowlisted leftover artifact kind. */
export function getLeftoverKindLabel(kind: LeftoverKind): string {
  switch (kind) {
    case 'install_dir':
      return 'Install Folder';
    case 'appdata_local':
      return 'Local AppData';
    case 'appdata_roaming':
      return 'Roaming AppData';
    case 'program_data':
      return 'ProgramData';
    case 'start_menu_shortcut':
      return 'Start Menu Shortcut';
    default:
      return 'Leftover File';
  }
}

/**
 * Cross-links discovered driver suites (`NVIDIA`, `AMD`, `Intel`, `Realtek`, etc.)
 * to matching hardware driver nodes from Section 01 (`Drivers`) so users can
 * inspect the underlying driver before removing companion software.
 */
export function correlateAppsWithDrivers(
  apps: InstalledAppItem[],
  drivers: DriverItem[]
): InstalledAppItem[] {
  if (!drivers || drivers.length === 0) return apps;
  return apps.map((app) => {
    if (app.matchedDriverId) return app;
    const hint = (app.matchedDriverHint || '').trim().toLowerCase();
    if (!hint && app.safetyTier !== 'driver_suite') return app;

    const searchToken = hint || app.publisher.split(/\s+/)[0]?.toLowerCase() || '';
    // Ignore 1–2 char tokens (e.g. "HP") to avoid accidental substring matches across unrelated drivers.
    if (searchToken.length < 3) return app;

    const matched = drivers.find((d) => {
      const hay = `${d.name} ${d.manufacturer} ${d.busLane}`.toLowerCase();
      return hay.includes(searchToken);
    });

    return matched ? { ...app, matchedDriverId: matched.id } : app;
  });
}

/** Applies search text, quick filter tabs, and deterministic column sorting. */
export function filterAndSortApps(
  apps: InstalledAppItem[],
  opts: {
    query: string;
    quickFilter: AppQuickFilter;
    sortField: AppSortField;
    sortDir: SortDirection;
  }
): InstalledAppItem[] {
  const q = opts.query.trim().toLowerCase();

  const filtered = apps.filter((app) => {
    if (opts.quickFilter === 'bloatware' && app.safetyTier !== 'bloatware_oem') return false;
    if (
      opts.quickFilter === 'large' &&
      (typeof app.estimatedSizeBytes !== 'number' ||
        app.estimatedSizeBytes < LARGE_APP_THRESHOLD_BYTES)
    ) {
      return false;
    }
    if (opts.quickFilter === 'store' && app.source !== 'store_appx') return false;
    if (opts.quickFilter === 'runtimes' && app.safetyTier !== 'shared_runtime') return false;
    if (opts.quickFilter === 'drivers' && app.safetyTier !== 'driver_suite') return false;

    if (!q) return true;
    const hay = `${app.name} ${app.publisher} ${app.wingetId || ''} ${app.explanation.summary}`.toLowerCase();
    return hay.includes(q);
  });

  const dir = opts.sortDir === 'asc' ? 1 : -1;
  return [...filtered].sort((a, b) => {
    if (opts.sortField === 'size') {
      const diff = (a.estimatedSizeBytes || 0) - (b.estimatedSizeBytes || 0);
      return diff !== 0 ? diff * dir : a.name.localeCompare(b.name);
    }
    if (opts.sortField === 'installDate') {
      const da = a.installDate || '';
      const db = b.installDate || '';
      const diff = da.localeCompare(db);
      return diff !== 0 ? diff * dir : a.name.localeCompare(b.name);
    }
    if (opts.sortField === 'safety') {
      const diff = SAFETY_SORT_WEIGHT[a.safetyTier] - SAFETY_SORT_WEIGHT[b.safetyTier];
      return diff !== 0 ? diff * dir : a.name.localeCompare(b.name);
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) * dir;
  });
}

// ---------------------------------------------------------------------------
// Browser-Only Preview Dataset (NEVER used when __ELECTRON_BUILD__ is true)
// ---------------------------------------------------------------------------

const PREVIEW_APPS: InstalledAppItem[] = [
  {
    id: 'app_preview_mcafee01',
    name: 'McAfee LiveSafe',
    publisher: 'McAfee, LLC',
    version: '16.0.128',
    installDate: '2026-08-14',
    estimatedSizeBytes: 642 * 1024 * 1024,
    source: 'win32',
    installLocation: 'C:\\Program Files\\McAfee\\MSC',
    supportsSilentUninstall: false,
    category: 'bloatware',
    safetyTier: 'bloatware_oem',
    explanation: {
      summary:
        'Preinstalled McAfee antivirus or browser add-on commonly bundled with new Windows PCs.',
      removalImpact:
        'Safe to remove if you use built-in Windows Security (which activates automatically once third-party antivirus is removed) or another antivirus.',
      confidence: 'curated',
      matchedRuleName: 'mcafee-bloatware',
    },
    isProtectedSystemApp: false,
  },
  {
    id: 'app_preview_armoury02',
    name: 'Armoury Crate',
    publisher: 'ASUSTeK Computer Inc.',
    version: '5.9.9.0',
    installDate: '2026-09-02',
    estimatedSizeBytes: 890 * 1024 * 1024,
    source: 'win32',
    installLocation: 'C:\\Program Files\\ASUS\\ARMOURY CRATE',
    supportsSilentUninstall: true,
    category: 'oem_utility',
    safetyTier: 'bloatware_oem',
    explanation: {
      summary: 'ASUS manufacturer utility for PC promos, fan profiles, and RGB lighting.',
      removalImpact:
        'Safe to remove if you do not use ASUS fan or RGB controls; Windows runs fine without it.',
      confidence: 'curated',
      matchedRuleName: 'oem-asus-suite',
    },
    isProtectedSystemApp: false,
  },
  {
    id: 'app_preview_bingnews03',
    name: 'Microsoft News',
    publisher: 'Microsoft Corporation',
    version: '4.55.62231.0',
    installDate: '2026-07-01',
    estimatedSizeBytes: 58 * 1024 * 1024,
    source: 'store_appx',
    appxPackageFullName: 'Microsoft.BingNews_4.55.62231.0_x64__8wekyb3d8bbwe',
    supportsSilentUninstall: true,
    category: 'bloatware',
    safetyTier: 'bloatware_oem',
    explanation: {
      summary: 'Preinstalled promotional app, casual game, or news widget bundled with Windows.',
      removalImpact:
        'Completely safe to remove. You can always reinstall it free from the Microsoft Store later.',
      confidence: 'curated',
      matchedRuleName: 'store-bloatware-games-promos',
    },
    isProtectedSystemApp: false,
  },
  {
    id: 'app_preview_nvidia04',
    name: 'NVIDIA Graphics Driver 566.36',
    publisher: 'NVIDIA Corporation',
    version: '566.36',
    installDate: '2026-11-18',
    estimatedSizeBytes: 1420 * 1024 * 1024,
    source: 'win32',
    installLocation: 'C:\\Program Files\\NVIDIA Corporation',
    supportsSilentUninstall: true,
    category: 'driver_suite',
    safetyTier: 'driver_suite',
    matchedDriverHint: 'NVIDIA',
    explanation: {
      summary:
        'NVIDIA graphics driver or companion utility that controls display output, 3D performance, and GPU features.',
      removalImpact:
        'Uninstalling the core NVIDIA Graphics Driver can reset your display resolution until a driver is reinstalled. Companion apps like GeForce Experience are optional.',
      confidence: 'curated',
      matchedRuleName: 'nvidia-driver-suite',
    },
    isProtectedSystemApp: false,
  },
  {
    id: 'app_preview_vcpp05',
    name: 'Microsoft Visual C++ 2015-2022 Redistributable (x64)',
    publisher: 'Microsoft Corporation',
    version: '14.40.33810.0',
    installDate: '2026-10-04',
    estimatedSizeBytes: 24 * 1024 * 1024,
    source: 'winget_matched',
    wingetId: 'Microsoft.VCRedist.2015+.x64',
    supportsSilentUninstall: true,
    category: 'runtime',
    safetyTier: 'shared_runtime',
    explanation: {
      summary:
        'Shared Microsoft C++ code library used behind the scenes by many Windows apps and PC games.',
      removalImpact:
        'Removing this often causes games and desktop apps to fail with "VCRUNTIME140.dll / MSVCP140.dll missing" errors. Keep installed.',
      confidence: 'curated',
      matchedRuleName: 'vcpp-redistributable',
    },
    isProtectedSystemApp: false,
  },
  {
    id: 'app_preview_steam06',
    name: 'Steam',
    publisher: 'Valve Corporation',
    version: '2.10.91.91',
    installDate: '2026-06-12',
    estimatedSizeBytes: 1250 * 1024 * 1024,
    source: 'winget_matched',
    wingetId: 'Valve.Steam',
    installLocation: 'C:\\Program Files (x86)\\Steam',
    supportsSilentUninstall: true,
    category: 'gaming',
    safetyTier: 'safe_to_remove',
    explanation: {
      summary: 'PC game store and launcher used to download, update, and play games.',
      removalImpact:
        'Safe to remove, though uninstalling a game launcher may also remove locally downloaded games in its library folder. Purchases stay on your account.',
      confidence: 'curated',
      matchedRuleName: 'game-launchers',
    },
    isProtectedSystemApp: false,
  },
  {
    id: 'app_preview_vscode07',
    name: 'Microsoft Visual Studio Code',
    publisher: 'Microsoft Corporation',
    version: '1.96.2',
    installDate: '2026-12-01',
    estimatedSizeBytes: 412 * 1024 * 1024,
    source: 'winget_matched',
    wingetId: 'Microsoft.VisualStudioCode',
    installLocation: 'C:\\Users\\Preview\\AppData\\Local\\Programs\\Microsoft VS Code',
    supportsSilentUninstall: true,
    category: 'developer',
    safetyTier: 'safe_to_remove',
    explanation: {
      summary: 'Software development editor, terminal, container, or coding utility.',
      removalImpact:
        'Safe to remove if you no longer need it. Your source code folders are left untouched.',
      confidence: 'curated',
      matchedRuleName: 'developer-tools',
    },
    isProtectedSystemApp: false,
  },
  {
    id: 'app_preview_plotter08',
    name: 'Acme Plotter Spooler',
    publisher: 'Acme Instruments',
    version: '3.2.1',
    installDate: '2026-05-20',
    estimatedSizeBytes: 86 * 1024 * 1024,
    source: 'msi',
    installLocation: 'C:\\Program Files\\Acme Instruments\\Plotter Spooler',
    supportsSilentUninstall: true,
    category: 'other',
    safetyTier: 'unknown',
    explanation: {
      summary:
        'Windows desktop program by Acme Instruments. Windows describes it as: "USB CAD blueprint spooling utility".',
      removalImpact:
        'Not in PatchBay’s built-in list. If you recognize installing this program and no longer need it, it is usually safe to uninstall.',
      confidence: 'metadata',
    },
    isProtectedSystemApp: false,
  },
  {
    id: 'app_preview_store09',
    name: 'Microsoft Store',
    publisher: 'Microsoft Corporation',
    version: '22408.1401.3.0',
    source: 'store_appx',
    appxPackageFullName: 'Microsoft.WindowsStore_22408.1401.3.0_x64__8wekyb3d8bbwe',
    supportsSilentUninstall: true,
    category: 'system',
    safetyTier: 'system_critical',
    explanation: {
      summary: 'Core Microsoft Store component used by Windows to install and update built-in apps.',
      removalImpact:
        'Removing this can break Microsoft Store downloads, Winget, and built-in Windows app updates.',
      confidence: 'curated',
      matchedRuleName: 'windows-store-core',
    },
    isProtectedSystemApp: true,
  },
];

/** Builds a browser-only preview payload respecting the `includeSystemApps` toggle. */
export function getPreviewInstalledAppsPayload(
  opts?: { includeSystemApps?: boolean }
): InstalledAppsScanPayload {
  const includeSystemApps = Boolean(opts?.includeSystemApps);
  const apps = includeSystemApps
    ? PREVIEW_APPS
    : PREVIEW_APPS.filter((a) => !a.isProtectedSystemApp);
  const protectedHiddenCount = includeSystemApps
    ? 0
    : PREVIEW_APPS.filter((a) => a.isProtectedSystemApp).length;

  return {
    scannedAt: new Date().toISOString(),
    status: 'preview',
    apps,
    totalInstalledCount: apps.length,
    bloatwareCount: apps.filter((a) => a.safetyTier === 'bloatware_oem').length,
    protectedHiddenCount,
    totalEstimatedBytes: apps.reduce((sum, a) => sum + (a.estimatedSizeBytes || 0), 0),
    wingetAvailable: true,
    warnings: [
      'Browser preview mode: showing sample installed apps. Launch the PatchBay Windows desktop app to scan and uninstall your real programs.',
    ],
    scanStats: {
      durationMs: 42,
      win32Count: 6,
      storeCount: 2,
      wingetMatchedCount: 3,
      protectedHiddenCount,
    },
  };
}

/** Honest browser-preview block for `uninstallApps`. */
export function runPreviewUninstallBlocked(request: AppUninstallRequest): AppUninstallResult {
  return {
    success: false,
    outcomes: request.appIds.map((appId) => {
      const app = PREVIEW_APPS.find((a) => a.id === appId);
      return {
        appId,
        appName: app?.name || 'Sample App',
        status: 'skipped',
        message: 'Live uninstalling is disabled in browser preview mode. Open the PatchBay Windows desktop app to uninstall programs.',
      };
    }),
    leftovers: [],
    logs: ['Browser preview mode cannot run Windows uninstallers.'],
    error: 'WEB_PREVIEW_READ_ONLY',
  };
}

/** Honest browser-preview block for `cleanAppLeftovers`. */
export function runPreviewLeftoverCleanBlocked(
  request: AppLeftoverCleanupRequest
): AppLeftoverCleanupResult {
  return {
    success: false,
    dryRun: Boolean(request.dryRun),
    totalBytesFreed: 0,
    totalItemsRemoved: 0,
    totalSkippedLocked: 0,
    outcomes: [],
    logs: ['Browser preview mode cannot modify files on disk.'],
    error: 'WEB_PREVIEW_READ_ONLY',
  };
}
