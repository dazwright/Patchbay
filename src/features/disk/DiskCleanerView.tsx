/**
 * @fileoverview Section 03 view: Disk Usage & Safe Cleaner.
 *
 * Displays live drive capacity metrics, strictly allowlisted cleanup categories
 * with per-item Driver Store & SDIO inspection, optional on-demand read-only
 * admin scanning for locked system folders, preview-first dry-run & safety
 * confirmation modal, and read-only folder size exploration powered by
 * `useDiskCleaner` (`electron/diskCleaner.cjs`).
 */

import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  FolderTree,
  HardDrive,
  Lock,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { SystemSpecs } from '../../types/driver';
import type { DiskCleanerController } from '../../hooks/useDiskCleaner';
import { DriveVolumesCard } from './DriveVolumesCard';
import { CleanupCategoriesPanel } from './CleanupCategoriesPanel';
import { FolderUsagePanel } from './FolderUsagePanel';
import { CleanupPreviewModal } from './CleanupPreviewModal';
import { CleanupResultBanner } from './CleanupResultBanner';

type DiskSubTab = 'cleanup' | 'folders';

/** Props for {@link DiskCleanerView}, wired to `useDiskCleaner` in `App.tsx`. */
interface DiskCleanerViewProps {
  controller: DiskCleanerController;
  specs: SystemSpecs;
  /** Navigates back to Section 01 (Driver Updates). */
  onJumpToUpdates: () => void;
}

/**
 * Top-level Section 03 workspace combining drive volume telemetry, allowlisted
 * cleanup categories, read-only folder breakdown, and the preview-first modal.
 */
export const DiskCleanerView: React.FC<DiskCleanerViewProps> = ({
  controller,
  specs,
  onJumpToUpdates,
}) => {
  const {
    isElectron,
    payload,
    isScanning,
    isAdminScanning,
    scanError,
    selectedCategoryIds,
    selectedItemIds,
    selectionSummary,
    folderUsage,
    analyzingFolderPath,
    isAnalyzingFolder,
    folderProgressMessage,
    folderError,
    isDryRunning,
    isCleaning,
    progressEvents,
    lastDryRunResult,
    lastCleanupResult,
    runDiskScan,
    toggleCategory,
    toggleCategoryItem,
    selectSafeDefaults,
    clearSelection,
    analyzeFolder,
    runDryRun,
    executeCleanup,
    clearCleanupResults,
  } = controller;

  const [activeTab, setActiveTab] = useState<DiskSubTab>('cleanup');
  const [confirmOpen, setConfirmOpen] = useState<boolean>(false);

  const categories = payload?.categories ?? [];
  const volumes = payload?.volumes ?? [];
  const warnings = payload?.warnings ?? [];

  /** Switches to Folder Breakdown and immediately analyzes the clicked drive root. */
  const handleInspectDrive = (driveRoot: string) => {
    setActiveTab('folders');
    void analyzeFolder(driveRoot, 2);
  };

  /** Closes the confirmation dialog before running live cleanup so progress shows in the banner. */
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
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#38BDF8] bg-[#070D14] border border-sky-500/30 px-2.5 py-1 rounded">
                <HardDrive className="w-3.5 h-3.5" />
                <span>Disk Cleanup</span>
              </div>
              <h1 className="text-xl font-bold tracking-tight text-white">
                Free Up Disk Space
              </h1>
              <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
                See what&apos;s taking up room on your drives and safely remove temporary files,
                caches, and old unused driver backups. You can preview every cleanup before
                anything is deleted.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isElectron && payload?.hasLockedFolders && (
                <button
                  type="button"
                  disabled={isScanning || isCleaning || isDryRunning}
                  onClick={() => void runDiskScan({ includeAdminFolders: true })}
                  title="Ask Windows for one-time administrator permission to check locked system folders like Windows Temp"
                  className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded border border-[#FBBF24]/45 bg-[#FBBF24]/10 hover:bg-[#FBBF24]/20 disabled:opacity-50 text-[#FBBF24] text-xs font-semibold transition-colors cursor-pointer"
                >
                  {isAdminScanning ? (
                    <RotateCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Lock className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isAdminScanning ? 'Scanning with Admin...' : 'Scan Locked Folders (Admin)'}
                  </span>
                </button>
              )}

              <button
                type="button"
                disabled={isScanning || isCleaning || isDryRunning}
                onClick={() => void runDiskScan()}
                className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded border border-[#38BDF8]/40 bg-[#38BDF8]/10 hover:bg-[#38BDF8]/20 disabled:opacity-50 text-[#38BDF8] text-xs font-semibold transition-colors cursor-pointer"
              >
                <RotateCw
                  className={`w-3.5 h-3.5 ${isScanning && !isAdminScanning ? 'animate-spin' : ''}`}
                />
                <span>{isScanning && !isAdminScanning ? 'Scanning...' : 'Scan Again'}</span>
              </button>

              <button
                type="button"
                onClick={onJumpToUpdates}
                className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded border border-sky-500/30 bg-[#0B1624] hover:border-[#38BDF8] text-slate-200 hover:text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Drivers</span>
              </button>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-sky-500/15 flex flex-wrap items-center gap-x-6 gap-y-1.5 text-xs text-slate-400">
            <span>
              System: <strong className="text-slate-100">{specs.osBuild}</strong>
            </span>
            <span>
              Safety:{' '}
              <strong className="text-[#34D399]">Approved junk folders only</strong>
            </span>
            <span>
              Mode:{' '}
              <strong className={isElectron ? 'text-[#34D399]' : 'text-[#FBBF24]'}>
                {isElectron ? 'Safe preview-first cleaner' : 'Web preview'}
              </strong>
            </span>
            {payload?.scanStats && (
              <span>
                Scanned:{' '}
                <strong className="font-mono tabular-nums text-slate-200">
                  {payload.scanStats.foldersChecked} targeted folders ·{' '}
                  {payload.scanStats.filesScanned.toLocaleString()} items (
                  {(payload.scanStats.durationMs / 1000).toFixed(1)}s)
                </strong>
              </span>
            )}
            {payload?.adminScanUsed && (
              <span className="inline-flex items-center gap-1 text-[#34D399] font-semibold">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Locked system folders inspected</span>
              </span>
            )}
          </div>
        </section>

        {/* Warnings / Notices */}
        {warnings.length > 0 && (
          <section
            role="status"
            className="rounded-lg border border-[#FBBF24]/35 bg-[#FBBF24]/8 px-4 py-3 space-y-1.5"
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-[#FBBF24]">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>Scan Notes</span>
            </div>
            <ul className="list-disc pl-5 text-xs text-slate-300 space-y-1">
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
            className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 flex items-center gap-2.5 text-xs text-rose-200"
          >
            <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{scanError}</span>
          </section>
        )}

        {/* Live Progress / Dry-Run Preview / Cleanup Result Banner */}
        <CleanupResultBanner
          isDryRunning={isDryRunning}
          isCleaning={isCleaning}
          progressEvents={progressEvents}
          lastDryRunResult={lastDryRunResult}
          lastCleanupResult={lastCleanupResult}
          onDismiss={clearCleanupResults}
        />

        {/* Drive Capacity & Reclaimable Space Overview */}
        <DriveVolumesCard
          payload={payload}
          selectionSummary={selectionSummary}
          isScanning={isScanning}
          onInspectDrive={handleInspectDrive}
        />

        {/* Tabbed Storage Workspace */}
        <section className="rounded-lg border border-sky-500/25 bg-[#0A131F]/95 overflow-hidden">
          <div
            role="tablist"
            aria-label="Disk cleanup views"
            className="flex overflow-x-auto whitespace-nowrap border-b border-sky-500/20 bg-[#070D14]/80 px-3 pt-2 gap-1 text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'cleanup'}
              onClick={() => setActiveTab('cleanup')}
              className={`px-3.5 py-2.5 inline-flex items-center gap-2 border-b-2 transition-colors cursor-pointer ${
                activeTab === 'cleanup'
                  ? 'border-[#38BDF8] text-[#38BDF8] font-semibold bg-[#0A131F]'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Cleanup Categories</span>
              <span className="px-1.5 py-0.5 rounded font-mono text-[10px] tabular-nums border border-sky-500/25 bg-[#070D14] text-slate-300">
                {categories.length}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'folders'}
              onClick={() => setActiveTab('folders')}
              className={`px-3.5 py-2.5 inline-flex items-center gap-2 border-b-2 transition-colors cursor-pointer ${
                activeTab === 'folders'
                  ? 'border-[#38BDF8] text-[#38BDF8] font-semibold bg-[#0A131F]'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <FolderTree className="w-3.5 h-3.5" />
              <span>Folder Breakdown</span>
            </button>
          </div>

          <div className="p-4 sm:p-5">
            {activeTab === 'cleanup' && (
              <CleanupCategoriesPanel
                categories={categories}
                selectedCategoryIds={selectedCategoryIds}
                selectedItemIds={selectedItemIds}
                selectionSummary={selectionSummary}
                isElectron={isElectron}
                isScanning={isScanning}
                isAdminScanning={isAdminScanning}
                isDryRunning={isDryRunning}
                isCleaning={isCleaning}
                onToggleCategory={toggleCategory}
                onToggleItem={toggleCategoryItem}
                onSelectSafeDefaults={selectSafeDefaults}
                onClearSelection={clearSelection}
                onScanWithAdmin={() => void runDiskScan({ includeAdminFolders: true })}
                onRunDryRun={() => void runDryRun()}
                onOpenConfirmModal={() => setConfirmOpen(true)}
              />
            )}

            {activeTab === 'folders' && (
              <FolderUsagePanel
                volumes={volumes}
                folderUsage={folderUsage}
                analyzingFolderPath={analyzingFolderPath}
                isAnalyzingFolder={isAnalyzingFolder}
                folderProgressMessage={folderProgressMessage}
                folderError={folderError}
                onAnalyzeFolder={(rootPath, maxDepth) => void analyzeFolder(rootPath, maxDepth)}
              />
            )}
          </div>
        </section>
      </div>

      {/* Preview-First Confirmation Modal */}
      <CleanupPreviewModal
        open={confirmOpen}
        isElectron={isElectron}
        categories={categories}
        selectedCategoryIds={selectedCategoryIds}
        selectedItemIds={selectedItemIds}
        selectionSummary={selectionSummary}
        dryRunResult={lastDryRunResult}
        isCleaning={isCleaning}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void handleConfirmCleanup()}
      />
    </main>
  );
};
