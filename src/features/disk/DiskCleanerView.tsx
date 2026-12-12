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
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#38BDF8] bg-[#070D14] border border-sky-500/30 px-2.5 py-1 rounded">
                <HardDrive className="w-3.5 h-3.5" />
                <span>Disk Cleanup</span>
              </div>
              <h1 className="text-xl font-bold tracking-tight text-white">
                Free Up Disk Space
              </h1>
              <p className="text-sm text-slate-300 max-w-2xl leading-relaxed">
                See what&apos;s taking up space on your drives and safely remove temporary files and
                old driver backups. You&apos;ll always see a preview before anything is deleted.
              </p>
            </div>

            <button
              type="button"
              onClick={onJumpToUpdates}
              className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded border border-sky-500/30 bg-[#0B1624] hover:border-[#38BDF8] text-slate-200 hover:text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Drivers</span>
            </button>
          </div>

          <div className="mt-5 pt-4 border-t border-sky-500/15 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-400">
            <span>
              System: <strong className="text-slate-100">{specs.osBuild}</strong>
            </span>
            <span>
              Safety:{' '}
              <strong className="text-[#34D399]">Approved junk folders only</strong>
            </span>
            <span>
              Status:{' '}
              <strong className="text-[#38BDF8]">Coming soon</strong>
            </span>
          </div>
        </section>

        {/* Planned Features */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="rounded-lg border border-sky-500/20 bg-[#0B1624]/90 p-5 space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#38BDF8]">
              <Trash2 className="w-4 h-4" />
              <span>Old Driver Backups</span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Finds old, unused copies of drivers that Windows keeps around after updates so you
              can safely reclaim storage space.
            </p>
          </div>

          <div className="rounded-lg border border-sky-500/20 bg-[#0B1624]/90 p-5 space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#FBBF24]">
              <FolderTree className="w-4 h-4" />
              <span>Storage Breakdown</span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Shows which drives and folders are taking up the most room on your PC alongside safe
              cleanup categories.
            </p>
          </div>

          <div className="rounded-lg border border-sky-500/20 bg-[#0B1624]/90 p-5 space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#34D399]">
              <Lock className="w-4 h-4" />
              <span>Built-In Safety Checks</span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Only safe, pre-approved folders can be cleaned. You&apos;ll see exactly how much space
              will be freed first, and files currently in use are safely skipped.
            </p>
          </div>
        </section>

        <section className="rounded-lg border border-sky-500/20 bg-[#0A131F]/80 p-4 flex items-center gap-3 text-xs text-slate-300">
          <ShieldAlert className="w-4 h-4 text-[#38BDF8] shrink-0" />
          <span>
            Disk Cleanup is coming in an upcoming update. Check back soon to scan your drives and
            free up space safely.
          </span>
        </section>
      </div>
    </main>
  );
};
