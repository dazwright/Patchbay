/**
 * @fileoverview Preview-first confirmation dialog before surgically removing
 * selected site or tracking cookies from browser SQLite databases.
 */

import React from 'react';
import {
  AlertTriangle,
  Cookie,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CookieCleanupMode,
  CookieCleanupResult,
  CookieSiteId,
  CookieSiteRecord,
} from '../../types/cookies';
import type { CookieSelectionSummary } from '../../services/cookieCleanerService';

/** Props for {@link CookiePreviewModal}. */
interface CookiePreviewModalProps {
  open: boolean;
  isElectron: boolean;
  sites: CookieSiteRecord[];
  selectedSiteIds: CookieSiteId[];
  selectionSummary: CookieSelectionSummary;
  cleanupMode: CookieCleanupMode;
  dryRunResult: CookieCleanupResult | null;
  isCleaning: boolean;
  onChangeMode: (mode: CookieCleanupMode) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

const MAX_LISTED_SITES = 25;

/**
 * Safety gate dialog displayed before surgical SQLite row deletion begins.
 */
export const CookiePreviewModal: React.FC<CookiePreviewModalProps> = ({
  open,
  isElectron,
  sites,
  selectedSiteIds,
  selectionSummary,
  cleanupMode,
  dryRunResult,
  isCleaning,
  onChangeMode,
  onCancel,
  onConfirm,
}) => {
  if (!open) return null;

  const selectedSet = new Set(selectedSiteIds);
  const chosenSites = sites.filter((s) => selectedSet.has(s.id));
  const previewSites = chosenSites.slice(0, MAX_LISTED_SITES);
  const remainingCount = Math.max(0, chosenSites.length - previewSites.length);

  const estimatedCookies =
    dryRunResult && dryRunResult.dryRun && dryRunResult.success && dryRunResult.mode === cleanupMode
      ? dryRunResult.totalCookiesRemoved
      : selectionSummary.effectiveCookiesToRemove;

  const onlyTrackersOrTrackingOnly =
    selectionSummary.selectedRegularSiteCount === 0 || cleanupMode === 'tracking_only';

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
                Confirm Site Cookie Removal
              </h2>
              <p className="text-[11px] text-slate-400">
                Only cookies for the sites listed below will be deleted—other sites stay untouched.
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
              <div className="text-xs font-semibold text-slate-200">Cookies to remove</div>
              <div className="text-[11px] text-slate-400">
                Across {selectionSummary.selectedSiteCount.toLocaleString()}{' '}
                {selectionSummary.selectedSiteCount === 1 ? 'selected site' : 'selected sites'} (
                {selectionSummary.selectedTrackerSiteCount} tracker{' '}
                {selectionSummary.selectedTrackerSiteCount === 1 ? 'domain' : 'domains'},{' '}
                {selectionSummary.selectedRegularSiteCount} regular{' '}
                {selectionSummary.selectedRegularSiteCount === 1 ? 'site' : 'sites'})
              </div>
            </div>
            <div className="text-lg font-bold font-mono tabular-nums text-white">
              {estimatedCookies.toLocaleString()}
            </div>
          </div>

          {/* Cleanup Mode Selector when regular sites are included */}
          {selectionSummary.selectedRegularSiteCount > 0 && (
            <div className="rounded-md border border-sky-500/20 bg-[#070D14] p-3 space-y-2 text-xs">
              <div className="font-semibold text-slate-200">
                For regular websites in your selection:
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onChangeMode('all')}
                  aria-pressed={cleanupMode === 'all'}
                  className={`px-3 py-2 rounded text-left cursor-pointer border transition-colors ${
                    cleanupMode === 'all'
                      ? 'bg-[#38BDF8]/15 border-[#38BDF8]/60 text-white'
                      : 'bg-[#0B1624] border-slate-700 text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <div className="font-semibold">Remove all site cookies</div>
                  <div className="text-[11px] text-slate-400">
                    Removes every cookie for those sites (signs out of those sites).
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onChangeMode('tracking_only')}
                  aria-pressed={cleanupMode === 'tracking_only'}
                  className={`px-3 py-2 rounded text-left cursor-pointer border transition-colors ${
                    cleanupMode === 'tracking_only'
                      ? 'bg-[#38BDF8]/15 border-[#38BDF8]/60 text-white'
                      : 'bg-[#0B1624] border-slate-700 text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <div className="font-semibold">Tracking cookies only</div>
                  <div className="text-[11px] text-slate-400">
                    Deletes ad &amp; analytics cookies while keeping logins intact.
                  </div>
                </button>
              </div>
            </div>
          )}

          {/* Selected Site List */}
          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-slate-300">Selected websites:</div>
            <div className="rounded border border-sky-500/20 bg-[#070D14] divide-y divide-sky-500/10 max-h-48 overflow-y-auto">
              {previewSites.map((site) => {
                const countToRemove =
                  cleanupMode === 'tracking_only' && !site.isKnownTrackerDomain
                    ? site.trackerCookieCount
                    : site.cookieCount;
                return (
                  <div
                    key={site.id}
                    className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-100 flex items-center gap-2 flex-wrap">
                        <span className="font-mono truncate">{site.domain}</span>
                        {site.isKnownTrackerDomain && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold pb-badge-critical">
                            <ShieldAlert className="w-3 h-3 shrink-0" />
                            <span>Tracker</span>
                          </span>
                        )}
                        {site.isBrowserRunning && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold pb-badge-warning">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span>Open (will skip)</span>
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {site.browserName} · {site.profileName}
                      </div>
                    </div>
                    <span className="font-mono tabular-nums font-semibold text-slate-200 shrink-0">
                      {countToRemove} {countToRemove === 1 ? 'cookie' : 'cookies'}
                    </span>
                  </div>
                );
              })}
              {remainingCount > 0 && (
                <div className="px-3.5 py-2 text-[11px] text-slate-400 font-mono">
                  + {remainingCount.toLocaleString()} more selected{' '}
                  {remainingCount === 1 ? 'site' : 'sites'}
                </div>
              )}
            </div>
          </div>

          {/* Safety Callouts */}
          <div className="space-y-2 text-xs">
            {onlyTrackersOrTrackingOnly ? (
              <div className="rounded pb-alert-ok px-3.5 py-2.5 flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-teal-300 shrink-0 mt-0.5" />
                <span>
                  <strong>Safe for your logins:</strong> Removing ad/tracking domains and tracking
                  cookies will not sign you out of your websites, and saved passwords &amp;
                  bookmarks are never touched.
                </span>
              </div>
            ) : (
              <div className="rounded pb-alert-warning px-3.5 py-2.5 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                <span>
                  <strong>Selected regular websites will sign out:</strong> Removing all cookies
                  for {selectionSummary.selectedRegularSiteCount} regular{' '}
                  {selectionSummary.selectedRegularSiteCount === 1 ? 'website' : 'websites'} will
                  sign you out of those specific sites only. All other sites stay signed in.
                </span>
              </div>
            )}

            {selectionSummary.hasRunningSelected && (
              <div className="rounded pb-alert-warning px-3.5 py-2.5 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                <span>
                  <strong>Open browser detected:</strong>{' '}
                  {selectionSummary.runningBrowserNames.join(', ')}{' '}
                  {selectionSummary.runningBrowserNames.length === 1 ? 'is' : 'are'} currently
                  running. Sites in open browsers will be safely skipped.
                </span>
              </div>
            )}

            {!isElectron && (
              <div className="rounded pb-alert-warning px-3.5 py-2.5 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                <span>
                  You&apos;re in <strong>web preview mode</strong>. Deleting real browser cookies
                  requires the PatchBay Windows desktop app.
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
            disabled={
              isCleaning || !isElectron || chosenSites.length === 0 || estimatedCookies === 0
            }
            className="h-9 px-4 inline-flex items-center gap-1.5 rounded pb-btn-danger text-xs cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>
              {isCleaning
                ? 'Removing...'
                : `Confirm & Remove ${estimatedCookies.toLocaleString()} ${
                    estimatedCookies === 1 ? 'Cookie' : 'Cookies'
                  }`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
