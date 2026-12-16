/**
 * @fileoverview Section 05 view: Site & Tracking Cookie Cleaner.
 *
 * Displays individual website cookies extracted read-only from Chrome, Edge,
 * Brave, Vivaldi, Opera, and Firefox SQLite databases—highlighting known
 * ad/tracking domains and multi-year stale cookies so users can surgically
 * remove unwanted trackers without wiping their other website logins.
 */

import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Cookie,
  Globe,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { SystemSpecs } from '../../types/driver';
import type { CookieCleanerController } from '../../hooks/useCookieCleaner';
import { BrowserCookiesPanel } from './BrowserCookiesPanel';
import { CookiePreviewModal } from './CookiePreviewModal';
import { CookieResultBanner } from './CookieResultBanner';

/** Props for {@link CookieCleanerView}, wired to `useCookieCleaner` in `App.tsx`. */
interface CookieCleanerViewProps {
  controller: CookieCleanerController;
  specs: SystemSpecs;
  /** Navigates back to Section 01 (Driver Updates). */
  onJumpToUpdates: () => void;
}

/**
 * Top-level Section 05 workspace for inspecting individual sites' cookies and
 * surgically removing tracking and multi-year stale cookies.
 */
export const CookieCleanerView: React.FC<CookieCleanerViewProps> = ({
  controller,
  specs,
  onJumpToUpdates,
}) => {
  const {
    isElectron,
    payload,
    isScanning,
    scanError,
    filter,
    browserFilter,
    searchQuery,
    sortBy,
    cleanupMode,
    filteredSites,
    selectedSiteIds,
    selectionSummary,
    isDryRunning,
    isCleaning,
    progressEvents,
    lastDryRunResult,
    lastCleanupResult,
    setFilter,
    setBrowserFilter,
    setSearchQuery,
    setSortBy,
    setCleanupMode,
    runCookieScan,
    toggleSite,
    toggleAllVisibleSites,
    selectAllTrackers,
    selectStaleSites,
    clearSelection,
    runDryRun,
    executeCleanup,
    clearCleanupResults,
  } = controller;

  const [confirmOpen, setConfirmOpen] = useState(false);

  const profiles = payload?.profiles ?? [];
  const allSites = payload?.sites ?? [];
  const warnings = payload?.warnings ?? [];
  const trackerCount = payload?.trackerSiteCount ?? 0;
  const staleCount = payload?.staleSiteCount ?? 0;

  const handleConfirmCleanup = async () => {
    setConfirmOpen(false);
    await executeCleanup();
  };

  return (
    <main className="flex-1 min-h-0 overflow-y-auto cad-grid-bg p-5 lg:p-7">
      <div className="max-w-6xl mx-auto space-y-5">
        {/* Section Header */}
        <section className="rounded-lg border border-sky-500/25 bg-[#0A131F]/95 p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-slate-400">
                <Cookie className="w-3.5 h-3.5" />
                <span>Site &amp; Tracking Cookies</span>
              </div>
              <h1 className="text-xl font-bold tracking-tight text-white">
                Browser Cookie Cleaner
              </h1>
              <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
                Inspect cookies left behind by individual websites across Chrome, Edge, Brave,
                Vivaldi, Opera, and Firefox. Spot ad trackers and old multi-year cookies, then
                remove only the sites or trackers you choose—keeping your other logins intact.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isScanning || isCleaning || isDryRunning}
                onClick={() => void runCookieScan()}
                className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded pb-btn-action text-xs cursor-pointer"
              >
                <RotateCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                <span>{isScanning ? 'Scanning...' : 'Scan Again'}</span>
              </button>

              <button
                type="button"
                onClick={onJumpToUpdates}
                className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded pb-btn-secondary text-xs cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Drivers</span>
              </button>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-slate-700/60 flex flex-wrap items-center gap-x-6 gap-y-1.5 text-xs text-slate-400">
            <span>
              System: <strong className="text-slate-100">{specs.osBuild}</strong>
            </span>
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-teal-300 shrink-0" />
              <span>
                Privacy: <strong className="text-teal-300">100% offline · Cookie values never read</strong>
              </span>
            </span>
            <span>
              Mode:{' '}
              <strong className={isElectron ? 'text-teal-300' : 'text-amber-300'}>
                {isElectron ? 'Per-site SQLite cleanup' : 'Web preview'}
              </strong>
            </span>
            {payload?.scanStats && (
              <span>
                Scanned:{' '}
                <strong className="font-mono tabular-nums text-slate-200">
                  {payload.scanStats.profilesRead}/{payload.scanStats.profilesDetected} profiles ·{' '}
                  {payload.scanStats.totalCookies.toLocaleString()} cookies (
                  {payload.scanStats.durationMs}ms)
                </strong>
              </span>
            )}
          </div>
        </section>

        {/* Telemetry KPI Strip (Non-Button Neutral Cards) */}
        <section
          aria-label="Site cookie summary"
          className="grid grid-cols-1 sm:grid-cols-3 gap-3"
        >
          <div className="rounded-lg border border-sky-500/20 bg-[#0A131F]/95 px-4 py-3.5 flex items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                Websites With Cookies
              </div>
              <div className="text-lg font-bold font-mono tabular-nums text-white mt-0.5">
                {(payload?.totalSites ?? 0).toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-400">
                {(payload?.totalCookies ?? 0).toLocaleString()} total cookies across{' '}
                {profiles.length} {profiles.length === 1 ? 'profile' : 'profiles'}
              </div>
            </div>
            <Globe className="w-5 h-5 text-slate-400 shrink-0" />
          </div>

          <div className="rounded-lg border border-sky-500/20 bg-[#0A131F]/95 px-4 py-3.5 flex items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                Ad &amp; Tracking Domains
              </div>
              <div
                className={`text-lg font-bold font-mono tabular-nums mt-0.5 ${
                  trackerCount > 0 ? 'text-red-400' : 'text-teal-300'
                }`}
              >
                {trackerCount.toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-400">
                {trackerCount > 0
                  ? 'Safe to remove without signing you out'
                  : 'No known ad/tracking domains detected'}
              </div>
            </div>
            {trackerCount > 0 ? (
              <ShieldAlert className="w-5 h-5 text-red-400 shrink-0" />
            ) : (
              <CheckCircle2 className="w-5 h-5 text-teal-300 shrink-0" />
            )}
          </div>

          <div className="rounded-lg border border-sky-500/20 bg-[#0A131F]/95 px-4 py-3.5 flex items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                Old / Unused (1+ Year)
              </div>
              <div
                className={`text-lg font-bold font-mono tabular-nums mt-0.5 ${
                  staleCount > 0 ? 'text-amber-300' : 'text-teal-300'
                }`}
              >
                {staleCount.toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-400">
                {staleCount > 0
                  ? 'Websites sitting untouched for over a year'
                  : 'No multi-year stale cookies detected'}
              </div>
            </div>
            {staleCount > 0 ? (
              <Clock className="w-5 h-5 text-amber-300 shrink-0" />
            ) : (
              <CheckCircle2 className="w-5 h-5 text-teal-300 shrink-0" />
            )}
          </div>
        </section>

        {/* Warnings / Notices */}
        {warnings.length > 0 && (
          <section role="status" className="rounded-lg pb-alert-warning px-4 py-3 space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>Scan Notes</span>
            </div>
            <ul className="list-disc pl-5 text-xs text-slate-200 space-y-1">
              {warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </section>
        )}

        {/* Fatal Scan Error */}
        {scanError && (
          <section
            role="alert"
            className="rounded-lg pb-alert-critical px-4 py-3 flex items-center gap-2.5 text-xs"
          >
            <ShieldAlert className="w-4 h-4 text-red-400 shrink-0" />
            <span>{scanError}</span>
          </section>
        )}

        {/* Live Progress / Dry-Run / Cleanup Outcome Banner */}
        <CookieResultBanner
          isDryRunning={isDryRunning}
          isCleaning={isCleaning}
          progressEvents={progressEvents}
          lastDryRunResult={lastDryRunResult}
          lastCleanupResult={lastCleanupResult}
          onDismiss={clearCleanupResults}
        />

        {/* Per-Site Explorer & Filter Panel */}
        <BrowserCookiesPanel
          profiles={profiles}
          allSites={allSites}
          filteredSites={filteredSites}
          filter={filter}
          browserFilter={browserFilter}
          searchQuery={searchQuery}
          sortBy={sortBy}
          cleanupMode={cleanupMode}
          selectedSiteIds={selectedSiteIds}
          selectionSummary={selectionSummary}
          isScanning={isScanning}
          isDryRunning={isDryRunning}
          isCleaning={isCleaning}
          onSetFilter={setFilter}
          onSetBrowserFilter={setBrowserFilter}
          onSetSearchQuery={setSearchQuery}
          onSetSortBy={setSortBy}
          onSetCleanupMode={setCleanupMode}
          onToggleSite={toggleSite}
          onToggleAllVisibleSites={toggleAllVisibleSites}
          onSelectAllTrackers={selectAllTrackers}
          onSelectStaleSites={selectStaleSites}
          onClearSelection={clearSelection}
          onRunDryRun={() => void runDryRun()}
          onRequestCleanup={() => setConfirmOpen(true)}
        />

        {/* Preview-First Confirmation Dialog */}
        <CookiePreviewModal
          open={confirmOpen}
          isElectron={isElectron}
          sites={allSites}
          selectedSiteIds={selectedSiteIds}
          selectionSummary={selectionSummary}
          cleanupMode={cleanupMode}
          dryRunResult={lastDryRunResult}
          isCleaning={isCleaning}
          onChangeMode={setCleanupMode}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={() => void handleConfirmCleanup()}
        />
      </div>
    </main>
  );
};
