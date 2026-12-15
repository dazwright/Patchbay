/**
 * @fileoverview Section 04 view: Installed Apps Manager.
 *
 * Split-screen CAD blueprint workspace featuring a searchable/sortable table of
 * Win32, MSI, Microsoft Store, and Winget-matched applications, a right-hand
 * App Inspector Drawer tightly linked to the sequential uninstall queue, a
 * persistent Uninstall History log, mandatory pre-uninstall confirmation modal,
 * and post-uninstall leftover file review.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  AppWindow,
  Eye,
  EyeOff,
  FolderX,
  HardDrive,
  History,
  RotateCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type { SystemSpecs } from '../../types/driver';
import type { AppUninstallRequest, InstalledAppItem } from '../../types/apps';
import type { InstalledAppsController } from '../../hooks/useInstalledApps';
import { formatBytes } from '../../services/diskCleanerService';
import {
  filterAndSortApps,
  type AppQuickFilter,
  type AppSortField,
  type SortDirection,
} from '../../services/appManagerService';
import { AppListTable } from './AppListTable';
import { AppInspectorDrawer } from './AppInspectorDrawer';
import { UninstallConfirmModal } from './UninstallConfirmModal';
import { LeftoverReviewModal } from './LeftoverReviewModal';
import { UninstallHistoryPanel } from './UninstallHistoryPanel';

interface InstalledAppsViewProps {
  controller: InstalledAppsController;
  specs: SystemSpecs;
  onJumpToUpdates: () => void;
  onJumpToDriver?: (driverId: string) => void;
  onJumpToDisk: () => void;
}

type AppsSubView = 'installed' | 'history';

const QUICK_FILTERS: Array<{ id: AppQuickFilter; label: string }> = [
  { id: 'all', label: 'All Apps' },
  { id: 'bloatware', label: 'Bloatware / OEM' },
  { id: 'large', label: 'Large (>500 MB)' },
  { id: 'store', label: 'Store Apps' },
  { id: 'runtimes', label: 'Runtimes' },
  { id: 'drivers', label: 'Driver Suites' },
];

export const InstalledAppsView: React.FC<InstalledAppsViewProps> = ({
  controller,
  onJumpToUpdates,
  onJumpToDriver,
  onJumpToDisk,
}) => {
  const {
    isElectron,
    payload,
    apps,
    isScanning,
    scanError,
    includeSystemApps,
    setIncludeSystemApps,
    selectedAppId,
    setSelectedAppId,
    selectedApp,
    queuedAppIds,
    queuedApps,
    toggleQueueApp,
    clearQueue,
    isUninstalling,
    isCleaningLeftovers,
    progressEvents,
    lastUninstallResult,
    pendingLeftovers,
    lastLeftoverResult,
    uninstallHistory,
    clearUninstallHistory,
    runAppScan,
    executeUninstall,
    executeLeftoverCleanup,
    dismissLeftovers,
    clearResults,
  } = controller;

  const [subView, setSubView] = useState<AppsSubView>('installed');
  const [query, setQuery] = useState<string>('');
  const [quickFilter, setQuickFilter] = useState<AppQuickFilter>('all');
  const [sortField, setSortField] = useState<AppSortField>('name');
  const [sortDir, setSortDir] = useState<SortDirection>('asc');
  const [silentMode, setSilentMode] = useState<boolean>(true);
  const [confirmTargets, setConfirmTargets] = useState<InstalledAppItem[] | null>(null);
  const [showLeftoversModal, setShowLeftoversModal] = useState<boolean>(false);

  // Always start with a clean queue and no pre-selected app whenever the Apps
  // window is opened so stale selections can never cause accidental uninstalls.
  useEffect(() => {
    clearQueue();
    setSelectedAppId(null);
  }, [clearQueue, setSelectedAppId]);

  const visibleApps = useMemo(
    () =>
      filterAndSortApps(apps, {
        query,
        quickFilter,
        sortField,
        sortDir,
      }),
    [apps, query, quickFilter, sortField, sortDir]
  );

  const handleChangeSort = (field: AppSortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(field === 'size' || field === 'installDate' ? 'desc' : 'asc');
    }
  };

  const handleOpenConfirmForSingle = (app: InstalledAppItem) => {
    clearResults();
    setConfirmTargets([app]);
  };

  const handleOpenConfirmForQueue = () => {
    if (queuedApps.length === 0) return;
    clearResults();
    setConfirmTargets(queuedApps);
  };

  const handleConfirmUninstall = async (request: AppUninstallRequest) => {
    const result = await executeUninstall(request);
    if (result && result.leftovers && result.leftovers.length > 0) {
      setConfirmTargets(null);
      setShowLeftoversModal(true);
    }
  };

  const handleCloseConfirm = () => {
    setConfirmTargets(null);
    clearResults();
  };

  const handleCloseLeftovers = () => {
    setShowLeftoversModal(false);
    dismissLeftovers();
  };

  const bloatwareCount = payload?.bloatwareCount ?? 0;
  const totalEstimatedBytes = payload?.totalEstimatedBytes ?? 0;

  return (
    <main className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden cad-grid-bg">
      {/* Left Pane: Summary Strip, Sub-View Switcher, Filters, Batch Queue, and Table / History */}
      <div className="flex-1 min-w-0 min-h-0 overflow-y-auto p-4 lg:p-6 space-y-4">
        {/* Section Header + KPI Strip */}
        <section className="rounded-lg border border-sky-500/25 bg-[#0A131F]/95 p-4 lg:p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-slate-400">
                <AppWindow className="w-3.5 h-3.5" />
                <span>Installed Apps</span>
              </div>
              <h1 className="text-xl font-bold tracking-tight text-white">
                Installed Apps Manager
              </h1>
              <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
                See every desktop and Microsoft Store app on your PC with plain-English
                explanations, remove unwanted bloatware cleanly, and review leftover folders before
                anything is deleted.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {pendingLeftovers.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowLeftoversModal(true)}
                  className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded pb-btn-caution-outline text-xs cursor-pointer"
                >
                  <FolderX className="w-3.5 h-3.5" />
                  <span>Review {pendingLeftovers.length} Leftovers</span>
                </button>
              )}

              <button
                type="button"
                disabled={isScanning || isUninstalling}
                onClick={() => void runAppScan()}
                className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded pb-btn-action text-xs cursor-pointer"
              >
                <RotateCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                <span>{isScanning ? 'Scanning Apps...' : 'Scan Again'}</span>
              </button>

              <button
                type="button"
                onClick={onJumpToDisk}
                className="h-9 px-3 inline-flex items-center gap-1.5 rounded pb-btn-secondary text-xs cursor-pointer"
              >
                <HardDrive className="w-3.5 h-3.5 text-slate-300" />
                <span>Disk Cleanup</span>
              </button>
            </div>
          </div>

          {/* Compact Telemetry Counters (consistently non-button readouts) */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="rounded border border-slate-700/70 bg-[#070D14] px-3 py-2">
              <div className="text-[10px] font-mono uppercase text-slate-400">Visible Apps</div>
              <div className="font-mono text-base font-bold text-white tabular-nums mt-0.5">
                {apps.length}
              </div>
            </div>
            <div className="rounded border border-slate-700/70 bg-[#070D14] px-3 py-2">
              <div className="text-[10px] font-mono uppercase text-slate-400">Bloatware / OEM</div>
              <div
                className={`font-mono text-base font-bold tabular-nums mt-0.5 ${
                  bloatwareCount > 0 ? 'text-amber-300' : 'text-white'
                }`}
              >
                {bloatwareCount}
              </div>
            </div>
            <div className="rounded border border-slate-700/70 bg-[#070D14] px-3 py-2">
              <div className="text-[10px] font-mono uppercase text-slate-400">Reported Size</div>
              <div className="font-mono text-base font-bold text-white tabular-nums mt-0.5">
                {totalEstimatedBytes > 0 ? formatBytes(totalEstimatedBytes) : '—'}
              </div>
            </div>
            <div className="rounded border border-slate-700/70 bg-[#070D14] px-3 py-2">
              <div className="text-[10px] font-mono uppercase text-slate-400">Uninstalled Log</div>
              <div className="font-mono text-base font-bold text-white tabular-nums mt-0.5">
                {uninstallHistory.length}
              </div>
            </div>
          </div>

          {/* Sub-View Switcher: Installed Apps vs Uninstall History */}
          <div className="flex items-center gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => setSubView('installed')}
              className={`h-8 px-3 rounded border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                subView === 'installed'
                  ? 'border-[#38BDF8] bg-[#38BDF8]/15 text-[#38BDF8]'
                  : 'border-sky-500/20 bg-[#070D14] text-slate-400 hover:text-slate-100'
              }`}
            >
              <AppWindow className="w-3.5 h-3.5" />
              <span>Installed Apps ({apps.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setSubView('history')}
              className={`h-8 px-3 rounded border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                subView === 'history'
                  ? 'border-[#38BDF8] bg-[#38BDF8]/15 text-[#38BDF8]'
                  : 'border-sky-500/20 bg-[#070D14] text-slate-400 hover:text-slate-100'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span>Uninstall History ({uninstallHistory.length})</span>
            </button>
          </div>
        </section>

        {subView === 'history' ? (
          <UninstallHistoryPanel
            records={uninstallHistory}
            onClearHistory={clearUninstallHistory}
          />
        ) : (
          <>
            {/* Browser Preview or Partial Scan Warnings */}
            {payload?.warnings && payload.warnings.length > 0 && (
              <div role="status" className="rounded-lg pb-alert-warning px-4 py-2.5 text-xs flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  {payload.warnings.map((w, i) => (
                    <p key={i}>{w}</p>
                  ))}
                </div>
              </div>
            )}

            {/* Toolbar: Search, Quick Filters, and Protected System Apps Toggle */}
            <section className="rounded-lg border border-sky-500/20 bg-[#0A131F]/90 p-3.5 space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search apps, publishers, or Winget IDs..."
                    aria-label="Search installed apps"
                    className="w-full h-9 pl-9 pr-3 rounded bg-[#070D14] border border-sky-500/25 focus:border-[#38BDF8] focus:outline-none text-xs text-slate-100 placeholder:text-slate-500"
                  />
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={includeSystemApps}
                  onClick={() => setIncludeSystemApps(!includeSystemApps)}
                  className={`h-9 px-3 rounded text-xs inline-flex items-center gap-1.5 cursor-pointer ${
                    includeSystemApps ? 'pb-btn-caution-outline' : 'pb-btn-secondary'
                  }`}
                >
                  {includeSystemApps ? (
                    <Eye className="w-3.5 h-3.5" />
                  ) : (
                    <EyeOff className="w-3.5 h-3.5 text-slate-400" />
                  )}
                  <span>Show protected system apps</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {QUICK_FILTERS.map((f) => {
                  const active = quickFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setQuickFilter(f.id)}
                      className={`px-2.5 py-1 rounded border text-xs font-medium transition-colors cursor-pointer ${
                        active
                          ? 'border-[#38BDF8] bg-[#38BDF8]/15 text-[#38BDF8]'
                          : 'border-sky-500/20 bg-[#070D14] text-slate-400 hover:text-slate-100 hover:border-sky-500/40'
                      }`}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Sticky Batch Queue Bar with Removable Queued App Chips */}
            {queuedApps.length > 0 && (
              <section className="rounded-lg border border-slate-600/80 bg-[#0B1624] px-4 py-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs text-slate-200">
                    <strong className="text-white font-mono tabular-nums">
                      {queuedApps.length}
                    </strong>{' '}
                    {queuedApps.length === 1 ? 'app queued' : 'apps queued'} for sequential
                    uninstall (one at a time to avoid Windows Installer conflicts).
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={clearQueue}
                      className="h-8 px-3 rounded pb-btn-secondary text-xs inline-flex items-center gap-1 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Clear Queue</span>
                    </button>
                    <button
                      type="button"
                      disabled={isUninstalling}
                      onClick={handleOpenConfirmForQueue}
                      className="h-8 px-3.5 rounded pb-btn-danger text-xs inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Uninstall {queuedApps.length} Queued</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {queuedApps.map((qa) => (
                    <button
                      key={qa.id}
                      type="button"
                      onClick={() => toggleQueueApp(qa.id)}
                      title={`Remove ${qa.name} from uninstall queue`}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded pb-btn-secondary text-[11px] cursor-pointer"
                    >
                      <span className="truncate max-w-[180px]">{qa.name}</span>
                      <X className="w-3 h-3 shrink-0" />
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Loading, Error, or Live Table */}
            {isScanning && !payload ? (
              <div className="rounded-lg border border-slate-700/80 bg-[#0A131F]/95 p-10 text-center space-y-2.5">
                <RotateCw className="w-6 h-6 text-slate-300 animate-spin mx-auto" />
                <p className="text-sm font-semibold text-white">Scanning Installed Apps...</p>
                <p className="text-xs text-slate-400">
                  Reading Windows desktop programs, Microsoft Store packages, and Winget IDs.
                </p>
              </div>
            ) : scanError && apps.length === 0 ? (
              <div role="alert" className="rounded-lg pb-alert-critical p-6 text-center space-y-3">
                <ShieldAlert className="w-6 h-6 text-red-400 mx-auto" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-white">
                    Installed Apps Scan Unavailable
                  </p>
                  <p className="text-xs text-red-200 max-w-md mx-auto">{scanError}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void runAppScan()}
                  className="h-8 px-4 rounded pb-btn-positive text-xs cursor-pointer"
                >
                  Try Again
                </button>
              </div>
            ) : (
              <AppListTable
                apps={visibleApps}
                selectedAppId={selectedApp?.id ?? selectedAppId}
                queuedAppIds={queuedAppIds}
                sortField={sortField}
                sortDir={sortDir}
                onSelectApp={setSelectedAppId}
                onToggleQueue={toggleQueueApp}
                onChangeSort={handleChangeSort}
              />
            )}
          </>
        )}
      </div>

      {/* Right Pane: App Inspector Drawer */}
      <AppInspectorDrawer
        app={selectedApp}
        queuedApps={queuedApps}
        isQueued={selectedApp ? queuedAppIds.includes(selectedApp.id) : false}
        silentMode={silentMode}
        isBusy={isUninstalling || isCleaningLeftovers}
        onToggleSilentMode={setSilentMode}
        onToggleQueue={toggleQueueApp}
        onClearQueue={clearQueue}
        onRequestUninstallSingle={handleOpenConfirmForSingle}
        onRequestUninstallQueue={handleOpenConfirmForQueue}
        onJumpToDriver={onJumpToDriver}
        onJumpToUpdates={onJumpToUpdates}
        onJumpToDisk={onJumpToDisk}
      />

      {/* Pre-Uninstall Confirmation Modal */}
      {confirmTargets && (
        <UninstallConfirmModal
          apps={confirmTargets}
          isElectron={isElectron}
          defaultSilent={silentMode}
          isUninstalling={isUninstalling}
          progressEvents={progressEvents}
          lastResult={lastUninstallResult}
          onConfirm={handleConfirmUninstall}
          onClose={handleCloseConfirm}
        />
      )}

      {/* Post-Uninstall Leftover File Review Modal */}
      {showLeftoversModal && (
        <LeftoverReviewModal
          leftovers={pendingLeftovers}
          isCleaning={isCleaningLeftovers}
          lastResult={lastLeftoverResult}
          onCleanSelected={async (ids) => {
            await executeLeftoverCleanup(ids, false);
          }}
          onClose={handleCloseLeftovers}
        />
      )}
    </main>
  );
};
