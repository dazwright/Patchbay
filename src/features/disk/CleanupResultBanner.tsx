/**
 * @fileoverview Live progress and post-run feedback banner for dry-run previews
 * and real disk cleanup results, including honest `skippedLocked` reporting.
 */

import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  RotateCw,
  ShieldAlert,
  Terminal,
  X,
} from 'lucide-react';
import type { DiskCleanupResult, DiskProgressEvent } from '../../types/disk';
import { formatBytes } from '../../services/diskCleanerService';

/** Props for {@link CleanupResultBanner}. */
interface CleanupResultBannerProps {
  isDryRunning: boolean;
  isCleaning: boolean;
  progressEvents: DiskProgressEvent[];
  lastDryRunResult: DiskCleanupResult | null;
  lastCleanupResult: DiskCleanupResult | null;
  onDismiss: () => void;
}

/**
 * Status banner rendered above drive telemetry to show live progress during a
 * dry run or cleanup, followed by a dismissible summary and expandable raw log.
 */
export const CleanupResultBanner: React.FC<CleanupResultBannerProps> = ({
  isDryRunning,
  isCleaning,
  progressEvents,
  lastDryRunResult,
  lastCleanupResult,
  onDismiss,
}) => {
  const [showLogs, setShowLogs] = useState(false);

  if (isDryRunning || isCleaning) {
    const latest = progressEvents[progressEvents.length - 1];
    return (
      <section
        role="status"
        className="rounded-lg pb-alert-info px-4 py-3 space-y-2 text-xs"
      >
        <div className="flex items-center gap-2.5 font-semibold text-white">
          <RotateCw className="w-4 h-4 text-slate-300 animate-spin shrink-0" />
          <span>
            {isDryRunning
              ? 'Calculating exact cleanup preview (no files will be modified)...'
              : 'Cleaning selected approved folders...'}
          </span>
        </div>
        {latest && (
          <div className="font-mono text-[11px] text-slate-300 pl-6">{latest.message}</div>
        )}
      </section>
    );
  }

  // Live cleanup results take precedence over any earlier dry-run preview.
  const activeResult = lastCleanupResult ?? lastDryRunResult;
  if (!activeResult) return null;

  const isPreview = activeResult.dryRun;
  const isCanceled = !!activeResult.canceledByUser;
  const isSuccess = activeResult.success;
  const allLocked =
    !isPreview &&
    !isCanceled &&
    isSuccess &&
    activeResult.totalItemsRemoved === 0 &&
    activeResult.totalSkippedLocked > 0;

  const toneClass = isPreview
    ? 'pb-alert-info'
    : isCanceled || allLocked
      ? 'pb-alert-warning'
      : isSuccess
        ? 'pb-alert-ok'
        : 'pb-alert-critical';

  return (
    <section role="status" className={`rounded-lg px-4 py-3.5 space-y-3 text-xs ${toneClass}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          {isPreview ? (
            <Eye className="w-4 h-4 text-slate-300 shrink-0 mt-0.5" />
          ) : isSuccess && !isCanceled && !allLocked ? (
            <CheckCircle2 className="w-4 h-4 text-teal-300 shrink-0 mt-0.5" />
          ) : isCanceled || allLocked ? (
            <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
          ) : (
            <ShieldAlert className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
          )}

          <div className="space-y-1">
            <div className="font-semibold">
              {isPreview ? (
                <>
                  Preview complete:{' '}
                  <span className="font-mono tabular-nums">
                    {formatBytes(activeResult.totalBytesFreed)}
                  </span>{' '}
                  across {activeResult.totalItemsRemoved.toLocaleString()}{' '}
                  {activeResult.totalItemsRemoved === 1 ? 'item' : 'items'} ready to remove (no
                  files changed).
                </>
              ) : isCanceled && activeResult.totalItemsRemoved === 0 ? (
                'Windows administrator permission was canceled, so system folders were not changed.'
              ) : allLocked ? (
                "No files could be removed right now because Windows or another app is currently using them."
              ) : isSuccess ? (
                <>
                  Cleanup finished: freed{' '}
                  <span className="font-mono tabular-nums">
                    {formatBytes(activeResult.totalBytesFreed)}
                  </span>{' '}
                  ({activeResult.totalItemsRemoved.toLocaleString()}{' '}
                  {activeResult.totalItemsRemoved === 1 ? 'item' : 'items'} removed).
                </>
              ) : (
                activeResult.logs[activeResult.logs.length - 1] ||
                "Cleanup couldn't finish for all selected categories."
              )}
            </div>

            {activeResult.totalSkippedLocked > 0 && (
              <div className="text-[11px] opacity-90">
                <span className="font-mono tabular-nums font-semibold">
                  {activeResult.totalSkippedLocked.toLocaleString()}
                </span>{' '}
                {activeResult.totalSkippedLocked === 1
                  ? 'file currently in use was safely skipped.'
                  : 'files currently in use were safely skipped.'}
              </div>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss cleanup status"
          className="p-1 rounded hover:bg-white/10 text-slate-300 hover:text-white cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Per-Category Outcome Breakdown */}
      {activeResult.outcomes.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pl-6">
          {activeResult.outcomes.map((o) => (
            <div
              key={o.categoryId}
              className="rounded border border-white/10 bg-[#070D14]/60 px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
            >
              <span className="truncate text-slate-200">{o.message}</span>
              <span className="font-mono tabular-nums text-white font-semibold shrink-0">
                {formatBytes(o.bytesFreed)}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Expandable Activity Log */}
      {activeResult.logs.length > 0 && (
        <div className="pl-6">
          <button
            type="button"
            onClick={() => setShowLogs((prev) => !prev)}
            className="inline-flex items-center gap-1 text-[11px] font-semibold opacity-85 hover:opacity-100 cursor-pointer"
          >
            {showLogs ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
            <Terminal className="w-3 h-3" />
            <span>
              {showLogs ? 'Hide' : 'Show'} activity log ({activeResult.logs.length})
            </span>
          </button>

          {showLogs && (
            <pre className="mt-2 rounded border border-white/10 bg-[#070D14]/90 p-2.5 font-mono text-[11px] text-slate-300 overflow-x-auto whitespace-pre-wrap max-h-44 overflow-y-auto">
              {activeResult.logs.join('\n')}
            </pre>
          )}
        </div>
      )}
    </section>
  );
};
