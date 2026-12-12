/**
 * @fileoverview Drive capacity overview and reclaimable storage KPI strip for
 * Section 03 (Disk Usage & Safe Cleaner).
 */

import React from 'react';
import { FolderSearch, HardDrive, ShieldCheck, Sparkles } from 'lucide-react';
import type { DiskScanPayload, DriveVolume } from '../../types/disk';
import {
  computeVolumeUsedPercent,
  formatBytes,
  type CleanupSelectionSummary,
} from '../../services/diskCleanerService';

/** Props for {@link DriveVolumesCard}. */
interface DriveVolumesCardProps {
  payload: DiskScanPayload | null;
  selectionSummary: CleanupSelectionSummary;
  isScanning: boolean;
  onInspectDrive: (driveRoot: string) => void;
}

/** Maps drive fullness percentage to CAD alert colors (>=90% critical rose, >=75% amber). */
function getUsageBarColor(percent: number): string {
  if (percent >= 90) return 'bg-rose-400';
  if (percent >= 75) return 'bg-[#FBBF24]';
  return 'bg-[#38BDF8]';
}

/** Matching foreground text color for drive free-space percentage readouts. */
function getUsageTextColor(percent: number): string {
  if (percent >= 90) return 'text-rose-400';
  if (percent >= 75) return 'text-[#FBBF24]';
  return 'text-[#38BDF8]';
}

/** Displays reclaimable space KPIs alongside capacity bars for every fixed local drive. */
export const DriveVolumesCard: React.FC<DriveVolumesCardProps> = ({
  payload,
  selectionSummary,
  isScanning,
  onInspectDrive,
}) => {
  const volumes: DriveVolume[] = payload?.volumes ?? [];
  const totalReclaimable = payload?.totalReclaimableBytes ?? 0;
  const totalCapacity = volumes.reduce((sum, v) => sum + v.totalBytes, 0);
  const totalFree = volumes.reduce((sum, v) => sum + v.freeBytes, 0);

  return (
    <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      {/* Left: Reclaimable Space KPI Summary */}
      <div className="lg:col-span-4 rounded-lg border border-sky-500/25 bg-[#0A131F]/95 p-5 flex flex-col justify-between gap-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#38BDF8]">
              <Sparkles className="w-3.5 h-3.5" />
              <span>Space You Can Free Up</span>
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#34D399]">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Approved folders</span>
            </span>
          </div>

          <div className="pt-1">
            <div className="text-3xl font-bold font-mono tabular-nums tracking-tight text-white">
              {isScanning && !payload ? 'Scanning...' : formatBytes(totalReclaimable)}
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Found across {payload?.categories.length ?? 8} safe cleanup categories.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5 pt-3 border-t border-sky-500/15">
          <div className="rounded border border-sky-500/20 bg-[#070D14] px-3 py-2">
            <div className="text-[11px] text-slate-400">Selected to clean</div>
            <div className="text-sm font-bold font-mono tabular-nums text-[#38BDF8] mt-0.5">
              {formatBytes(selectionSummary.totalBytes)}
            </div>
          </div>
          <div className="rounded border border-sky-500/20 bg-[#070D14] px-3 py-2">
            <div className="text-[11px] text-slate-400">Total free space</div>
            <div className="text-sm font-bold font-mono tabular-nums text-[#34D399] mt-0.5">
              {totalCapacity > 0 ? formatBytes(totalFree) : '—'}
            </div>
          </div>
        </div>
      </div>

      {/* Right: Connected Drive Volume Cards */}
      <div className="lg:col-span-8 rounded-lg border border-sky-500/25 bg-[#0A131F]/95 p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <HardDrive className="w-4 h-4 text-[#38BDF8]" />
            <span>Your Drives</span>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            {volumes.length} {volumes.length === 1 ? 'drive detected' : 'drives detected'}
          </span>
        </div>

        {volumes.length === 0 ? (
          <div className="rounded border border-sky-500/15 bg-[#070D14]/70 px-4 py-6 text-center text-xs text-slate-400">
            {isScanning
              ? 'Checking connected drives and available space...'
              : 'No fixed local drives were reported yet. Click Scan Again to refresh.'}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {volumes.map((vol) => {
              const usedPct = computeVolumeUsedPercent(vol.totalBytes, vol.usedBytes);
              const driveRoot = `${vol.driveLetter}\\`;
              return (
                <div
                  key={vol.driveLetter}
                  className="rounded-md border border-sky-500/20 bg-[#0B1624]/90 p-3.5 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono font-bold text-sm text-white">
                          {vol.driveLetter}
                        </span>
                        <span className="text-xs font-semibold text-slate-200 truncate">
                          {vol.label}
                        </span>
                        {vol.isSystemDrive && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold border border-[#38BDF8]/40 bg-[#38BDF8]/10 text-[#38BDF8]">
                            System
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                        {vol.mediaType !== 'Unknown' ? vol.mediaType : 'Local Drive'} ·{' '}
                        {vol.fileSystem}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onInspectDrive(driveRoot)}
                      aria-label={`Inspect folders on ${vol.driveLetter}`}
                      className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-sky-500/25 bg-[#070D14] hover:border-[#38BDF8] text-[11px] font-semibold text-slate-300 hover:text-[#38BDF8] transition-colors cursor-pointer shrink-0"
                    >
                      <FolderSearch className="w-3 h-3" />
                      <span>Inspect Folders</span>
                    </button>
                  </div>

                  {/* Capacity progress bar */}
                  <div className="space-y-1">
                    <div className="h-2 w-full rounded-full bg-[#070D14] border border-sky-500/15 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${getUsageBarColor(usedPct)}`}
                        style={{ width: `${usedPct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                      <span className="text-slate-300">
                        {formatBytes(vol.usedBytes)} / {formatBytes(vol.totalBytes)}
                      </span>
                      <span className={`font-semibold ${getUsageTextColor(usedPct)}`}>
                        {formatBytes(vol.freeBytes)} free ({usedPct}%)
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
};
