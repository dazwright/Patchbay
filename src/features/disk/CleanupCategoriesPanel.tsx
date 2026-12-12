/**
 * @fileoverview Allowlisted cleanup category checklist with risk badges,
 * read-only path transparency, interactive per-item checklists (for stale
 * Driver Store `oemXX.inf` backups & cached SDIO packs), and preview-first
 * cleanup controls.
 */

import React, { useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Eye,
  Folder,
  Lock,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { CleanupCategory, CleanupCategoryId, CleanupRiskTier } from '../../types/disk';
import {
  formatBytes,
  type CleanupSelectionSummary,
} from '../../services/diskCleanerService';

type RiskFilter = 'all' | CleanupRiskTier;

/** Props for {@link CleanupCategoriesPanel}. */
interface CleanupCategoriesPanelProps {
  categories: CleanupCategory[];
  selectedCategoryIds: CleanupCategoryId[];
  selectedItemIds: Partial<Record<CleanupCategoryId, string[]>>;
  selectionSummary: CleanupSelectionSummary;
  isElectron: boolean;
  isScanning: boolean;
  isAdminScanning?: boolean;
  isDryRunning: boolean;
  isCleaning: boolean;
  onToggleCategory: (id: CleanupCategoryId) => void;
  onToggleItem: (categoryId: CleanupCategoryId, itemId: string) => void;
  onSelectSafeDefaults: () => void;
  onClearSelection: () => void;
  onScanWithAdmin?: () => void;
  onRunDryRun: () => void;
  onOpenConfirmModal: () => void;
}

/** Visual badge styling and plain-English labels for each cleanup risk tier. */
const RISK_META: Record<
  CleanupRiskTier,
  { label: string; badgeClass: string; icon: React.ReactNode }
> = {
  safe: {
    label: 'Safe',
    badgeClass: 'border-[#34D399]/40 bg-[#34D399]/10 text-[#34D399]',
    icon: <ShieldCheck className="w-3 h-3" />,
  },
  moderate: {
    label: 'Review first',
    badgeClass: 'border-[#FBBF24]/40 bg-[#FBBF24]/10 text-[#FBBF24]',
    icon: <Shield className="w-3 h-3" />,
  },
  elevated: {
    label: 'Windows system',
    badgeClass: 'border-rose-500/40 bg-rose-500/10 text-rose-400',
    icon: <ShieldAlert className="w-3 h-3" />,
  },
};

/**
 * Interactive checklist of server-allowlisted cleanup categories.
 * Supports filtering by safety tier, expanding per-item checklists (such as
 * unused `oemXX.inf` backups and cached SDIO `.7z` packs), and triggering
 * preview-first dry runs before real cleanup.
 */
export const CleanupCategoriesPanel: React.FC<CleanupCategoriesPanelProps> = ({
  categories,
  selectedCategoryIds,
  selectedItemIds,
  selectionSummary,
  isElectron,
  isScanning,
  isAdminScanning = false,
  isDryRunning,
  isCleaning,
  onToggleCategory,
  onToggleItem,
  onSelectSafeDefaults,
  onClearSelection,
  onScanWithAdmin,
  onRunDryRun,
  onOpenConfirmModal,
}) => {
  const [riskFilter, setRiskFilter] = useState<RiskFilter>('all');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const busy = isScanning || isDryRunning || isCleaning;
  const selectedSet = new Set(selectedCategoryIds);

  const visibleCategories = categories.filter((cat) =>
    riskFilter === 'all' ? true : cat.riskTier === riskFilter
  );

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="space-y-4">
      {/* Filter & Quick Selection Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="Filter categories by safety level"
          className="inline-flex flex-wrap items-center gap-1.5"
        >
          {(
            [
              { id: 'all', label: `All (${categories.length})` },
              {
                id: 'safe',
                label: `Safe (${categories.filter((c) => c.riskTier === 'safe').length})`,
              },
              {
                id: 'moderate',
                label: `Review first (${categories.filter((c) => c.riskTier === 'moderate').length})`,
              },
              {
                id: 'elevated',
                label: `System (${categories.filter((c) => c.riskTier === 'elevated').length})`,
              },
            ] as const
          ).map((pill) => {
            const active = riskFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                aria-pressed={active}
                onClick={() => setRiskFilter(pill.id)}
                className={`h-7 px-2.5 rounded border text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'border-[#38BDF8]/50 bg-[#38BDF8]/15 text-[#38BDF8] font-semibold'
                    : 'border-sky-500/20 bg-[#070D14] text-slate-400 hover:text-slate-200'
                }`}
              >
                {pill.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy || categories.length === 0}
            onClick={onSelectSafeDefaults}
            className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-[#34D399]/35 bg-[#070D14] hover:border-[#34D399] text-[11px] font-semibold text-[#34D399] disabled:opacity-40 transition-colors cursor-pointer"
          >
            <Sparkles className="w-3 h-3" />
            <span>Select Recommended</span>
          </button>
          <button
            type="button"
            disabled={busy || selectedCategoryIds.length === 0}
            onClick={onClearSelection}
            className="h-7 px-2.5 rounded border border-sky-500/20 bg-[#070D14] hover:border-slate-400 text-[11px] font-semibold text-slate-300 disabled:opacity-40 transition-colors cursor-pointer"
          >
            Clear Selection
          </button>
        </div>
      </div>

      {/* Category Cards */}
      {visibleCategories.length === 0 ? (
        <div className="rounded-lg border border-sky-500/20 bg-[#070D14]/70 px-5 py-8 text-center text-xs text-slate-400">
          {isScanning
            ? 'Scanning approved temporary and cache folders...'
            : 'No cleanup categories match this filter.'}
        </div>
      ) : (
        <div className="space-y-2.5">
          {visibleCategories.map((cat) => {
            const isSelected = selectedSet.has(cat.id);
            const isExpanded = !!expandedIds[cat.id];
            const risk = RISK_META[cat.riskTier];
            const items = cat.items ?? [];
            const chosenItemIds = selectedItemIds[cat.id] ?? items.map((i) => i.id);
            const chosenItemSet = new Set(chosenItemIds);

            // For item-granular categories (stale Driver Store / SDIO packs),
            // compute displayed size & count strictly from checked sub-items.
            const effectiveBytes =
              items.length > 0 && isSelected
                ? items
                    .filter((i) => chosenItemSet.has(i.id))
                    .reduce((sum, i) => sum + i.sizeBytes, 0)
                : cat.reclaimableBytes;

            const effectiveCount =
              items.length > 0 && isSelected
                ? items.filter((i) => chosenItemSet.has(i.id)).length
                : cat.itemCount;

            return (
              <div
                key={cat.id}
                className={`rounded-lg border transition-colors ${
                  isSelected
                    ? 'border-[#38BDF8]/45 bg-[#0B1624]/95'
                    : 'border-sky-500/20 bg-[#0B1624]/65 hover:border-sky-500/35'
                }`}
              >
                <div className="p-4 flex items-start gap-3">
                  {/* Selection Checkbox */}
                  <input
                    type="checkbox"
                    checked={isSelected}
                    disabled={busy}
                    onChange={() => onToggleCategory(cat.id)}
                    aria-label={`Select ${cat.title}`}
                    className="mt-0.5 h-4 w-4 rounded border-sky-500/40 bg-[#070D14] accent-[#38BDF8] cursor-pointer shrink-0 disabled:opacity-50"
                  />

                  {/* Main Metadata */}
                  <div className="flex-1 min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-white">{cat.title}</span>

                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-semibold ${risk.badgeClass}`}
                      >
                        {risk.icon}
                        <span>{risk.label}</span>
                      </span>

                      {cat.requiresElevation && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-sky-500/30 bg-[#070D14] text-[10px] font-semibold text-slate-300">
                          <Lock className="w-2.5 h-2.5 text-[#38BDF8]" />
                          <span>Admin needed</span>
                        </span>
                      )}
                    </div>

                    <p className="text-xs text-slate-300 leading-relaxed">{cat.description}</p>
                    <p className="text-[11px] text-slate-400 leading-relaxed">{cat.safetyNote}</p>

                    {cat.warning && (
                      <div className="flex flex-wrap items-center gap-2 mt-1">
                        <div className="inline-flex items-center gap-1.5 text-[11px] text-[#FBBF24] bg-[#FBBF24]/10 border border-[#FBBF24]/30 rounded px-2 py-1">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span>{cat.warning}</span>
                        </div>
                        {isElectron &&
                          onScanWithAdmin &&
                          /administrator permission is needed/i.test(cat.warning) && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={onScanWithAdmin}
                              className="h-6 px-2.5 inline-flex items-center gap-1 rounded border border-[#FBBF24]/45 bg-[#070D14] hover:bg-[#FBBF24]/15 disabled:opacity-40 text-[11px] font-semibold text-[#FBBF24] transition-colors cursor-pointer"
                            >
                              <Lock className="w-2.5 h-2.5" />
                              <span>{isAdminScanning ? 'Checking...' : 'Scan as Admin'}</span>
                            </button>
                          )}
                      </div>
                    )}

                    {/* Expand / Inspect Details Button */}
                    {(cat.displayPaths.length > 0 || items.length > 0) && (
                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => toggleExpanded(cat.id)}
                          aria-expanded={isExpanded}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#38BDF8] hover:text-sky-300 cursor-pointer"
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {items.length > 0
                              ? `${isExpanded ? 'Hide' : 'Inspect'} ${items.length} ${
                                  items.length === 1 ? 'item' : 'items'
                                } & folder paths`
                              : `${isExpanded ? 'Hide' : 'Show'} checked folder paths`}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Right Size & Count Telemetry */}
                  <div className="text-right font-mono tabular-nums shrink-0">
                    <div
                      className={`text-sm font-bold ${
                        effectiveBytes > 0 ? 'text-white' : 'text-slate-500'
                      }`}
                    >
                      {formatBytes(effectiveBytes)}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {effectiveCount.toLocaleString()}{' '}
                      {effectiveCount === 1 ? 'item' : 'items'}
                    </div>
                  </div>
                </div>

                {/* Expanded Read-Only Paths + Interactive Per-Item Checklist */}
                {isExpanded && (
                  <div className="border-t border-sky-500/15 bg-[#070D14]/75 px-4 py-3 space-y-3">
                    {items.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] text-slate-400">
                          <span className="font-semibold text-slate-200">
                            Individual items ({chosenItemIds.length} of {items.length} selected)
                          </span>
                          {!isSelected && (
                            <span>Check the category above to include these items.</span>
                          )}
                        </div>

                        <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                          {items.map((item) => {
                            const itemChecked = chosenItemSet.has(item.id);
                            return (
                              <label
                                key={item.id}
                                className="flex items-start justify-between gap-3 rounded border border-sky-500/15 bg-[#0A131F] px-3 py-2 cursor-pointer hover:border-sky-500/35"
                              >
                                <div className="flex items-start gap-2.5 min-w-0">
                                  <input
                                    type="checkbox"
                                    checked={itemChecked}
                                    disabled={busy}
                                    onChange={() => onToggleItem(cat.id, item.id)}
                                    aria-label={`Include ${item.label}`}
                                    className="mt-0.5 h-3.5 w-3.5 rounded accent-[#38BDF8] cursor-pointer shrink-0"
                                  />
                                  <div className="min-w-0">
                                    <div className="text-xs font-semibold text-slate-100 truncate">
                                      {item.label}
                                    </div>
                                    {item.detail && (
                                      <div className="text-[11px] font-mono text-slate-400 break-all">
                                        {item.detail}
                                      </div>
                                    )}
                                  </div>
                                </div>
                                <span className="text-xs font-mono tabular-nums text-[#38BDF8] font-semibold shrink-0">
                                  {formatBytes(item.sizeBytes)}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {cat.displayPaths.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-semibold text-slate-400">
                          Approved locations checked:
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {cat.displayPaths.map((p) => (
                            <span
                              key={p}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-sky-500/15 bg-[#0A131F] text-[11px] font-mono text-slate-300 break-all"
                            >
                              <Folder className="w-3 h-3 text-slate-400 shrink-0" />
                              <span>{p}</span>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Preview-First Action Footer */}
      <div className="rounded-lg border border-sky-500/30 bg-[#070D14]/95 p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-0.5">
          <div className="text-xs font-semibold text-white">
            {selectionSummary.selectedCount > 0 ? (
              <>
                {selectionSummary.selectedCount}{' '}
                {selectionSummary.selectedCount === 1 ? 'category' : 'categories'} selected ·{' '}
                <span className="font-mono tabular-nums text-[#38BDF8]">
                  {formatBytes(selectionSummary.totalBytes)}
                </span>{' '}
                ({selectionSummary.totalItems.toLocaleString()}{' '}
                {selectionSummary.totalItems === 1 ? 'item' : 'items'})
              </>
            ) : (
              'Select one or more categories above to preview or clean'
            )}
          </div>
          <div className="text-[11px] text-slate-400">
            {selectionSummary.requiresElevation
              ? 'Includes system folders — Windows will show one administrator prompt when you confirm.'
              : 'Preview checks exact file counts and sizes without deleting anything.'}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || selectionSummary.selectedCount === 0}
            onClick={onRunDryRun}
            className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded border border-[#38BDF8]/45 bg-[#0B1624] hover:bg-[#38BDF8]/15 disabled:opacity-40 text-[#38BDF8] text-xs font-semibold transition-colors cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>{isDryRunning ? 'Previewing...' : 'Preview Cleanup'}</span>
          </button>

          <button
            type="button"
            disabled={busy || selectionSummary.selectedCount === 0}
            onClick={onOpenConfirmModal}
            className="h-9 px-4 inline-flex items-center gap-1.5 rounded bg-[#38BDF8] hover:bg-sky-300 disabled:bg-slate-800 disabled:text-slate-500 text-[#070D14] text-xs font-semibold transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{isCleaning ? 'Cleaning...' : 'Clean Selected...'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
