/**
 * @fileoverview Fixed right-hand CAD App Inspector Drawer for Section 04.
 *
 * Displays plain-English explanations ("What this app is" & "Safe to remove?"),
 * safety verdict warnings for shared runtimes / driver suites / OS components,
 * cross-section links to Drivers and Disk Cleanup, and a queue-linked Uninstall
 * footer that always names the exact app(s) being uninstalled so users cannot
 * accidentally remove the wrong program.
 */

import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FolderOpen,
  HardDrive,
  Info,
  ListMinus,
  ListPlus,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  VolumeX,
} from 'lucide-react';
import type { InstalledAppItem } from '../../types/apps';
import { formatBytes } from '../../services/diskCleanerService';
import { getSafetyTierMeta, getSourceBadgeMeta } from '../../services/appManagerService';

interface AppInspectorDrawerProps {
  app: InstalledAppItem | null;
  queuedApps: InstalledAppItem[];
  isQueued: boolean;
  silentMode: boolean;
  isBusy: boolean;
  onToggleSilentMode: (silent: boolean) => void;
  onToggleQueue: (appId: string) => void;
  onClearQueue: () => void;
  onRequestUninstallSingle: (app: InstalledAppItem) => void;
  onRequestUninstallQueue: () => void;
  onJumpToDriver?: (driverId: string) => void;
  onJumpToUpdates: () => void;
  onJumpToDisk: () => void;
}

export const AppInspectorDrawer: React.FC<AppInspectorDrawerProps> = ({
  app,
  queuedApps,
  isQueued,
  silentMode,
  isBusy,
  onToggleSilentMode,
  onToggleQueue,
  onClearQueue,
  onRequestUninstallSingle,
  onRequestUninstallQueue,
  onJumpToDriver,
  onJumpToUpdates,
  onJumpToDisk,
}) => {
  if (!app) {
    return (
      <aside
        aria-label="App inspector"
        className="w-full lg:w-[370px] xl:w-[410px] shrink-0 bg-[#0A131F] border-t lg:border-t-0 lg:border-l border-sky-500/25 p-5 flex flex-col justify-center items-center text-center space-y-3"
      >
        <Info className="w-8 h-8 text-sky-400/50" />
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-slate-200">Select an App to Inspect</h2>
          <p className="text-xs text-slate-400 max-w-xs">
            Click any program or tick its checkbox in the list to see what it does, whether
            it&apos;s safe to remove, and add it to your uninstall queue.
          </p>
        </div>

        {queuedApps.length > 0 && (
          <div className="w-full max-w-xs rounded-lg border border-rose-500/35 bg-rose-500/10 p-3 space-y-2.5 text-left">
            <div className="text-xs font-semibold text-rose-200">
              {queuedApps.length} {queuedApps.length === 1 ? 'app' : 'apps'} in uninstall queue
            </div>
            <p className="text-[11px] text-slate-300 truncate">
              {queuedApps.map((a) => a.name).join(', ')}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isBusy}
                onClick={onClearQueue}
                className="h-8 px-2.5 rounded border border-sky-500/25 bg-[#070D14] text-slate-300 hover:text-white text-xs font-medium cursor-pointer"
              >
                Clear
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={onRequestUninstallQueue}
                className="flex-1 h-8 px-3 rounded bg-rose-500 hover:bg-rose-400 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>
                  Uninstall Queue ({queuedApps.length})
                </span>
              </button>
            </div>
          </div>
        )}
      </aside>
    );
  }

  const safetyMeta = getSafetyTierMeta(app.safetyTier);
  const sourceMeta = getSourceBadgeMeta(app.source);
  const confidenceLabel =
    app.explanation.confidence === 'curated'
      ? 'Built-in guide'
      : app.explanation.confidence === 'metadata'
      ? 'From Windows file info'
      : 'Unrecognized app';

  const hasQueue = queuedApps.length > 0;
  const anySilentTarget = hasQueue
    ? queuedApps.some((a) => a.supportsSilentUninstall)
    : app.supportsSilentUninstall;

  return (
    <aside
      aria-label="App inspector"
      className="w-full lg:w-[370px] xl:w-[410px] shrink-0 bg-[#0A131F] border-t lg:border-t-0 lg:border-l border-sky-500/25 flex flex-col min-h-0"
    >
      {/* Header */}
      <div className="p-4 border-b border-sky-500/20 bg-[#0B1624] space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-white leading-snug break-words">{app.name}</h2>
            <p className="text-xs text-slate-400 truncate mt-0.5">{app.publisher}</p>
          </div>
          <span
            className={`px-2 py-0.5 rounded border font-mono text-[10px] font-semibold shrink-0 ${sourceMeta.className}`}
          >
            {sourceMeta.label}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-xs font-semibold ${safetyMeta.badgeClass}`}
          >
            {safetyMeta.needsLoudWarning ? (
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{safetyMeta.label}</span>
          </span>
        </div>
      </div>

      {/* Scrollable Inspector Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Loud Safety Warning Banner for Runtimes, Driver Suites, or System Protected */}
        {safetyMeta.needsLoudWarning && (
          <div
            role="alert"
            className={`rounded-lg border p-3 text-xs leading-relaxed flex items-start gap-2.5 ${safetyMeta.bannerClass}`}
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold">
                {app.safetyTier === 'system_critical'
                  ? 'Protected Windows Component'
                  : app.safetyTier === 'shared_runtime'
                  ? 'Shared Runtime Warning'
                  : 'Linked Hardware Driver Software'}
              </div>
              <p className="opacity-90">{app.explanation.removalImpact}</p>
            </div>
          </div>
        )}

        {/* Plain-English "What this app is" */}
        <section className="rounded-lg border border-sky-500/20 bg-[#070D14]/85 p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[11px] font-mono uppercase tracking-wider text-[#38BDF8]">
              What This App Is
            </h3>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#0B1624] border border-sky-500/20 text-slate-400">
              {confidenceLabel}
            </span>
          </div>
          <p className="text-xs text-slate-200 leading-relaxed">{app.explanation.summary}</p>
        </section>

        {/* Plain-English "Safe to Remove?" */}
        {!safetyMeta.needsLoudWarning && (
          <section className="rounded-lg border border-sky-500/20 bg-[#070D14]/85 p-3.5 space-y-1.5">
            <h3 className="text-[11px] font-mono uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#34D399]" />
              <span>What Happens If You Remove It</span>
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">{app.explanation.removalImpact}</p>
          </section>
        )}

        {/* Technical Telemetry Grid */}
        <section className="rounded-lg border border-sky-500/20 bg-[#070D14]/85 p-3.5 space-y-2.5">
          <h3 className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
            Program Details
          </h3>
          <dl className="grid grid-cols-2 gap-2.5 text-xs">
            <div>
              <dt className="text-[10px] uppercase font-mono text-slate-500">Version</dt>
              <dd className="font-mono text-slate-200 truncate mt-0.5">{app.version}</dd>
            </div>
            <div>
              <dt className="text-[10px] uppercase font-mono text-slate-500">Estimated Size</dt>
              <dd className="font-mono tabular-nums text-slate-200 mt-0.5">
                {typeof app.estimatedSizeBytes === 'number' && app.estimatedSizeBytes > 0
                  ? formatBytes(app.estimatedSizeBytes)
                  : 'Not reported'}
              </dd>
            </div>
            <div>
              <dt className="text-[10px] uppercase font-mono text-slate-500">Installed Date</dt>
              <dd className="font-mono tabular-nums text-slate-200 mt-0.5">
                {app.installDate || 'Not reported'}
              </dd>
            </div>
            <div>
              <dt className="text-[10px] uppercase font-mono text-slate-500">Quiet Uninstall</dt>
              <dd className="text-slate-200 mt-0.5">
                {app.supportsSilentUninstall ? 'Supported' : 'Interactive wizard'}
              </dd>
            </div>
          </dl>

          {app.wingetId && (
            <div className="pt-2 border-t border-sky-500/15">
              <div className="text-[10px] uppercase font-mono text-slate-500">Winget Package ID</div>
              <div className="font-mono text-[11px] text-[#38BDF8] break-all mt-0.5">
                {app.wingetId}
              </div>
            </div>
          )}

          {app.installLocation && (
            <div className="pt-2 border-t border-sky-500/15">
              <div className="text-[10px] uppercase font-mono text-slate-500 flex items-center gap-1">
                <FolderOpen className="w-3 h-3" />
                <span>Install Folder</span>
              </div>
              <div className="font-mono text-[11px] text-slate-300 break-all mt-0.5">
                {app.installLocation}
              </div>
            </div>
          )}
        </section>

        {/* Cross-Section Links (Drivers + Disk Cleanup) */}
        <section className="space-y-2">
          {(app.matchedDriverId || app.safetyTier === 'driver_suite') && (
            <button
              type="button"
              onClick={() => {
                if (app.matchedDriverId && onJumpToDriver) {
                  onJumpToDriver(app.matchedDriverId);
                } else {
                  onJumpToUpdates();
                }
              }}
              className="w-full px-3 py-2 rounded border border-[#38BDF8]/35 bg-[#38BDF8]/10 hover:bg-[#38BDF8]/20 text-[#38BDF8] text-xs font-semibold flex items-center justify-between transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-2">
                <Cpu className="w-3.5 h-3.5" />
                <span>Inspect Related Hardware Driver</span>
              </span>
              <span className="font-mono text-[10px]">DRIVERS →</span>
            </button>
          )}

          <button
            type="button"
            onClick={onJumpToDisk}
            className="w-full px-3 py-2 rounded border border-sky-500/25 bg-[#0B1624] hover:border-[#38BDF8]/60 text-slate-300 hover:text-white text-xs font-medium flex items-center justify-between transition-colors cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <HardDrive className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Reclaim More Space in Disk Cleanup</span>
            </span>
            <span className="font-mono text-[10px] text-slate-400">DISK →</span>
          </button>
        </section>
      </div>

      {/* Bottom Sticky Action Footer — Linked Directly to the Uninstall Queue */}
      <div className="p-4 border-t border-sky-500/20 bg-[#0B1624] space-y-3">
        {hasQueue && (
          <div className="rounded border border-sky-500/25 bg-[#070D14] px-3 py-2 text-[11px] space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#38BDF8]">
                Uninstall Queue ({queuedApps.length})
              </span>
              <button
                type="button"
                disabled={isBusy}
                onClick={onClearQueue}
                className="text-slate-400 hover:text-white cursor-pointer disabled:opacity-40"
              >
                Clear
              </button>
            </div>
            <p className="text-slate-300 truncate" title={queuedApps.map((a) => a.name).join(', ')}>
              {queuedApps.map((a) => a.name).join(', ')}
            </p>
          </div>
        )}

        <label
          className={`flex items-center justify-between gap-2 text-xs ${
            anySilentTarget ? 'text-slate-200 cursor-pointer' : 'text-slate-500'
          }`}
        >
          <span className="inline-flex items-center gap-1.5">
            <VolumeX className="w-3.5 h-3.5 text-slate-400" />
            <span>Quiet / Silent Uninstall (when supported)</span>
          </span>
          <input
            type="checkbox"
            checked={anySilentTarget ? silentMode : false}
            disabled={!anySilentTarget || isBusy}
            onChange={(e) => onToggleSilentMode(e.target.checked)}
            className="accent-[#38BDF8] w-4 h-4 cursor-pointer disabled:cursor-not-allowed"
          />
        </label>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onToggleQueue(app.id)}
            className={`h-9 px-3 rounded border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 shrink-0 ${
              isQueued
                ? 'border-[#38BDF8] bg-[#38BDF8]/15 text-[#38BDF8]'
                : 'border-sky-500/25 bg-[#070D14] text-slate-300 hover:border-[#38BDF8] hover:text-white'
            }`}
          >
            {isQueued ? <ListMinus className="w-3.5 h-3.5" /> : <ListPlus className="w-3.5 h-3.5" />}
            <span>{isQueued ? 'Remove from Queue' : 'Add to Queue'}</span>
          </button>

          {hasQueue ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={onRequestUninstallQueue}
              className="flex-1 h-9 px-3 rounded bg-rose-500 hover:bg-rose-400 disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer min-w-0"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                {queuedApps.length === 1
                  ? `Uninstall ${queuedApps[0].name}`
                  : `Uninstall Queue (${queuedApps.length})`}
              </span>
            </button>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onRequestUninstallSingle(app)}
              className="flex-1 h-9 px-3 rounded bg-rose-500 hover:bg-rose-400 disabled:bg-slate-800 disabled:text-slate-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer min-w-0"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Uninstall {app.name}</span>
            </button>
          )}
        </div>
      </div>
    </aside>
  );
};
