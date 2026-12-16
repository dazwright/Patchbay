/**
 * @fileoverview Interactive browser & profile cookie selection panel for
 * Section 05 (Browser Cookie Cleaner). Groups discovered profiles by browser,
 * shows live running/closed status badges, lets users inspect display-only
 * cookie database paths, and triggers preview-first dry runs or confirmation.
 */

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cookie,
  Eye,
  FolderOpen,
  Globe,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type {
  BrowserCookieTarget,
  BrowserId,
  CookieTargetId,
  DetectedBrowserSummary,
} from '../../types/cookies';
import type { CookieSelectionSummary } from '../../services/cookieCleanerService';
import { formatBytes } from '../../services/diskCleanerService';

/** Props for {@link BrowserCookiesPanel}. */
interface BrowserCookiesPanelProps {
  browsers: DetectedBrowserSummary[];
  targets: BrowserCookieTarget[];
  selectedTargetIds: CookieTargetId[];
  selectionSummary: CookieSelectionSummary;
  isScanning: boolean;
  isDryRunning: boolean;
  isCleaning: boolean;
  onToggleTarget: (targetId: CookieTargetId) => void;
  onToggleBrowser: (browserId: BrowserId) => void;
  onSelectClosedBrowsers: () => void;
  onClearSelection: () => void;
  onRunDryRun: () => void;
  onRequestCleanup: () => void;
}

/**
 * Main interactive selector listing detected Windows browsers and their
 * individual cookie profiles, with expandable display-only file paths.
 */
export const BrowserCookiesPanel: React.FC<BrowserCookiesPanelProps> = ({
  browsers,
  targets,
  selectedTargetIds,
  selectionSummary,
  isScanning,
  isDryRunning,
  isCleaning,
  onToggleTarget,
  onToggleBrowser,
  onSelectClosedBrowsers,
  onClearSelection,
  onRunDryRun,
  onRequestCleanup,
}) => {
  const [expandedTargetIds, setExpandedTargetIds] = useState<Record<string, boolean>>({});

  const selectedSet = useMemo(() => new Set(selectedTargetIds), [selectedTargetIds]);
  const busy = isScanning || isDryRunning || isCleaning;

  const targetsByBrowser = useMemo(() => {
    const map = new Map<BrowserId, BrowserCookieTarget[]>();
    for (const target of targets) {
      const list = map.get(target.browserId) ?? [];
      list.push(target);
      map.set(target.browserId, list);
    }
    return map;
  }, [targets]);

  const toggleExpand = (targetId: CookieTargetId) => {
    setExpandedTargetIds((prev) => ({ ...prev, [targetId]: !prev[targetId] }));
  };

  const closedProfileCount = useMemo(
    () => targets.filter((t) => !t.isBrowserRunning && t.fileCount > 0).length,
    [targets]
  );

  return (
    <section className="rounded-lg border border-sky-500/25 bg-[#0A131F]/95 overflow-hidden">
      {/* Panel Header & Quick Selection Controls */}
      <div className="px-5 py-4 border-b border-sky-500/20 bg-[#070D14]/70 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Cookie className="w-4 h-4 text-slate-300" />
            <span>Detected Browser Profiles</span>
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Profiles are unchecked by default so you never accidentally sign yourself out. Choose
            the profiles you want to clear.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || closedProfileCount === 0}
            onClick={onSelectClosedBrowsers}
            className="h-8 px-3 rounded pb-btn-secondary text-xs cursor-pointer"
          >
            Select Closed Browsers ({closedProfileCount})
          </button>
          <button
            type="button"
            disabled={busy || selectedTargetIds.length === 0}
            onClick={onClearSelection}
            className="h-8 px-3 rounded pb-btn-secondary text-xs cursor-pointer"
          >
            Clear Selection
          </button>
        </div>
      </div>

      {/* Browser Groups */}
      {targets.length === 0 ? (
        <div className="p-8 text-center space-y-2">
          <div className="w-10 h-10 rounded-full border border-teal-500/30 bg-teal-950/30 text-teal-300 mx-auto flex items-center justify-center">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div className="text-sm font-semibold text-white">
            {isScanning ? 'Scanning browser profiles...' : 'No browser cookie databases found'}
          </div>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            {isScanning
              ? 'Inspecting installed Chrome, Edge, Brave, Vivaldi, Opera, and Firefox profile folders.'
              : 'Either no supported desktop browsers are installed for this Windows account, or their cookie files are already empty.'}
          </p>
        </div>
      ) : (
        <div className="divide-y divide-sky-500/15">
          {browsers.map((browser) => {
            const browserTargets = targetsByBrowser.get(browser.browserId) ?? [];
            if (browserTargets.length === 0) return null;

            const allSelected = browserTargets.every((t) => selectedSet.has(t.id));
            const someSelected =
              !allSelected && browserTargets.some((t) => selectedSet.has(t.id));

            return (
              <div key={browser.browserId} className="p-4 sm:p-5 space-y-3">
                {/* Browser Header Row */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="inline-flex items-center gap-3 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      ref={(el) => {
                        if (el) el.indeterminate = someSelected;
                      }}
                      disabled={busy}
                      onChange={() => onToggleBrowser(browser.browserId)}
                      aria-label={`Select all ${browser.browserName} profiles`}
                      className="w-4 h-4 rounded border-slate-500 bg-[#070D14] text-sky-400 focus:ring-sky-400 cursor-pointer"
                    />
                    <div className="flex items-center gap-2 flex-wrap">
                      <Globe className="w-4 h-4 text-slate-300 shrink-0" />
                      <span className="text-sm font-bold text-white">{browser.browserName}</span>
                      <span className="px-2 py-0.5 rounded text-[11px] font-mono tabular-nums pb-badge-neutral">
                        {browser.profileCount} {browser.profileCount === 1 ? 'profile' : 'profiles'}
                      </span>

                      {browser.isRunning ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold pb-badge-warning">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span>Running — close to clear</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold pb-badge-ok">
                          <CheckCircle2 className="w-3 h-3 shrink-0" />
                          <span>Closed — ready</span>
                        </span>
                      )}
                    </div>
                  </label>

                  <div className="text-xs font-mono tabular-nums text-slate-300">
                    <strong className="text-white">{formatBytes(browser.totalBytes)}</strong> ·{' '}
                    {browser.totalFiles} {browser.totalFiles === 1 ? 'file' : 'files'}
                  </div>
                </div>

                {/* Profile Rows */}
                <div className="pl-0 sm:pl-7 space-y-2">
                  {browserTargets.map((target) => {
                    const checked = selectedSet.has(target.id);
                    const isExpanded = !!expandedTargetIds[target.id];

                    return (
                      <div
                        key={target.id}
                        className={`rounded-md border transition-colors ${
                          checked
                            ? 'border-sky-400/50 bg-[#0B1624]'
                            : 'border-slate-700/70 bg-[#070D14]/80'
                        }`}
                      >
                        <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={busy}
                              onChange={() => onToggleTarget(target.id)}
                              aria-label={`Select ${target.browserName} (${target.profileName}) cookies`}
                              className="w-4 h-4 rounded border-slate-500 bg-[#070D14] text-sky-400 focus:ring-sky-400 cursor-pointer shrink-0"
                            />

                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-slate-100 flex items-center gap-2 flex-wrap">
                                <span>{target.profileName}</span>
                                {target.profileFolder !== target.profileName && (
                                  <span className="font-mono text-[11px] text-slate-400">
                                    ({target.profileFolder})
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-400">
                                {target.fileCount} cookie {target.fileCount === 1 ? 'file' : 'files'}
                                {target.runningProcesses.length > 0 && (
                                  <>
                                    {' '}
                                    · Process:{' '}
                                    <span className="font-mono text-amber-200">
                                      {target.runningProcesses.join(', ')}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-3 shrink-0">
                            <span className="text-xs font-mono tabular-nums font-semibold text-white">
                              {formatBytes(target.sizeBytes)}
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleExpand(target.id)}
                              aria-expanded={isExpanded}
                              className="h-7 px-2 inline-flex items-center gap-1 rounded pb-btn-secondary text-[11px] cursor-pointer"
                            >
                              {isExpanded ? (
                                <ChevronDown className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5" />
                              )}
                              <span>Details</span>
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="px-3.5 pb-3 pt-2 border-t border-slate-700/60 space-y-2 text-[11px]">
                            <p className="text-slate-300 leading-relaxed">{target.safetyNote}</p>
                            <div className="space-y-1">
                              <div className="inline-flex items-center gap-1.5 text-slate-400 font-semibold">
                                <FolderOpen className="w-3.5 h-3.5" />
                                <span>Cookie files (read-only path view):</span>
                              </div>
                              <ul className="space-y-1 font-mono text-[11px] text-slate-300 bg-[#070D14] rounded border border-slate-800 p-2">
                                {target.displayPaths.map((p) => (
                                  <li key={p} className="break-all">
                                    {p}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Action Footer */}
      <div className="px-5 py-4 border-t border-sky-500/20 bg-[#070D14]/90 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-0.5 text-xs">
          <div className="text-slate-200 font-semibold">
            {selectionSummary.selectedProfileCount === 0 ? (
              'Select one or more browser profiles above to preview or clear cookies'
            ) : (
              <>
                Selected:{' '}
                <span className="font-mono tabular-nums text-white">
                  {selectionSummary.selectedProfileCount}{' '}
                  {selectionSummary.selectedProfileCount === 1 ? 'profile' : 'profiles'} (
                  {selectionSummary.totalFiles} {selectionSummary.totalFiles === 1 ? 'file' : 'files'}
                  , {formatBytes(selectionSummary.totalBytes)})
                </span>
              </>
            )}
          </div>
          {selectionSummary.hasRunningSelected && (
            <div className="inline-flex items-center gap-1.5 text-[11px] text-amber-300">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>
                Close {selectionSummary.runningBrowserNames.join(', ')} first so its cookies can be
                cleared.
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || selectionSummary.selectedProfileCount === 0}
            onClick={onRunDryRun}
            className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded pb-btn-action text-xs cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>{isDryRunning ? 'Previewing...' : 'Preview Cleanup'}</span>
          </button>

          <button
            type="button"
            disabled={busy || selectionSummary.selectedProfileCount === 0}
            onClick={onRequestCleanup}
            className="h-9 px-4 inline-flex items-center gap-1.5 rounded pb-btn-danger text-xs cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{isCleaning ? 'Clearing...' : 'Clear Selected Cookies'}</span>
          </button>
        </div>
      </div>
    </section>
  );
};
