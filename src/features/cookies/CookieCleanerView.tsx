/**
 * @fileoverview Section 05 view: Browser Cookie Cleaner.
 *
 * Displays detected desktop browser profiles (Chrome, Edge, Brave, Vivaldi,
 * Opera, Opera GX, Firefox), live running-browser status badges, preview-first
 * dry-run verification, and an explicit sign-out confirmation dialog powered
 * by `useCookieCleaner` (`electron/cookieCleaner.cjs`).
 */

import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Cookie,
  Globe,
  HardDrive,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { SystemSpecs } from '../../types/driver';
import type { CookieCleanerController } from '../../hooks/useCookieCleaner';
import { formatBytes } from '../../services/diskCleanerService';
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
 * Top-level Section 05 workspace for scanning and safely clearing desktop
 * browser cookie databases without touching saved passwords or bookmarks.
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
    selectedTargetIds,
    selectionSummary,
    isDryRunning,
    isCleaning,
    progressEvents,
    lastDryRunResult,
    lastCleanupResult,
    runCookieScan,
    toggleTarget,
    toggleBrowserTargets,
    selectClosedBrowsers,
    clearSelection,
    runDryRun,
    executeCleanup,
    clearCleanupResults,
  } = controller;

  const [confirmOpen, setConfirmOpen] = useState(false);

  const browsers = payload?.browsers ?? [];
  const targets = payload?.targets ?? [];
  const warnings = payload?.warnings ?? [];
  const runningCount = payload?.runningBrowsers.length ?? 0;

  /** Closes the confirmation dialog before running live cleanup so live progress shows in the banner. */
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
                <span>Browser Cookies</span>
              </div>
              <h1 className="text-xl font-bold tracking-tight text-white">
                Browser Cookie Cleaner
              </h1>
              <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
                Inspect cookie databases across Chrome, Edge, Brave, Vivaldi, Opera, and Firefox
                profiles. Only approved cookie files are removed—your saved passwords, bookmarks,
                and extensions are never touched.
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
                Safety: <strong className="text-teal-300">Cookie files only</strong>
              </span>
            </span>
            <span>
              Mode:{' '}
              <strong className={isElectron ? 'text-teal-300' : 'text-amber-300'}>
                {isElectron ? 'No admin prompt required' : 'Web preview'}
              </strong>
            </span>
            {payload?.scanStats && (
              <span>
                Scanned:{' '}
                <strong className="font-mono tabular-nums text-slate-200">
                  {payload.scanStats.browsersChecked} browsers · {payload.scanStats.profilesDetected}{' '}
                  {payload.scanStats.profilesDetected === 1 ? 'profile' : 'profiles'} (
                  {payload.scanStats.durationMs}ms)
                </strong>
              </span>
            )}
          </div>
        </section>

        {/* Telemetry KPI Strip (Non-Button Neutral Cards) */}
        <section
          aria-label="Browser cookie summary"
          className="grid grid-cols-1 sm:grid-cols-3 gap-3"
        >
          <div className="rounded-lg border border-sky-500/20 bg-[#0A131F]/95 px-4 py-3.5 flex items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                Detected Browsers
              </div>
              <div className="text-lg font-bold font-mono tabular-nums text-white mt-0.5">
                {browsers.length}
              </div>
              <div className="text-[11px] text-slate-400">
                {targets.length} {targets.length === 1 ? 'profile' : 'profiles'} with cookies
              </div>
            </div>
            <Globe className="w-5 h-5 text-slate-400 shrink-0" />
          </div>

          <div className="rounded-lg border border-sky-500/20 bg-[#0A131F]/95 px-4 py-3.5 flex items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                Cookie Storage
              </div>
              <div className="text-lg font-bold font-mono tabular-nums text-white mt-0.5">
                {formatBytes(payload?.totalReclaimableBytes ?? 0)}
              </div>
              <div className="text-[11px] text-slate-400">
                {(payload?.totalFiles ?? 0).toLocaleString()} cookie{' '}
                {(payload?.totalFiles ?? 0) === 1 ? 'file' : 'files'}
              </div>
            </div>
            <HardDrive className="w-5 h-5 text-slate-400 shrink-0" />
          </div>

          <div className="rounded-lg border border-sky-500/20 bg-[#0A131F]/95 px-4 py-3.5 flex items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                Open Browsers
              </div>
              <div
                className={`text-lg font-bold font-mono tabular-nums mt-0.5 ${
                  runningCount > 0 ? 'text-amber-300' : 'text-teal-300'
                }`}
              >
                {runningCount}
              </div>
              <div className="text-[11px] text-slate-400">
                {runningCount > 0
                  ? 'Close open browsers before clearing'
                  : 'All detected browsers are closed'}
              </div>
            </div>
            {runningCount > 0 ? (
              <AlertTriangle className="w-5 h-5 text-amber-300 shrink-0" />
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

        {/* Detected Browsers & Profiles */}
        <BrowserCookiesPanel
          browsers={browsers}
          targets={targets}
          selectedTargetIds={selectedTargetIds}
          selectionSummary={selectionSummary}
          isScanning={isScanning}
          isDryRunning={isDryRunning}
          isCleaning={isCleaning}
          onToggleTarget={toggleTarget}
          onToggleBrowser={toggleBrowserTargets}
          onSelectClosedBrowsers={selectClosedBrowsers}
          onClearSelection={clearSelection}
          onRunDryRun={() => void runDryRun()}
          onRequestCleanup={() => setConfirmOpen(true)}
        />

        {/* Preview-First Confirmation Dialog */}
        <CookiePreviewModal
          open={confirmOpen}
          isElectron={isElectron}
          targets={targets}
          selectedTargetIds={selectedTargetIds}
          selectionSummary={selectionSummary}
          dryRunResult={lastDryRunResult}
          isCleaning={isCleaning}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={() => void handleConfirmCleanup()}
        />
      </div>
    </main>
  );
};
