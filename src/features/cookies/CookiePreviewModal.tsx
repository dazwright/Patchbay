/**
 * @fileoverview Preview-first confirmation dialog before clearing browser cookie
 * databases. Explicitly warns that clearing cookies signs the user out of
 * websites while reassuring them that saved passwords and bookmarks are safe.
 */

import React from 'react';
import {
  AlertTriangle,
  Cookie,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BrowserCookieTarget,
  CookieCleanupResult,
  CookieTargetId,
} from '../../types/cookies';
import type { CookieSelectionSummary } from '../../services/cookieCleanerService';
import { formatBytes } from '../../services/diskCleanerService';

/** Props for {@link CookiePreviewModal}. */
interface CookiePreviewModalProps {
  open: boolean;
  isElectron: boolean;
  targets: BrowserCookieTarget[];
  selectedTargetIds: CookieTargetId[];
  selectionSummary: CookieSelectionSummary;
  dryRunResult: CookieCleanupResult | null;
  isCleaning: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Safety gate dialog displayed before live cookie database removal begins.
 */
export const CookiePreviewModal: React.FC<CookiePreviewModalProps> = ({
  open,
  isElectron,
  targets,
  selectedTargetIds,
  selectionSummary,
  dryRunResult,
  isCleaning,
  onCancel,
  onConfirm,
}) => {
  if (!open) return null;

  const selectedSet = new Set(selectedTargetIds);
  const chosenTargets = targets.filter((t) => selectedSet.has(t.id));

  const estimatedBytes =
    dryRunResult && dryRunResult.dryRun && dryRunResult.success
      ? dryRunResult.totalBytesFreed
      : selectionSummary.totalBytes;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cookie-confirm-title"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-xl rounded-lg border border-sky-500/35 bg-[#0A131F] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-sky-500/20 bg-[#070D14] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded border border-slate-700 bg-[#0B1624] flex items-center justify-center text-slate-200">
              <Cookie className="w-4 h-4" />
            </div>
            <div>
              <h2 id="cookie-confirm-title" className="text-sm font-bold text-white">
                Confirm Cookie Cleanup
              </h2>
              <p className="text-[11px] text-slate-400">
                Review the selected browser profiles before PatchBay deletes any cookie files.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isCleaning}
            aria-label="Close cookie cleanup confirmation dialog"
            className="p-1.5 rounded hover:bg-white/10 text-slate-400 hover:text-white cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 max-h-[70vh] overflow-y-auto">
          {/* Estimated Total */}
          <div className="rounded-md border border-slate-700/80 bg-[#0B1624] px-4 py-3 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-slate-200">
                Selected cookie data to remove
              </div>
              <div className="text-[11px] text-slate-400">
                {dryRunResult?.dryRun
                  ? 'Verified by cleanup preview'
                  : `${selectionSummary.selectedProfileCount} ${
                      selectionSummary.selectedProfileCount === 1 ? 'profile' : 'profiles'
                    } across ${selectionSummary.selectedBrowserCount} ${
                      selectionSummary.selectedBrowserCount === 1 ? 'browser' : 'browsers'
                    }`}
              </div>
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-white">
              {formatBytes(estimatedBytes)}
            </div>
          </div>

          {/* Selected Profile Breakdown */}
          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-slate-300">Selected browser profiles:</div>
            <div className="rounded border border-sky-500/20 bg-[#070D14] divide-y divide-sky-500/10">
              {chosenTargets.map((target) => (
                <div
                  key={target.id}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-100 flex items-center gap-2 flex-wrap">
                      <span>
                        {target.browserName} · {target.profileName}
                      </span>
                      {target.isBrowserRunning && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold pb-badge-warning">
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span>Running (will be skipped)</span>
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {target.fileCount} cookie {target.fileCount === 1 ? 'file' : 'files'} · Folder:{' '}
                      <span className="font-mono">{target.profileFolder}</span>
                    </div>
                  </div>
                  <span className="font-mono tabular-nums font-semibold text-slate-200 shrink-0">
                    {formatBytes(target.sizeBytes)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Safety Callouts */}
          <div className="space-y-2 text-xs">
            <div className="rounded pb-alert-warning px-3.5 py-2.5 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
              <span>
                <strong>You will be signed out of websites:</strong> Clearing cookies removes saved
                website sessions and site preferences in the selected profiles.
              </span>
            </div>

            {selectionSummary.hasRunningSelected && (
              <div className="rounded pb-alert-warning px-3.5 py-2.5 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                <span>
                  <strong>Open browser detected:</strong>{' '}
                  {selectionSummary.runningBrowserNames.join(', ')}{' '}
                  {selectionSummary.runningBrowserNames.length === 1 ? 'is' : 'are'} currently
                  running. Open browsers will be safely skipped so active cookie databases are never
                  corrupted.
                </span>
              </div>
            )}

            <div className="rounded pb-alert-ok px-3.5 py-2.5 flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-teal-300 shrink-0 mt-0.5" />
              <span>
                <strong>Passwords &amp; bookmarks are untouched:</strong> PatchBay only deletes
                approved cookie database files and never touches saved logins, bookmarks, or
                extensions.
              </span>
            </div>

            {!isElectron && (
              <div className="rounded pb-alert-warning px-3.5 py-2.5 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                <span>
                  You&apos;re in <strong>web preview mode</strong>. Deleting real browser cookie
                  files requires the PatchBay Windows desktop app.
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-sky-500/20 bg-[#070D14] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={isCleaning}
            className="h-9 px-4 rounded pb-btn-secondary text-xs cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isCleaning || !isElectron || chosenTargets.length === 0}
            className="h-9 px-4 inline-flex items-center gap-1.5 rounded pb-btn-danger text-xs cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{isCleaning ? 'Clearing...' : 'Confirm & Clear Cookies'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
