/**
 * @fileoverview Renderer-side Disk Usage & Safe Cleaner helper service.
 *
 * Provides pure byte-formatting, selection-summary computation, request
 * construction, and realistic browser-preview payloads when running outside
 * the Windows Electron desktop shell (`npm run dev`).
 */

import type {
  CleanupCategory,
  CleanupCategoryId,
  CleanupRiskTier,
  DiskCleanupCategoryOutcome,
  DiskCleanupRequest,
  DiskCleanupResult,
  DiskScanPayload,
  FolderUsageNode,
} from '../types/disk';

export interface CleanupSelectionSummary {
  selectedCount: number;
  totalBytes: number;
  totalItems: number;
  requiresElevation: boolean;
  highestRiskTier: CleanupRiskTier | null;
  elevatedCategoryTitles: string[];
}

const RISK_RANK: Record<CleanupRiskTier, number> = {
  safe: 1,
  moderate: 2,
  elevated: 3,
};

/**
 * Formats a byte count into a clean human-readable storage size string.
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx++;
  }
  if (unitIdx === 0) return `${Math.round(value)} B`;
  const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unitIdx]}`;
}

/**
 * Computes the percentage of drive space currently used (`0` to `100`).
 */
export function computeVolumeUsedPercent(totalBytes: number, usedBytes: number): number {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return 0;
  const pct = (Math.max(0, usedBytes) / totalBytes) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

/**
 * Returns the recommended initial category selection from a scan payload:
 * only categories flagged `defaultSelected` that actually have reclaimable space or items.
 */
export function getDefaultSelectedCategoryIds(categories: CleanupCategory[]): CleanupCategoryId[] {
  return categories
    .filter((cat) => cat.defaultSelected && (cat.reclaimableBytes > 0 || cat.itemCount > 0))
    .map((cat) => cat.id);
}

/**
 * Builds the default item-level selection map for inspectable categories
 * (`stale_driver_store`, `sdio_cache`, etc.).
 */
export function getDefaultSelectedItemIds(
  categories: CleanupCategory[]
): Partial<Record<CleanupCategoryId, string[]>> {
  const map: Partial<Record<CleanupCategoryId, string[]>> = {};
  for (const cat of categories) {
    if (cat.items && cat.items.length > 0) {
      map[cat.id] = cat.items.map((item) => item.id);
    }
  }
  return map;
}

/**
 * Computes exact estimated bytes, item count, UAC requirement, and highest risk
 * tier for the user's current category and item selection.
 */
export function computeCleanupSelectionSummary(
  categories: CleanupCategory[],
  selectedCategoryIds: CleanupCategoryId[],
  selectedItemIds: Partial<Record<CleanupCategoryId, string[]>> = {}
): CleanupSelectionSummary {
  const selectedSet = new Set(selectedCategoryIds);
  let selectedCount = 0;
  let totalBytes = 0;
  let totalItems = 0;
  let requiresElevation = false;
  let highestRiskTier: CleanupRiskTier | null = null;
  const elevatedCategoryTitles: string[] = [];

  for (const cat of categories) {
    if (!selectedSet.has(cat.id)) continue;

    let catBytes = cat.reclaimableBytes;
    let catItems = cat.itemCount;

    if (cat.items && cat.items.length > 0 && Array.isArray(selectedItemIds[cat.id])) {
      const chosenIds = new Set(selectedItemIds[cat.id]);
      const chosenItems = cat.items.filter((it) => chosenIds.has(it.id));
      if (chosenItems.length === 0) continue;
      catBytes = chosenItems.reduce((sum, it) => sum + it.sizeBytes, 0);
      catItems = chosenItems.reduce((sum, it) => sum + (it.itemCount ?? 1), 0);
    }

    selectedCount++;
    totalBytes += catBytes;
    totalItems += catItems;

    if (cat.requiresElevation) {
      requiresElevation = true;
      elevatedCategoryTitles.push(cat.title);
    }

    if (!highestRiskTier || RISK_RANK[cat.riskTier] > RISK_RANK[highestRiskTier]) {
      highestRiskTier = cat.riskTier;
    }
  }

  return {
    selectedCount,
    totalBytes,
    totalItems,
    requiresElevation,
    highestRiskTier,
    elevatedCategoryTitles,
  };
}

/**
 * Constructs a clean {@link DiskCleanupRequest} from current UI selection state,
 * including `specificItemIds` whenever a category supports per-item selection.
 */
export function buildCleanupRequest(
  categories: CleanupCategory[],
  selectedCategoryIds: CleanupCategoryId[],
  selectedItemIds: Partial<Record<CleanupCategoryId, string[]>>,
  dryRun: boolean
): DiskCleanupRequest {
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const effectiveIds: CleanupCategoryId[] = [];
  const specificItemIds: Partial<Record<CleanupCategoryId, string[]>> = {};

  for (const id of selectedCategoryIds) {
    const cat = categoryById.get(id);
    if (!cat) continue;
    if (cat.items && cat.items.length > 0 && Array.isArray(selectedItemIds[id])) {
      const chosen = selectedItemIds[id] ?? [];
      if (chosen.length === 0) continue;
      specificItemIds[id] = [...chosen];
    }
    effectiveIds.push(id);
  }

  return {
    categoryIds: effectiveIds,
    ...(Object.keys(specificItemIds).length > 0 ? { specificItemIds } : {}),
    dryRun,
  };
}

/**
 * Generates a realistic browser-preview {@link DiskScanPayload} when running
 * outside the Windows Electron desktop app (`npm run dev`).
 */
export function getPreviewDiskScanPayload(): DiskScanPayload {
  const now = new Date().toISOString();
  const GB = 1024 ** 3;
  const MB = 1024 ** 2;

  const categories: CleanupCategory[] = [
    {
      id: 'user_temp',
      title: 'Your Temporary Files',
      description: 'Leftover temporary files created by apps you use every day.',
      riskTier: 'safe',
      requiresElevation: false,
      defaultSelected: true,
      reclaimableBytes: Math.round(418 * MB),
      itemCount: 312,
      displayPaths: ['C:\\Users\\Demo\\AppData\\Local\\Temp'],
      safetyNote: 'Safe to remove. Files currently open by running apps are automatically skipped.',
    },
    {
      id: 'windows_temp',
      title: 'Windows Temporary Files',
      description: 'System temporary files stored in the Windows Temp folder.',
      riskTier: 'safe',
      requiresElevation: true,
      defaultSelected: true,
      reclaimableBytes: Math.round(142 * MB),
      itemCount: 64,
      displayPaths: ['C:\\Windows\\Temp'],
      safetyNote:
        'Safe to remove with administrator permission. Files currently used by Windows are safely skipped.',
    },
    {
      id: 'stale_driver_store',
      title: 'Old Unused Driver Backups',
      description: 'Older copies of third-party drivers kept in Windows after driver updates.',
      riskTier: 'moderate',
      requiresElevation: true,
      defaultSelected: false,
      reclaimableBytes: Math.round(1.62 * GB),
      itemCount: 2,
      displayPaths: ['C:\\Windows\\System32\\DriverStore\\FileRepository'],
      safetyNote:
        'Only removes old driver packages not used by any device. Active drivers are protected and never force-removed.',
      items: [
        {
          id: 'oem28.inf',
          label: 'NVIDIA — nv_dispi.inf',
          detail: 'Display adapters · v32.0.15.6094 · 08/14/2025 · oem28.inf',
          sizeBytes: Math.round(1.48 * GB),
          itemCount: 1,
          lastModified: '2025-08-14T00:00:00.000Z',
          publishedInfName: 'oem28.inf',
        },
        {
          id: 'oem19.inf',
          label: 'Realtek — hdxrt.inf',
          detail: 'Sound, video and game controllers · v6.0.9582.1 · 03/22/2025 · oem19.inf',
          sizeBytes: Math.round(143 * MB),
          itemCount: 1,
          lastModified: '2025-03-22T00:00:00.000Z',
          publishedInfName: 'oem19.inf',
        },
      ],
    },
    {
      id: 'sdio_cache',
      title: 'Downloaded Driver Packs',
      description: 'Downloaded driver installer packs saved by the Extra Driver Library.',
      riskTier: 'safe',
      requiresElevation: false,
      defaultSelected: false,
      reclaimableBytes: Math.round(690 * MB),
      itemCount: 1,
      displayPaths: ['C:\\SDIO\\drivers'],
      safetyNote: 'Safe to remove. You can always download these driver packs again later if needed.',
      items: [
        {
          id: 'DP_Video_nVIDIA-NT_25010.7z',
          label: 'DP_Video_nVIDIA-NT_25010.7z',
          detail: 'Downloaded driver pack',
          sizeBytes: Math.round(690 * MB),
          itemCount: 1,
          lastModified: '2026-11-18T12:00:00.000Z',
        },
      ],
    },
    {
      id: 'recycle_bin',
      title: 'Recycle Bin',
      description: 'Deleted files still sitting in your Windows Recycle Bin.',
      riskTier: 'moderate',
      requiresElevation: false,
      defaultSelected: false,
      reclaimableBytes: Math.round(285 * MB),
      itemCount: 19,
      displayPaths: ['Windows Recycle Bin'],
      safetyNote:
        'Permanently removes items currently in the Recycle Bin. Check your Recycle Bin first if you might still need anything.',
    },
    {
      id: 'crash_dumps_wer',
      title: 'Crash & Error Reports',
      description: 'Old Windows error logs and Blue Screen crash files.',
      riskTier: 'safe',
      requiresElevation: true,
      defaultSelected: false,
      reclaimableBytes: Math.round(54 * MB),
      itemCount: 11,
      displayPaths: [
        'C:\\Users\\Demo\\AppData\\Local\\CrashDumps',
        'C:\\ProgramData\\Microsoft\\Windows\\WER\\ReportArchive',
      ],
      safetyNote:
        'Safe to remove. Clearing these will also remove older crash reports shown in PC Health.',
    },
    {
      id: 'windows_update_cache',
      title: 'Windows Update Download Cache',
      description: 'Old Windows Update installer files that Windows downloaded earlier.',
      riskTier: 'elevated',
      requiresElevation: true,
      defaultSelected: false,
      reclaimableBytes: Math.round(920 * MB),
      itemCount: 47,
      displayPaths: ['C:\\Windows\\SoftwareDistribution\\Download'],
      safetyNote:
        'Briefly pauses Windows Update while clearing cached downloads, then starts it right back up.',
    },
    {
      id: 'gpu_shader_cache',
      title: 'Graphics & Game Cache',
      description:
        'Temporary graphics files saved by your video card and games to speed up loading.',
      riskTier: 'safe',
      requiresElevation: false,
      defaultSelected: false,
      reclaimableBytes: Math.round(512 * MB),
      itemCount: 84,
      displayPaths: [
        'C:\\Users\\Demo\\AppData\\Local\\D3DSCache',
        'C:\\Users\\Demo\\AppData\\Local\\NVIDIA\\DXCache',
      ],
      safetyNote:
        'Safe to remove. Games and apps rebuild these files automatically the next time you open them.',
    },
  ];

  const totalReclaimableBytes = categories.reduce((sum, cat) => sum + cat.reclaimableBytes, 0);

  return {
    scannedAt: now,
    status: 'preview',
    volumes: [
      {
        driveLetter: 'C:',
        label: 'Windows',
        fileSystem: 'NTFS',
        mediaType: 'NVMe',
        totalBytes: 1000 * GB,
        usedBytes: 642 * GB,
        freeBytes: 358 * GB,
        isSystemDrive: true,
      },
      {
        driveLetter: 'D:',
        label: 'Games & Media',
        fileSystem: 'NTFS',
        mediaType: 'SSD',
        totalBytes: 2000 * GB,
        usedBytes: 1180 * GB,
        freeBytes: 820 * GB,
        isSystemDrive: false,
      },
    ],
    categories,
    totalReclaimableBytes,
    warnings: [
      'Preview mode: showing sample storage data. Open the PatchBay Windows app to scan your actual drives.',
    ],
    scanStats: {
      durationMs: 1420,
      foldersChecked: 14,
      filesScanned: 540,
      skippedEntries: 0,
    },
  };
}

/**
 * Generates a realistic browser-preview {@link FolderUsageNode} tree when
 * running outside the Windows Electron desktop app.
 */
export function getPreviewFolderUsage(rootPath: string): FolderUsageNode {
  const GB = 1024 ** 3;
  const cleanRoot = rootPath.trim() || 'C:\\';
  return {
    name: cleanRoot,
    path: cleanRoot,
    sizeBytes: Math.round(486 * GB),
    fileCount: 142310,
    skippedCount: 4,
    durationMs: 3200,
    children: [
      {
        name: 'Program Files',
        path: `${cleanRoot.replace(/\\+$/, '')}\\Program Files`,
        sizeBytes: Math.round(198 * GB),
        fileCount: 64200,
        skippedCount: 1,
      },
      {
        name: 'Users',
        path: `${cleanRoot.replace(/\\+$/, '')}\\Users`,
        sizeBytes: Math.round(164 * GB),
        fileCount: 41850,
        skippedCount: 2,
      },
      {
        name: 'Windows',
        path: `${cleanRoot.replace(/\\+$/, '')}\\Windows`,
        sizeBytes: Math.round(38 * GB),
        fileCount: 29410,
        skippedCount: 1,
      },
      {
        name: 'ProgramData',
        path: `${cleanRoot.replace(/\\+$/, '')}\\ProgramData`,
        sizeBytes: Math.round(16 * GB),
        fileCount: 6850,
        skippedCount: 0,
      },
    ],
  };
}

/**
 * Handles cleanup requests in browser preview mode: computes exact dry-run
 * previews from the preview payload, while refusing real deletions honestly.
 */
export function runPreviewDiskCleanup(
  payload: DiskScanPayload,
  request: DiskCleanupRequest
): DiskCleanupResult {
  if (!request.dryRun) {
    return {
      success: false,
      dryRun: false,
      totalBytesFreed: 0,
      totalItemsRemoved: 0,
      totalSkippedLocked: 0,
      outcomes: [],
      logs: ['Cleaning files requires the PatchBay Windows desktop app.'],
      error: 'PREVIEW_MODE',
    };
  }

  const categoryById = new Map(payload.categories.map((c) => [c.id, c]));
  const outcomes: DiskCleanupCategoryOutcome[] = [];
  const logs: string[] = [];

  for (const catId of request.categoryIds) {
    const cat = categoryById.get(catId);
    if (!cat) continue;
    let bytes = cat.reclaimableBytes;
    let items = cat.itemCount;

    const chosen = request.specificItemIds?.[catId];
    if (cat.items && cat.items.length > 0 && Array.isArray(chosen)) {
      const chosenSet = new Set(chosen);
      const matched = cat.items.filter((it) => chosenSet.has(it.id));
      bytes = matched.reduce((sum, it) => sum + it.sizeBytes, 0);
      items = matched.reduce((sum, it) => sum + (it.itemCount ?? 1), 0);
    }

    const msg = `Preview: ${items} item(s) (${formatBytes(bytes)}) ready to remove.`;
    outcomes.push({
      categoryId: catId,
      status: 'done',
      bytesFreed: bytes,
      itemsRemoved: items,
      skippedLocked: 0,
      message: msg,
    });
    logs.push(`${cat.title}: ${msg}`);
  }

  return {
    success: outcomes.length > 0,
    dryRun: true,
    totalBytesFreed: outcomes.reduce((s, o) => s + o.bytesFreed, 0),
    totalItemsRemoved: outcomes.reduce((s, o) => s + o.itemsRemoved, 0),
    totalSkippedLocked: 0,
    outcomes,
    logs,
    ...(outcomes.length === 0 ? { error: 'NO_VALID_CATEGORIES' } : {}),
  };
}
