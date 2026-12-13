/**
 * @fileoverview Mandatory pre-uninstall confirmation modal for Section 04.
 *
 * Summarizes queued apps, displays loud warnings for shared runtimes, driver
 * suites, and protected Windows system apps (requiring an explicit Expert
 * override checkbox for `system_critical` apps), offers System Restore Point
 * and Silent Uninstall toggles, and streams live `onAppProgress` logs.
 */

import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppProgressEvent,
  AppUninstallRequest,
  AppUninstallResult,
  InstalledAppItem,
} from '../../types/apps';
import { formatBytes } from '../../services/diskCleanerService';
import { getSafetyTierMeta } from '../../services/appManagerService';

/** Props for {@link UninstallConfirmModal}. */
interface UninstallConfirmModalProps {
  apps: InstalledAppItem[];
  isElectron: boolean;
  defaultSilent: boolean;
  isUninstalling: boolean;
  progressEvents: AppProgressEvent[];
  lastResult: AppUninstallResult | null;
  onConfirm: (request: AppUninstallRequest) => Promise<void>;
  onClose: () => void;
}

/**
 * Safety-gated confirmation modal shown before any single or batch uninstall runs.
 * Enforces explicit Expert acknowledgement whenever a protected Windows package is included.
 */
export const UninstallConfirmModal: React.FC<UninstallConfirmModalProps> = ({
  apps,
  isElectron,
  defaultSilent,
  isUninstalling,
  progressEvents,
  lastResult,
  onConfirm,
  onClose,
}) => {
  const [silent, setSilent] = useState<boolean>(defaultSilent);
  const [createRestorePoint, setCreateRestorePoint] = useState<boolean>(true);
  const [allowProtectedOverride, setAllowProtectedOverride] = useState<boolean>(false);

  const hasProtected = apps.some((a) => a.isProtectedSystemApp);
  const hasRuntimeOrDriver = apps.some(
    (a) => a.safetyTier === 'shared_runtime' || a.safetyTier === 'driver_suite'
  );
  const anySupportsSilent = apps.some((a) => a.supportsSilentUninstall);
  const totalBytes = apps.reduce((sum, a) => sum + (a.estimatedSizeBytes || 0), 0);

  // Safety gate: block execution while busy or if a protected system app lacks Expert override.
  const canProceed =
    apps.length > 0 && !isUninstalling && (!hasProtected || allowProtectedOverride);

  /** Builds the typed IPC uninstall payload and invokes the parent execution callback. */
  const handleRun = async () => {
    if (!canProceed) return;
    await onConfirm({
      appIds: apps.map((a) => a.id),
      silent: anySupportsSilent ? silent : false,
      createRestorePoint,
      allowProtectedOverride: hasProtected ? allowProtectedOverride : undefined,
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="uninstall-modal-title"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-2xl rounded-lg border border-sky-500/30 bg-[#0A131F] shadow-2xl flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-sky-500/20 bg-[#0B1624] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Trash2 className="w-5 h-5 text-rose-400 shrink-0" />
            <div>
              <h2 id="uninstall-modal-title" className="text-base font-bold text-white">
                Confirm Uninstall ({apps.length} {apps.length === 1 ? 'App' : 'Apps'})
              </h2>
              <p className="text-xs text-slate-400">
                Runs each app&apos;s official uninstaller one at a time, then scans for leftover
                files for you to review.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isUninstalling}
            onClick={onClose}
            aria-label="Close confirmation dialog"
            className="p-1.5 rounded text-slate-400 hover:text-white hover:bg-sky-500/10 disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {!isElectron && (
            <div className="rounded border border-[#FBBF24]/40 bg-[#FBBF24]/10 p-3 text-xs text-amber-100">
              <strong>Browser Preview Mode:</strong> Live uninstalling is disabled in a web browser.
              Open the PatchBay Windows desktop app to uninstall programs.
            </div>
          )}

          {hasProtected && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/50 bg-rose-500/15 p-3.5 text-xs text-rose-100 space-y-2"
            >
              <div className="font-bold flex items-center gap-2 text-rose-300">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>Protected Windows System Package Included</span>
              </div>
              <p>
                One or more selected apps are critical to Windows features or the Microsoft Store.
                Removing them may cause built-in Windows features to stop working.
              </p>
              <label className="flex items-center gap-2 pt-1 font-semibold text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowProtectedOverride}
                  disabled={isUninstalling}
                  onChange={(e) => setAllowProtectedOverride(e.target.checked)}
                  className="accent-rose-500 w-4 h-4"
                />
                <span>I understand the risk (Expert override to allow protected app removal)</span>
              </label>
            </div>
          )}

          {hasRuntimeOrDriver && (
            <div
              role="alert"
              className="rounded-lg border border-orange-400/45 bg-orange-500/10 p-3.5 text-xs text-orange-100 flex items-start gap-2.5"
            >
              <AlertTriangle className="w-4 h-4 text-orange-300 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-orange-200">
                  Shared Runtime or Hardware Driver Selected
                </div>
                <p className="mt-0.5 opacity-90">
                  Removing shared runtimes (such as Visual C++ or .NET) can stop other games or
                  apps from launching. Removing graphics or network driver suites can temporarily
                  reset display or network features.
                </p>
              </div>
            </div>
          )}

          {/* Selected Apps Summary */}
          <div className="rounded-lg border border-sky-500/20 bg-[#070D14] divide-y divide-sky-500/10 max-h-48 overflow-y-auto">
            {apps.map((app) => {
              const safetyMeta = getSafetyTierMeta(app.safetyTier);
              return (
                <div key={app.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-100 truncate">{app.name}</div>
                    <div className="text-[11px] text-slate-400 truncate">
                      {app.publisher} · v{app.version}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`px-2 py-0.5 rounded border text-[10px] font-medium ${safetyMeta.badgeClass}`}
                    >
                      {safetyMeta.shortLabel}
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-slate-300 w-16 text-right">
                      {app.estimatedSizeBytes ? formatBytes(app.estimatedSizeBytes) : '—'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {totalBytes > 0 && (
            <div className="text-xs text-slate-400 flex items-center justify-between px-1">
              <span>Estimated space used by selected apps:</span>
              <span className="font-mono font-semibold text-[#38BDF8] tabular-nums">
                {formatBytes(totalBytes)}
              </span>
            </div>
          )}

          {/* Safety & Execution Toggles */}
          <div className="rounded-lg border border-sky-500/20 bg-[#0B1624] p-3.5 space-y-3 text-xs">
            <label className="flex items-start justify-between gap-3 cursor-pointer">
              <div>
                <div className="font-semibold text-slate-100 flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#34D399]" />
                  <span>Create a Windows System Restore Point first (Recommended)</span>
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Lets you roll back Windows settings if removing an app causes unexpected issues.
                </p>
              </div>
              <input
                type="checkbox"
                checked={createRestorePoint}
                disabled={isUninstalling}
                onChange={(e) => setCreateRestorePoint(e.target.checked)}
                className="accent-[#34D399] w-4 h-4 mt-0.5 shrink-0"
              />
            </label>

            <label
              className={`flex items-start justify-between gap-3 pt-2.5 border-t border-sky-500/15 ${
                anySupportsSilent ? 'cursor-pointer' : 'opacity-50'
              }`}
            >
              <div>
                <div className="font-semibold text-slate-100">
                  Run Quiet / Silent Uninstall where supported
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Skips extra &quot;Next → Next&quot; prompts for Winget, MSI, and Store apps. Apps
                  that require an interactive wizard will open their normal window.
                </p>
              </div>
              <input
                type="checkbox"
                checked={anySupportsSilent ? silent : false}
                disabled={!anySupportsSilent || isUninstalling}
                onChange={(e) => setSilent(e.target.checked)}
                className="accent-[#38BDF8] w-4 h-4 mt-0.5 shrink-0"
              />
            </label>
          </div>

          {/* Live Execution Progress Stream */}
          {(isUninstalling || progressEvents.length > 0 || lastResult) && (
            <div className="rounded-lg border border-sky-500/25 bg-[#070D14] p-3 space-y-2">
              <div className="flex items-center justify-between text-[11px] font-mono text-[#38BDF8]">
                <span className="inline-flex items-center gap-1.5">
                  <Terminal className="w-3.5 h-3.5" />
                  <span>{isUninstalling ? 'UNINSTALL IN PROGRESS...' : 'UNINSTALL LOG'}</span>
                </span>
                {isUninstalling && <RotateCw className="w-3.5 h-3.5 animate-spin" />}
              </div>

              <div className="max-h-36 overflow-y-auto font-mono text-[11px] space-y-1 text-slate-300">
                {progressEvents.map((ev, idx) => (
                  <div key={idx} className="leading-relaxed">
                    <span className="text-slate-500 mr-1.5">[{ev.type}]</span>
                    <span>{ev.message}</span>
                  </div>
                ))}
                {lastResult && progressEvents.length === 0 && (
                  <>
                    {lastResult.outcomes.map((o) => (
                      <div key={o.appId} className="leading-relaxed">
                        <span className="text-slate-400 font-semibold">{o.appName}:</span>{' '}
                        <span>{o.message}</span>
                      </div>
                    ))}
                    {lastResult.error && lastResult.outcomes.length === 0 && (
                      <div className="text-rose-300">{lastResult.error}</div>
                    )}
                  </>
                )}
              </div>

              {lastResult && !isUninstalling && (
                <div
                  className={`pt-2 border-t border-sky-500/15 text-xs flex items-center gap-2 ${
                    lastResult.success ? 'text-[#34D399]' : 'text-[#FBBF24]'
                  }`}
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>
                    {lastResult.success
                      ? lastResult.leftovers.length > 0
                        ? `Finished uninstalling. Found ${lastResult.leftovers.length} leftover item(s) ready to review.`
                        : 'Finished uninstalling with no leftover folders detected.'
                      : lastResult.error === 'WEB_PREVIEW_READ_ONLY'
                      ? 'Uninstall blocked in browser preview mode.'
                      : 'Uninstall did not complete for all selected apps.'}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-sky-500/20 bg-[#0B1624] flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={isUninstalling}
            onClick={onClose}
            className="h-9 px-4 rounded border border-sky-500/25 bg-[#070D14] hover:border-sky-400 text-slate-300 hover:text-white text-xs font-semibold cursor-pointer disabled:opacity-40"
          >
            {lastResult ? 'Close' : 'Cancel'}
          </button>

          {!lastResult && (
            <button
              type="button"
              disabled={!canProceed}
              onClick={() => void handleRun()}
              className="h-9 px-4 rounded bg-rose-500 hover:bg-rose-400 disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
            >
              {isUninstalling ? (
                <>
                  <RotateCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Uninstalling...</span>
                </>
              ) : (
                <>
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>
                    Uninstall {apps.length} {apps.length === 1 ? 'App' : 'Apps'}
                  </span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
