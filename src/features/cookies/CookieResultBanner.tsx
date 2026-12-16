/**
 * @fileoverview Live progress and post-run feedback banner for browser cookie
 * dry-run previews and live cleanup results, including honest `skippedRunning`
 * and `skippedLocked` reporting.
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
import type { CookieCleanupResult, CookieProgressEvent } from '../../types/cookies';
import { formatBytes } from '../../services/diskCleanerService';

/** Props for {@link CookieResultBanner}. */
interface CookieResultBannerProps {
  isDryRunning: boolean;
  isCleaning: boolean;
  progressEvents: CookieProgressEvent[];
  lastDryRunResult: CookieCleanupResult | null;
  lastCleanupResult: CookieCleanupResult | null;
  onDismiss: () => void;
}

/**
 * Status banner rendered above browser cards to show live progress during a
 * dry run or cleanup, followed by a dismissible summary and expandable log.
 */
export const CookieResultBanner: React.FC<CookieResultBannerProps> = ({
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
      <section role="status" className="rounded-lg pb-alert-info px-4 py-3 space-y-2 text-xs">
        <div className="flex items-center gap-2.5 font-semibold text-white">
          <RotateCw className="w-4 h-4 text-slate-300 animate-spin shrink-0" />
          <span>
            {isDryRunning
              ? 'Checking selected browser cookie files (no files will be modified)...'
              : 'Clearing selected browser cookie files...'}
          </span>
        </div>
        {latest && (
          <div className="font-mono text-[11px] text-slate-300 pl-6">{latest.message}</div>
        )}
      </section>
    );
  }

  const activeResult = lastCleanupResult ?? lastDryRunResult;
  if (!activeResult) return null;

  const isPreview = activeResult.dryRun;
  const isSuccess = activeResult.success;
  const blockedOnlyByRunning =
    !isSuccess && activeResult.totalSkippedRunning > 0 && activeResult.totalFilesRemoved === 0;

  const toneClass = isPreview
    ? 'pb-alert-info'
    : isSuccess
      ? 'pb-alert-ok'
      : blockedOnlyByRunning
        ? 'pb-alert-warning'
        : 'pb-alert-critical';

  return (
    <section role="status" className={`rounded-lg px-4 py-3.5 space-y-3 text-xs ${toneClass}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          {isPreview ? (
            <Eye className="w-4 h-4 text-slate-300 shrink-0 mt-0.5" />
          ) : isSuccess ? (
            <CheckCircle2 className="w-4 h-4 text-teal-300 shrink-0 mt-0.5" />
          ) : blockedOnlyByRunning ? (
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
                  across {activeResult.totalFilesRemoved.toLocaleString()} cookie{' '}
                  {activeResult.totalFilesRemoved === 1 ? 'file' : 'files'} ready to remove (no
                  files changed).
                </>
              ) : isSuccess ? (
                <>
                  Cookies cleared: freed{' '}
                  <span className="font-mono tabular-nums">
                    {formatBytes(activeResult.totalBytesFreed)}
                  </span>{' '}
                  ({activeResult.totalFilesRemoved.toLocaleString()} cookie{' '}
                  {activeResult.totalFilesRemoved === 1 ? 'file' : 'files'} removed).
                </>
              ) : blockedOnlyByRunning ? (
                'Selected browsers are currently running. Close them first, then try again.'
              ) : (
                activeResult.logs[activeResult.logs.length - 1] ||
                "Couldn't clear cookies for the selected profiles."
              )}
            </div>

            {activeResult.totalSkippedRunning > 0 && (
              <div className="text-[11px] opacity-90">
                <span className="font-mono tabular-nums font-semibold">
                  {activeResult.totalSkippedRunning}
                </span>{' '}
                {activeResult.totalSkippedRunning === 1
                  ? 'profile was skipped because its browser is currently open.'
                  : 'profiles were skipped because their browsers are currently open.'}
              </div>
            )}

            {activeResult.totalSkippedLocked > 0 && activeResult.totalSkippedRunning === 0 && (
              <div className="text-[11px] opacity-90">
                <span className="font-mono tabular-nums font-semibold">
                  {activeResult.totalSkippedLocked.toLocaleString()}
                </span>{' '}
                locked cookie{' '}
                {activeResult.totalSkippedLocked === 1
                  ? 'file was safely skipped.'
                  : 'files were safely skipped.'}
              </div>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss cookie cleanup status"
          className="p-1 rounded hover:bg-white/10 text-slate-300 hover:text-white cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Per-Profile Outcome Breakdown */}
      {activeResult.outcomes.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pl-6">
          {activeResult.outcomes.map((o) => (
            <div
              key={o.targetId}
              className="rounded border border-white/10 bg-[#070D14]/60 px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
            >
              <span className="truncate text-slate-200">
                <strong className="text-white">{o.browserName}</strong> ({o.profileName}) —{' '}
                {o.message}
              </span>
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
