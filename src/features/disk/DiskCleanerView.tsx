/**
 * @fileoverview Section 3 shell scaffold: Disk Usage & Safe Cleaner.
 *
 * Wired to the locked `src/types/disk.ts` + `window.electronAPI.scanDiskUsage` /
 * `runDiskCleanup` contract in Phase 0; full allowlisted cleaner backend
 * (`electron/diskCleaner.cjs`) and interactive storage UI are built in Phase 2.
 */

import React from 'react';
import { ArrowLeft, FolderTree, HardDrive, Lock, ShieldAlert, Trash2 } from 'lucide-react';
import { SystemSpecs } from '../../types/driver';

interface DiskCleanerViewProps {
  specs: SystemSpecs;
  onJumpToUpdates: () => void;
}

export const DiskCleanerView: React.FC<DiskCleanerViewProps> = ({ specs, onJumpToUpdates }) => {
  return (
    <main className="flex-1 min-h-0 overflow-y-auto cad-grid-bg p-6 lg:p-8">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header card */}
        <section className="rounded-lg border border-sky-500/25 bg-[#0A131F]/95 p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold tracking-wider text-[#38BDF8] bg-[#070D14] border border-sky-500/30 px-2.5 py-1 rounded">
                <HardDrive className="w-3.5 h-3.5" />
                <span>SECTION 03 · DISK USAGE &amp; SAFE CLEANER</span>
              </div>
              <h1 className="text-xl font-bold tracking-tight text-white">
                Storage Telemetry &amp; Allowlisted Cleanup
              </h1>
              <p className="text-sm text-slate-300 max-w-2xl">
                Analyzes logical volumes, locates space-heavy directories, and safely reclaims
                temporary files, stale SDIO caches, and superseded Windows OEM Driver Store
                packages—with mandatory dry-run previews and locked-file transparency.
              </p>
            </div>

            <button
              type="button"
              onClick={onJumpToUpdates}
              className="h-9 px-3 inline-flex items-center gap-1.5 rounded border border-sky-500/30 bg-[#0B1624] hover:border-[#38BDF8] text-slate-200 hover:text-white font-mono text-xs font-semibold transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>DRIVER UPDATES</span>
            </button>
          </div>

          <div className="mt-5 pt-4 border-t border-sky-500/15 flex flex-wrap items-center gap-x-6 gap-y-2 font-mono text-xs text-slate-400 tabular-nums">
            <span>
              HOST: <strong className="text-slate-100">{specs.osBuild}</strong>
            </span>
            <span>
              SAFETY MODEL:{' '}
              <strong className="text-[#34D399]">SERVER-SIDE ALLOWLIST ONLY</strong>
            </span>
            <span>
              CONTRACT STATUS:{' '}
              <strong className="text-[#34D399]">IPC LOCKED (PHASE 2 READY)</strong>
            </span>
          </div>
        </section>

        {/* Planned Phase 2 Modules */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="rounded-lg border border-sky-500/20 bg-[#0B1624]/90 p-5 space-y-2">
            <div className="flex items-center gap-2 font-mono text-xs font-semibold text-[#38BDF8]">
              <Trash2 className="w-4 h-4" />
              <span>STALE DRIVER STORE</span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Cross-references <code className="font-mono text-sky-300">pnputil /enum-drivers</code>{' '}
              against active signed drivers to safely reclaim superseded OEM packages without ever
              using <code className="font-mono">/force</code>.
            </p>
          </div>

          <div className="rounded-lg border border-sky-500/20 bg-[#0B1624]/90 p-5 space-y-2">
            <div className="flex items-center gap-2 font-mono text-xs font-semibold text-[#FBBF24]">
              <FolderTree className="w-4 h-4" />
              <span>SPACE BREAKDOWN</span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Depth-limited, symlink-safe volume and folder usage scanner highlighting the largest
              space consumers per drive alongside safe cleanup categories.
            </p>
          </div>

          <div className="rounded-lg border border-sky-500/20 bg-[#0B1624]/90 p-5 space-y-2">
            <div className="flex items-center gap-2 font-mono text-xs font-semibold text-[#34D399]">
              <Lock className="w-4 h-4" />
              <span>HARD SAFETY GATES</span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Renderer never sends raw delete paths. Every run previews exact reclaimable bytes and
              reports in-use files honestly under <code className="font-mono">skippedLocked</code>.
            </p>
          </div>
        </section>

        <section className="rounded-lg border border-sky-500/20 bg-[#0A131F]/80 p-4 flex items-center gap-3 font-mono text-xs text-slate-300">
          <ShieldAlert className="w-4 h-4 text-[#38BDF8] shrink-0" />
          <span>
            IPC contract <code className="text-[#38BDF8]">scanDiskUsage</code>,{' '}
            <code className="text-[#38BDF8]">analyzeFolderUsage</code>,{' '}
            <code className="text-[#38BDF8]">runDiskCleanup</code>, and{' '}
            <code className="text-[#38BDF8]">onDiskProgress</code> are registered. Run Phase 2A (
            <code className="text-slate-100">core/disk-cleaner</code>) and Phase 2B (
            <code className="text-slate-100">design/disk-cleaner-ui</code>) to activate live disk
            cleaning.
          </span>
        </section>
      </div>
    </main>
  );
};
