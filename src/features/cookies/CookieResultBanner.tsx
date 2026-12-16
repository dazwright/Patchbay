/**
 * @fileoverview Live progress and post-run feedback banner for per-site cookie
 * dry-run previews and surgical SQLite cleanup results.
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
 * Status banner showing live progress during dry-run or SQLite cleanup,
 * followed by a dismissible outcome breakdown and expandable log.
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
              ? 'Calculating exact site cookie preview (no databases will be modified)...'
              : 'Removing selected site cookies from browser databases...'}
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
    !isSuccess && activeResult.totalSkippedRunning > 0 && activeResult.totalCookiesRemoved === 0;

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
                    {activeResult.totalCookiesRemoved.toLocaleString()}
                  </span>{' '}
                  {activeResult.totalCookiesRemoved === 1 ? 'cookie' : 'cookies'} across{' '}
                  <span className="font-mono tabular-nums">
                    {activeResult.totalSitesCleaned.toLocaleString()}
                  </span>{' '}
                  {activeResult.totalSitesCleaned === 1 ? 'site' : 'sites'} ready to remove (no
                  databases changed).
                </>
              ) : isSuccess ? (
                <>
                  Cleanup finished: removed{' '}
                  <span className="font-mono tabular-nums">
                    {activeResult.totalCookiesRemoved.toLocaleString()}
                  </span>{' '}
                  {activeResult.totalCookiesRemoved === 1 ? 'cookie' : 'cookies'} across{' '}
                  <span className="font-mono tabular-nums">
                    {activeResult.totalSitesCleaned.toLocaleString()}
                  </span>{' '}
                  {activeResult.totalSitesCleaned === 1 ? 'site' : 'sites'}.
                </>
              ) : blockedOnlyByRunning ? (
                'Selected browsers are currently running. Close them first, then try again.'
              ) : (
                activeResult.logs[activeResult.logs.length - 1] ||
                "Couldn't remove cookies for the selected sites."
              )}
            </div>

            {activeResult.totalSkippedRunning > 0 && (
              <div className="text-[11px] opacity-90">
                <span className="font-mono tabular-nums font-semibold">
                  {activeResult.totalSkippedRunning.toLocaleString()}
                </span>{' '}
                {activeResult.totalSkippedRunning === 1
                  ? 'site was skipped because its browser is currently open.'
                  : 'sites were skipped because their browsers are currently open.'}
              </div>
            )}

            {activeResult.totalSkippedLocked > 0 && (
              <div className="text-[11px] opacity-90">
                <span className="font-mono tabular-nums font-semibold">
                  {activeResult.totalSkippedLocked.toLocaleString()}
                </span>{' '}
                {activeResult.totalSkippedLocked === 1
                  ? 'site was skipped because its browser database was locked.'
                  : 'sites were skipped because their browser databases were locked.'}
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
              key={`${o.browserId}-${o.profileName}`}
              className="rounded border border-white/10 bg-[#070D14]/60 px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
            >
              <span className="truncate text-slate-200">
                <strong className="text-white">{o.browserName}</strong> ({o.profileName}) —{' '}
                {o.message}
              </span>
              <span className="font-mono tabular-nums text-white font-semibold shrink-0">
                {o.cookiesRemoved.toLocaleString()}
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
