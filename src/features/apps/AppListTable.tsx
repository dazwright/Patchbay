/**
 * @fileoverview Searchable, sortable Installed Apps CAD table with source pills,
 * plain-English safety verdicts, estimated sizes, and batch-queue checkboxes.
 */

import React from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  CheckSquare,
  ShieldAlert,
  Square,
} from 'lucide-react';
import type { InstalledAppItem } from '../../types/apps';
import { formatBytes } from '../../services/diskCleanerService';
import {
  getSafetyTierMeta,
  getSourceBadgeMeta,
  type AppSortField,
  type SortDirection,
} from '../../services/appManagerService';

/** Props for {@link AppListTable}. */
interface AppListTableProps {
  apps: InstalledAppItem[];
  selectedAppId: string | null;
  queuedAppIds: string[];
  sortField: AppSortField;
  sortDir: SortDirection;
  onSelectApp: (appId: string) => void;
  onToggleQueue: (appId: string) => void;
  onChangeSort: (field: AppSortField) => void;
}

/** Sortable CAD data table rendering discovered apps with queue selection and safety badges. */
export const AppListTable: React.FC<AppListTableProps> = ({
  apps,
  selectedAppId,
  queuedAppIds,
  sortField,
  sortDir,
  onSelectApp,
  onToggleQueue,
  onChangeSort,
}) => {
  /** Renders the active sort direction chevron when `field` is the current sort column. */
  const renderSortIcon = (field: AppSortField) => {
    if (sortField !== field) return null;
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-[#38BDF8]" />
    ) : (
      <ArrowDown className="w-3 h-3 text-[#38BDF8]" />
    );
  };

  if (apps.length === 0) {
    return (
      <div className="rounded-lg border border-sky-500/20 bg-[#0A131F]/90 p-10 text-center space-y-2">
        <p className="text-sm font-semibold text-slate-200">No apps match your current filter</p>
        <p className="text-xs text-slate-400">
          Try clearing the search box or switching back to the &quot;All Apps&quot; filter.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-sky-500/25 bg-[#0A131F]/95 overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-sky-500/20 bg-[#070D14]/90 text-[11px] font-mono uppercase tracking-wider text-slate-400">
              <th className="py-2.5 pl-3 pr-2 w-10">
                <span className="sr-only">Queue for batch uninstall</span>
              </th>
              <th className="py-2.5 px-3">
                <button
                  type="button"
                  onClick={() => onChangeSort('name')}
                  className="inline-flex items-center gap-1 hover:text-white cursor-pointer"
                >
                  <span>App &amp; Publisher</span>
                  {renderSortIcon('name')}
                </button>
              </th>
              <th className="py-2.5 px-2.5 hidden md:table-cell">Source</th>
              <th className="py-2.5 px-2.5 text-right">
                <button
                  type="button"
                  onClick={() => onChangeSort('size')}
                  className="inline-flex items-center gap-1 hover:text-white cursor-pointer ml-auto"
                >
                  <span>Size</span>
                  {renderSortIcon('size')}
                </button>
              </th>
              <th className="py-2.5 px-2.5 hidden xl:table-cell">
                <button
                  type="button"
                  onClick={() => onChangeSort('installDate')}
                  className="inline-flex items-center gap-1 hover:text-white cursor-pointer"
                >
                  <span>Installed</span>
                  {renderSortIcon('installDate')}
                </button>
              </th>
              <th className="py-2.5 px-3">
                <button
                  type="button"
                  onClick={() => onChangeSort('safety')}
                  className="inline-flex items-center gap-1 hover:text-white cursor-pointer"
                >
                  <span>Removal Verdict</span>
                  {renderSortIcon('safety')}
                </button>
              </th>
            </tr>
          </thead>

          <tbody className="divide-y divide-sky-500/10 text-xs">
            {apps.map((app) => {
              const isSelected = app.id === selectedAppId;
              const isQueued = queuedAppIds.includes(app.id);
              const safetyMeta = getSafetyTierMeta(app.safetyTier);
              const sourceMeta = getSourceBadgeMeta(app.source);

              return (
                <tr
                  key={app.id}
                  onClick={() => onSelectApp(app.id)}
                  className={`transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#38BDF8]/12'
                      : isQueued
                      ? 'bg-[#FBBF24]/5 hover:bg-sky-500/10'
                      : 'hover:bg-sky-500/5'
                  }`}
                >
                  <td
                    className="py-2.5 pl-3 pr-2 align-middle"
                    onClick={(e) => {
                      // Prevent checkbox clicks from bubbling to the row and changing inspector selection.
                      e.stopPropagation();
                      onToggleQueue(app.id);
                    }}
                  >
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isQueued}
                      aria-label={`Select ${app.name} for batch uninstall`}
                      className="text-slate-400 hover:text-[#38BDF8] transition-colors cursor-pointer flex items-center"
                    >
                      {isQueued ? (
                        <CheckSquare className="w-4 h-4 text-[#38BDF8]" />
                      ) : (
                        <Square className="w-4 h-4" />
                      )}
                    </button>
                  </td>

                  <td className="py-2.5 px-3 max-w-[260px]">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`font-semibold truncate ${
                          isSelected ? 'text-[#38BDF8]' : 'text-slate-100'
                        }`}
                      >
                        {app.name}
                      </span>
                      {app.isProtectedSystemApp && (
                        <ShieldAlert
                          className="w-3.5 h-3.5 text-red-400 shrink-0"
                          aria-label="Protected system app"
                        />
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400 truncate mt-0.5 flex items-center gap-2">
                      <span className="truncate">{app.publisher}</span>
                      {app.version && app.version !== 'Unknown' && (
                        <span className="font-mono text-[10px] text-slate-500 shrink-0">
                          v{app.version}
                        </span>
                      )}
                    </div>
                  </td>

                  <td className="py-2.5 px-2.5 hidden md:table-cell align-middle">
                    <span
                      className={`inline-block px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold ${sourceMeta.className}`}
                    >
                      {sourceMeta.label}
                    </span>
                  </td>

                  <td className="py-2.5 px-2.5 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap align-middle">
                    {typeof app.estimatedSizeBytes === 'number' && app.estimatedSizeBytes > 0
                      ? formatBytes(app.estimatedSizeBytes)
                      : '—'}
                  </td>

                  <td className="py-2.5 px-2.5 hidden xl:table-cell font-mono tabular-nums text-[11px] text-slate-400 whitespace-nowrap align-middle">
                    {app.installDate || '—'}
                  </td>

                  <td className="py-2.5 px-3 align-middle">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium whitespace-nowrap ${safetyMeta.badgeClass}`}
                    >
                      {app.safetyTier === 'system_critical' ? (
                        <ShieldAlert className="w-3 h-3 shrink-0" />
                      ) : app.safetyTier === 'shared_runtime' ||
                        app.safetyTier === 'driver_suite' ||
                        app.safetyTier === 'bloatware_oem' ? (
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                      ) : app.safetyTier === 'safe_to_remove' ? (
                        <CheckCircle2 className="w-3 h-3 shrink-0" />
                      ) : null}
                      <span>{safetyMeta.shortLabel}</span>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
