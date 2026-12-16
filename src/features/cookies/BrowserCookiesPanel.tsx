/**
 * @fileoverview Interactive per-site & tracking cookie explorer for Section 05.
 *
 * Lets users filter by Known Ad & Trackers, Old/Unused (1+ year), or Has
 * Tracking Cookies; search by domain or cookie name; sort by age or count;
 * inspect individual cookie names & timestamps; and selectively remove cookies
 * without touching other websites.
 */

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cookie,
  Eye,
  Globe,
  Lock,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type {
  BrowserId,
  CookieCleanupMode,
  CookieSiteId,
  CookieSiteRecord,
  DetectedBrowserProfile,
} from '../../types/cookies';
import {
  formatCookieAgeDays,
  type CookieSelectionSummary,
  type CookieSiteFilter,
  type CookieSiteSort,
} from '../../services/cookieCleanerService';

/** Props for {@link BrowserCookiesPanel}. */
interface BrowserCookiesPanelProps {
  profiles: DetectedBrowserProfile[];
  allSites: CookieSiteRecord[];
  filteredSites: CookieSiteRecord[];
  filter: CookieSiteFilter;
  browserFilter: BrowserId | 'all';
  searchQuery: string;
  sortBy: CookieSiteSort;
  cleanupMode: CookieCleanupMode;
  selectedSiteIds: CookieSiteId[];
  selectionSummary: CookieSelectionSummary;
  isScanning: boolean;
  isDryRunning: boolean;
  isCleaning: boolean;
  onSetFilter: (filter: CookieSiteFilter) => void;
  onSetBrowserFilter: (browserId: BrowserId | 'all') => void;
  onSetSearchQuery: (query: string) => void;
  onSetSortBy: (sort: CookieSiteSort) => void;
  onSetCleanupMode: (mode: CookieCleanupMode) => void;
  onToggleSite: (siteId: CookieSiteId) => void;
  onToggleAllVisibleSites: () => void;
  onSelectAllTrackers: () => void;
  onSelectStaleSites: () => void;
  onClearSelection: () => void;
  onRunDryRun: () => void;
  onRequestCleanup: () => void;
}

const PAGE_SIZE = 100;

/**
 * Per-site cookie explorer table with smart tracker/age filters, search,
 * individual cookie inspection, and surgical removal controls.
 */
export const BrowserCookiesPanel: React.FC<BrowserCookiesPanelProps> = ({
  profiles,
  allSites,
  filteredSites,
  filter,
  browserFilter,
  searchQuery,
  sortBy,
  cleanupMode,
  selectedSiteIds,
  selectionSummary,
  isScanning,
  isDryRunning,
  isCleaning,
  onSetFilter,
  onSetBrowserFilter,
  onSetSearchQuery,
  onSetSortBy,
  onSetCleanupMode,
  onToggleSite,
  onToggleAllVisibleSites,
  onSelectAllTrackers,
  onSelectStaleSites,
  onClearSelection,
  onRunDryRun,
  onRequestCleanup,
}) => {
  const [expandedSiteIds, setExpandedSiteIds] = useState<Record<string, boolean>>({});
  const [visibleLimit, setVisibleLimit] = useState<number>(PAGE_SIZE);

  const selectedSet = useMemo(() => new Set(selectedSiteIds), [selectedSiteIds]);
  const busy = isScanning || isDryRunning || isCleaning;

  const counts = useMemo(() => {
    let trackers = 0;
    let stale = 0;
    let hasTracking = 0;
    let closedTrackers = 0;
    let closedStale = 0;

    for (const s of allSites) {
      if (s.isKnownTrackerDomain) {
        trackers++;
        if (!s.isBrowserRunning) closedTrackers++;
      }
      if (s.isStale) {
        stale++;
        if (!s.isBrowserRunning) closedStale++;
      }
      if (s.trackerCookieCount > 0) hasTracking++;
    }
    return {
      all: allSites.length,
      trackers,
      stale,
      hasTracking,
      closedTrackers,
      closedStale,
    };
  }, [allSites]);

  const browserOptions = useMemo(() => {
    const map = new Map<BrowserId, string>();
    for (const p of profiles) {
      map.set(p.browserId, p.browserName);
    }
    return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [profiles]);

  const visibleSites = filteredSites.slice(0, visibleLimit);
  const selectedVisibleCount = useMemo(
    () => filteredSites.reduce((sum, s) => sum + (selectedSet.has(s.id) ? 1 : 0), 0),
    [filteredSites, selectedSet]
  );
  const allVisibleSelected =
    filteredSites.length > 0 && selectedVisibleCount === filteredSites.length;
  const someVisibleSelected =
    selectedVisibleCount > 0 && selectedVisibleCount < filteredSites.length;

  const toggleExpand = (siteId: CookieSiteId) => {
    setExpandedSiteIds((prev) => ({ ...prev, [siteId]: !prev[siteId] }));
  };

  const filterTabs: Array<{ id: CookieSiteFilter; label: string; count: number }> = [
    { id: 'all', label: 'All Sites', count: counts.all },
    { id: 'trackers', label: 'Ad & Trackers', count: counts.trackers },
    { id: 'stale', label: 'Old / 1+ Year', count: counts.stale },
    { id: 'has_tracking', label: 'Has Tracking Cookies', count: counts.hasTracking },
  ];

  return (
    <section className="rounded-lg border border-sky-500/25 bg-[#0A131F]/95 overflow-hidden">
      {/* Detected Browser Profiles Status Strip */}
      {profiles.length > 0 && (
        <div className="px-5 py-3 border-b border-sky-500/15 bg-[#070D14]/90 flex flex-wrap items-center gap-2 text-[11px]">
          <span className="text-slate-400 font-semibold mr-1">Scanned browsers:</span>
          {profiles.map((p) => (
            <span
              key={`${p.browserId}-${p.profileFolder}`}
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded font-medium ${
                p.isLockedForRead
                  ? 'pb-badge-critical'
                  : p.isRunning
                  ? 'pb-badge-warning'
                  : 'pb-badge-ok'
              }`}
              title={p.readError || p.displayDbPath}
            >
              {p.isLockedForRead ? (
                <Lock className="w-3 h-3 shrink-0" />
              ) : p.isRunning ? (
                <AlertTriangle className="w-3 h-3 shrink-0" />
              ) : (
                <CheckCircle2 className="w-3 h-3 shrink-0" />
              )}
              <span>
                {p.browserName} ({p.profileName})
              </span>
              <span className="font-mono tabular-nums opacity-90">
                {p.isLockedForRead ? 'Locked — close to scan' : `${p.siteCount} sites`}
              </span>
            </span>
          ))}
        </div>
      )}

      {/* Filter Tabs, Search & Quick-Select Toolbar */}
      <div className="px-5 py-4 border-b border-sky-500/20 bg-[#070D14]/60 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Category Filter Tabs */}
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter sites">
            {filterTabs.map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    onSetFilter(tab.id);
                    setVisibleLimit(PAGE_SIZE);
                  }}
                  aria-pressed={active}
                  className={`h-8 px-3 inline-flex items-center gap-1.5 rounded text-xs font-semibold cursor-pointer transition-colors ${
                    active ? 'pb-btn-action' : 'pb-btn-secondary'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono tabular-nums text-[11px] opacity-85">
                    ({tab.count})
                  </span>
                </button>
              );
            })}
          </div>

          {/* One-Click Smart Selection Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy || counts.closedTrackers === 0}
              onClick={onSelectAllTrackers}
              className="h-8 px-3 rounded pb-btn-caution-outline text-xs cursor-pointer"
            >
              Select All Trackers ({counts.closedTrackers})
            </button>
            <button
              type="button"
              disabled={busy || counts.closedStale === 0}
              onClick={onSelectStaleSites}
              className="h-8 px-3 rounded pb-btn-secondary text-xs cursor-pointer"
            >
              Select Old 1+ yr ({counts.closedStale})
            </button>
            <button
              type="button"
              disabled={busy || selectedSiteIds.length === 0}
              onClick={onClearSelection}
              className="h-8 px-3 rounded pb-btn-secondary text-xs cursor-pointer"
            >
              Clear
            </button>
          </div>
        </div>

        {/* Search, Browser Filter & Sort Row */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                onSetSearchQuery(e.target.value);
                setVisibleLimit(PAGE_SIZE);
              }}
              placeholder="Search website domain, tracker, or cookie name (e.g., doubleclick, _ga)..."
              aria-label="Search site cookies"
              className="w-full h-9 pl-9 pr-3 rounded border border-slate-700 bg-[#0B1624] text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-400"
            />
          </div>

          <select
            aria-label="Filter by browser"
            value={browserFilter}
            onChange={(e) => {
              onSetBrowserFilter(e.target.value as BrowserId | 'all');
              setVisibleLimit(PAGE_SIZE);
            }}
            className="h-9 px-3 rounded border border-slate-700 bg-[#0B1624] text-xs text-slate-200 focus:outline-none focus:border-sky-400 cursor-pointer"
          >
            <option value="all">All Browsers</option>
            {browserOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>

          <select
            aria-label="Sort sites"
            value={sortBy}
            onChange={(e) => onSetSortBy(e.target.value as CookieSiteSort)}
            className="h-9 px-3 rounded border border-slate-700 bg-[#0B1624] text-xs text-slate-200 focus:outline-none focus:border-sky-400 cursor-pointer"
          >
            <option value="trackers_first">Sort: Trackers &amp; Oldest First</option>
            <option value="oldest_first">Sort: Oldest Cookies First</option>
            <option value="least_recent">Sort: Least Recently Used</option>
            <option value="most_cookies">Sort: Most Cookies</option>
            <option value="domain_asc">Sort: Website Name (A–Z)</option>
          </select>
        </div>
      </div>

      {/* Site List */}
      {filteredSites.length === 0 ? (
        <div className="p-8 text-center space-y-2">
          <div className="w-10 h-10 rounded-full border border-teal-500/30 bg-teal-950/30 text-teal-300 mx-auto flex items-center justify-center">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div className="text-sm font-semibold text-white">
            {isScanning
              ? 'Reading browser cookie databases...'
              : allSites.length === 0
              ? 'No readable site cookies found'
              : 'No websites match your current filter'}
          </div>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            {isScanning
              ? 'Inspecting site domains, cookie ages, and known tracking cookies across your browsers.'
              : allSites.length === 0
              ? profiles.some((p) => p.isLockedForRead)
                ? 'Close any running browser listed above and click Scan Again so PatchBay can read its cookie database.'
                : 'No stored site cookies were found in installed Chrome, Edge, Brave, Vivaldi, Opera, or Firefox profiles.'
              : 'Try switching back to All Sites or clearing your search box.'}
          </p>
        </div>
      ) : (
        <div>
          {/* Column Header Row with Select All Checkbox aligned over row checkboxes */}
          <div className="px-5 py-2.5 border-b border-sky-500/20 bg-[#070D14]/85 flex items-center justify-between gap-3 text-[11px] font-mono uppercase tracking-wider text-slate-400 select-none">
            <label className="inline-flex items-center gap-3 cursor-pointer hover:text-slate-200 transition-colors">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                ref={(el) => {
                  if (el) el.indeterminate = someVisibleSelected;
                }}
                disabled={busy}
                onChange={onToggleAllVisibleSites}
                aria-label="Select all visible sites"
                className="w-4 h-4 rounded border-slate-500 bg-[#070D14] text-sky-400 focus:ring-sky-400 cursor-pointer shrink-0"
              />
              <span>
                {allVisibleSelected
                  ? `Deselect all (${filteredSites.length})`
                  : `Select all (${filteredSites.length})`}
              </span>
            </label>
            <span className="hidden sm:inline">Cookies</span>
          </div>

          <div className="divide-y divide-sky-500/10">
          {visibleSites.map((site) => {
            const checked = selectedSet.has(site.id);
            const isExpanded = !!expandedSiteIds[site.id];

            return (
              <div
                key={site.id}
                className={`transition-colors ${
                  checked ? 'bg-[#0D1E31]/80' : 'hover:bg-[#0B1624]/60'
                }`}
              >
                <div className="px-5 py-3 flex flex-wrap items-center justify-between gap-3">
                  {/* Left: Checkbox + Domain + Badges */}
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy}
                      onChange={() => onToggleSite(site.id)}
                      aria-label={`Select ${site.domain} cookies in ${site.browserName} (${site.profileName})`}
                      className="mt-0.5 w-4 h-4 rounded border-slate-500 bg-[#070D14] text-sky-400 focus:ring-sky-400 cursor-pointer shrink-0"
                    />

                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs sm:text-sm font-bold font-mono text-white break-all">
                          {site.domain}
                        </span>

                        {site.isKnownTrackerDomain ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold pb-badge-critical">
                            <ShieldAlert className="w-3 h-3 shrink-0" />
                            <span>Tracker</span>
                          </span>
                        ) : site.trackerCookieCount > 0 ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold pb-badge-warning">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span>{site.trackerCookieCount} tracking</span>
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold pb-badge-neutral">
                            Site
                          </span>
                        )}

                        {site.isStale && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold pb-badge-warning">
                            <Clock className="w-3 h-3 shrink-0" />
                            <span>Old ({formatCookieAgeDays(site.oldestCookieAgeDays)})</span>
                          </span>
                        )}

                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] pb-badge-neutral">
                          <Globe className="w-3 h-3 shrink-0" />
                          <span>
                            {site.browserName} · {site.profileName}
                          </span>
                        </span>

                        {site.isBrowserRunning && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold pb-badge-warning">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span>Browser Open</span>
                          </span>
                        )}
                      </div>

                      <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                        {site.trackerLabel && (
                          <span className="text-red-300 font-medium">{site.trackerLabel}</span>
                        )}
                        <span>
                          Created:{' '}
                          <strong className="text-slate-300 font-mono">
                            {formatCookieAgeDays(site.oldestCookieAgeDays)}
                          </strong>
                        </span>
                        <span>
                          Last used:{' '}
                          <strong className="text-slate-300 font-mono">
                            {formatCookieAgeDays(site.daysSinceLastAccess)}
                          </strong>
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Right: Cookie Count + Inspect Toggle */}
                  <div className="flex items-center gap-3 shrink-0">
                    <div className="text-right">
                      <div className="text-xs font-mono tabular-nums font-semibold text-white">
                        {site.cookieCount} {site.cookieCount === 1 ? 'cookie' : 'cookies'}
                      </div>
                      <div className="text-[10px] text-slate-400 font-mono tabular-nums">
                        {site.persistentCount} persistent
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => toggleExpand(site.id)}
                      aria-expanded={isExpanded}
                      className="h-7 px-2.5 inline-flex items-center gap-1 rounded pb-btn-secondary text-[11px] cursor-pointer"
                    >
                      {isExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                      <span>Cookies</span>
                    </button>
                  </div>
                </div>

                {/* Expandable Individual Cookie Metadata List */}
                {isExpanded && (
                  <div className="px-5 pb-3.5 pt-2 border-t border-slate-800/80 bg-[#070D14]/70">
                    <div className="text-[11px] text-slate-400 mb-2 flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-slate-300">
                        <Cookie className="w-3.5 h-3.5" />
                        <span>
                          Individual cookies stored for {site.domain} (values are never read)
                        </span>
                      </span>
                      {site.cookieCount > site.sampleCookies.length && (
                        <span className="font-mono text-[10px] text-slate-400">
                          Showing {site.sampleCookies.length} of {site.cookieCount}
                        </span>
                      )}
                    </div>

                    <div className="rounded border border-slate-800 overflow-x-auto">
                      <table className="w-full text-left text-[11px]">
                        <thead className="bg-[#0B1624] text-slate-400 font-mono uppercase text-[10px]">
                          <tr>
                            <th className="px-3 py-1.5">Cookie Name</th>
                            <th className="px-3 py-1.5">Host</th>
                            <th className="px-3 py-1.5">Classification</th>
                            <th className="px-3 py-1.5">Created</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/80 text-slate-200">
                          {site.sampleCookies.map((ck, idx) => (
                            <tr key={`${ck.hostKey}-${ck.name}-${idx}`}>
                              <td className="px-3 py-1.5 font-mono text-white">{ck.name}</td>
                              <td className="px-3 py-1.5 font-mono text-slate-400">{ck.hostKey}</td>
                              <td className="px-3 py-1.5">
                                {ck.isTracker ? (
                                  <span className="text-amber-300 font-medium">
                                    Tracker{ck.trackerReason ? ` · ${ck.trackerReason}` : ''}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">Site / Session cookie</span>
                                )}
                              </td>
                              <td className="px-3 py-1.5 font-mono text-slate-400 whitespace-nowrap">
                                {ck.createdAt ? ck.createdAt.slice(0, 10) : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          {filteredSites.length > visibleLimit && (
            <div className="p-4 text-center bg-[#070D14]/60">
              <button
                type="button"
                onClick={() => setVisibleLimit((prev) => prev + PAGE_SIZE)}
                className="h-8 px-4 rounded pb-btn-secondary text-xs cursor-pointer"
              >
                Show More Websites ({filteredSites.length - visibleLimit} remaining)
              </button>
            </div>
          )}
          </div>
        </div>
      )}

      {/* Action Footer */}
      <div className="px-5 py-4 border-t border-sky-500/20 bg-[#070D14]/90 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 text-xs">
          <div className="text-slate-200 font-semibold">
            {selectionSummary.selectedSiteCount === 0 ? (
              'Select individual websites above or click "Select All Trackers" to clean unwanted cookies'
            ) : (
              <>
                Selected:{' '}
                <span className="font-mono tabular-nums text-white">
                  {selectionSummary.selectedSiteCount.toLocaleString()}{' '}
                  {selectionSummary.selectedSiteCount === 1 ? 'site' : 'sites'} ·{' '}
                  {selectionSummary.effectiveCookiesToRemove.toLocaleString()}{' '}
                  {selectionSummary.effectiveCookiesToRemove === 1 ? 'cookie' : 'cookies'} to remove
                </span>
              </>
            )}
          </div>

          {selectionSummary.selectedRegularSiteCount > 0 && (
            <label className="inline-flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={cleanupMode === 'tracking_only'}
                onChange={(e) => onSetCleanupMode(e.target.checked ? 'tracking_only' : 'all')}
                className="w-3.5 h-3.5 rounded border-slate-500 bg-[#070D14] text-sky-400 cursor-pointer"
              />
              <span>Tracking cookies only on regular sites (keep logins intact)</span>
            </label>
          )}

          {selectionSummary.hasRunningSelected && (
            <div className="inline-flex items-center gap-1.5 text-[11px] text-amber-300 block">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>
                Close {selectionSummary.runningBrowserNames.join(', ')} before removing its site
                cookies.
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || selectionSummary.selectedSiteCount === 0}
            onClick={onRunDryRun}
            className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded pb-btn-action text-xs cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>{isDryRunning ? 'Previewing...' : 'Preview Removal'}</span>
          </button>

          <button
            type="button"
            disabled={
              busy ||
              selectionSummary.selectedSiteCount === 0 ||
              selectionSummary.effectiveCookiesToRemove === 0
            }
            onClick={onRequestCleanup}
            className="h-9 px-4 inline-flex items-center gap-1.5 rounded pb-btn-danger text-xs cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{isCleaning ? 'Removing...' : 'Remove Selected Cookies'}</span>
          </button>
        </div>
      </div>
    </section>
  );
};
