/**
 * @fileoverview Preview-first confirmation dialog before executing any real
 * disk cleanup pass. Displays exact selected categories, safety guardrails,
 * UAC prompt expectations, and Recycle Bin / Windows Update notices.
 */

import React from 'react';
import {
  AlertTriangle,
  Lock,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CleanupCategory,
  CleanupCategoryId,
  DiskCleanupResult,
} from '../../types/disk';
import {
  formatBytes,
  type CleanupSelectionSummary,
} from '../../services/diskCleanerService';

/** Props for {@link CleanupPreviewModal}. */
interface CleanupPreviewModalProps {
  open: boolean;
  isElectron: boolean;
  categories: CleanupCategory[];
  selectedCategoryIds: CleanupCategoryId[];
  selectedItemIds: Partial<Record<CleanupCategoryId, string[]>>;
  selectionSummary: CleanupSelectionSummary;
  dryRunResult: DiskCleanupResult | null;
  isCleaning: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Modal safety gate displayed before live file deletion begins.
 * Prefers exact `dryRunResult` totals when available and surfaces explicit
 * warnings for Recycle Bin, Windows Update service pauses, and UAC prompts.
 */
export const CleanupPreviewModal: React.FC<CleanupPreviewModalProps> = ({
  open,
  isElectron,
  categories,
  selectedCategoryIds,
  selectedItemIds,
  selectionSummary,
  dryRunResult,
  isCleaning,
  onCancel,
  onConfirm,
}) => {
  if (!open) return null;

  const selectedSet = new Set(selectedCategoryIds);
  const chosenCategories = categories.filter((c) => selectedSet.has(c.id));
  const includesRecycleBin = selectedSet.has('recycle_bin');
  const includesStaleDrivers = selectedSet.has('stale_driver_store');
  const includesWindowsUpdate = selectedSet.has('windows_update_cache');

  // Prefer verified dry-run totals over initial scan estimates whenever present.
  const estimatedBytes =
    dryRunResult && dryRunResult.dryRun && dryRunResult.success
      ? dryRunResult.totalBytesFreed
      : selectionSummary.totalBytes;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cleanup-confirm-title"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-xl rounded-lg border border-sky-500/35 bg-[#0A131F] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-sky-500/20 bg-[#070D14] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded border border-[#38BDF8]/40 bg-[#38BDF8]/10 flex items-center justify-center text-[#38BDF8]">
              <Trash2 className="w-4 h-4" />
            </div>
            <div>
              <h2 id="cleanup-confirm-title" className="text-sm font-bold text-white">
                Confirm Disk Cleanup
              </h2>
              <p className="text-[11px] text-slate-400">
                Review what will be removed before PatchBay touches any files.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isCleaning}
            aria-label="Close confirmation dialog"
            className="p-1.5 rounded hover:bg-white/10 text-slate-400 hover:text-white cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 max-h-[70vh] overflow-y-auto">
          {/* Estimated Total */}
          <div className="rounded-md border border-sky-500/25 bg-[#0B1624] px-4 py-3 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-slate-200">Estimated space to free up</div>
              <div className="text-[11px] text-slate-400">
                {dryRunResult?.dryRun
                  ? 'Verified by cleanup preview'
                  : 'Files currently open by Windows or apps will be safely skipped'}
              </div>
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-[#38BDF8]">
              {formatBytes(estimatedBytes)}
            </div>
          </div>

          {/* Selected Category Breakdown */}
          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-slate-300">Selected categories:</div>
            <div className="rounded border border-sky-500/20 bg-[#070D14] divide-y divide-sky-500/10">
              {chosenCategories.map((cat) => {
                const items = cat.items ?? [];
                const chosenIds = selectedItemIds[cat.id];
                const effectiveBytes =
                  items.length > 0 && Array.isArray(chosenIds)
                    ? items
                        .filter((i) => chosenIds.includes(i.id))
                        .reduce((s, i) => s + i.sizeBytes, 0)
                    : cat.reclaimableBytes;
                const effectiveCount =
                  items.length > 0 && Array.isArray(chosenIds)
                    ? chosenIds.length
                    : cat.itemCount;

                return (
                  <div
                    key={cat.id}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-100 flex items-center gap-1.5">
                        <span>{cat.title}</span>
                        {cat.requiresElevation && (
                          <Lock className="w-3 h-3 text-[#38BDF8] shrink-0" />
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {effectiveCount.toLocaleString()}{' '}
                        {effectiveCount === 1 ? 'item' : 'items'}
                      </div>
                    </div>
                    <span className="font-mono tabular-nums font-semibold text-slate-200 shrink-0">
                      {formatBytes(effectiveBytes)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Safety Callouts */}
          <div className="space-y-2 text-xs">
            {selectionSummary.requiresElevation && (
              <div className="rounded border border-[#38BDF8]/35 bg-[#38BDF8]/10 px-3.5 py-2.5 flex items-start gap-2.5 text-sky-100">
                <Lock className="w-4 h-4 text-[#38BDF8] shrink-0 mt-0.5" />
                <span>
                  You&apos;ll see one <strong>Windows administrator prompt</strong> to clean system
                  folders safely.
                </span>
              </div>
            )}

            {includesRecycleBin && (
              <div className="rounded border border-[#FBBF24]/40 bg-[#FBBF24]/10 px-3.5 py-2.5 flex items-start gap-2.5 text-amber-100">
                <AlertTriangle className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" />
                <span>
                  <strong>Recycle Bin selected:</strong> Files currently in your Recycle Bin will be
                  permanently deleted and cannot be restored from it.
                </span>
              </div>
            )}

            {includesWindowsUpdate && (
              <div className="rounded border border-[#FBBF24]/40 bg-[#FBBF24]/10 px-3.5 py-2.5 flex items-start gap-2.5 text-amber-100">
                <AlertTriangle className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" />
                <span>
                  <strong>Windows Update Cache:</strong> PatchBay will briefly pause Windows Update
                  while clearing cached downloads, then restart it automatically.
                </span>
              </div>
            )}

            {includesStaleDrivers && (
              <div className="rounded border border-[#34D399]/35 bg-[#34D399]/10 px-3.5 py-2.5 flex items-start gap-2.5 text-emerald-100">
                <ShieldCheck className="w-4 h-4 text-[#34D399] shrink-0 mt-0.5" />
                <span>
                  <strong>Active drivers protected:</strong> Only unused third-party driver backups
                  are removed, and PatchBay never force-removes active drivers.
                </span>
              </div>
            )}

            {!isElectron && (
              <div className="rounded border border-[#FBBF24]/40 bg-[#FBBF24]/10 px-3.5 py-2.5 flex items-start gap-2.5 text-amber-100">
                <AlertTriangle className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" />
                <span>
                  You&apos;re in <strong>web preview mode</strong>. Deleting real files requires the
                  PatchBay Windows desktop app.
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-sky-500/20 bg-[#070D14] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={isCleaning}
            className="h-9 px-4 rounded border border-sky-500/25 bg-[#0B1624] hover:border-slate-400 text-xs font-semibold text-slate-200 cursor-pointer disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isCleaning || !isElectron || chosenCategories.length === 0}
            className="h-9 px-4 inline-flex items-center gap-1.5 rounded bg-[#38BDF8] hover:bg-sky-300 disabled:bg-slate-800 disabled:text-slate-500 text-[#070D14] text-xs font-semibold cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{isCleaning ? 'Cleaning...' : 'Confirm & Free Up Space'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
