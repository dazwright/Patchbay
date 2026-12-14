/**
 * @fileoverview Persistent Uninstall History panel for Section 04.
 *
 * Displays a chronological audit log of every application uninstalled through
 * PatchBay, including publisher, version, uninstall method, leftover files
 * removed, and reclaimed disk space.
 */

import React from 'react';
import { CheckCircle2, Clock, History, Trash2 } from 'lucide-react';
import type { UninstalledAppRecord } from '../../types/apps';
import { formatBytes } from '../../services/diskCleanerService';
import { getSourceBadgeMeta } from '../../services/appManagerService';

interface UninstallHistoryPanelProps {
  records: UninstalledAppRecord[];
  onClearHistory: () => void;
}

function formatMethodLabel(method?: UninstalledAppRecord['method']): string {
  switch (method) {
    case 'winget':
      return 'Winget';
    case 'msiexec':
      return 'Windows Installer (MSI)';
    case 'appx':
      return 'Microsoft Store';
    case 'uninstaller':
      return 'Official Uninstaller';
    default:
      return 'Uninstalled';
  }
}

function formatTimestamp(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const UninstallHistoryPanel: React.FC<UninstallHistoryPanelProps> = ({
  records,
  onClearHistory,
}) => {
  if (records.length === 0) {
    return (
      <div className="rounded-lg border border-sky-500/20 bg-[#0A131F]/95 p-10 text-center space-y-2.5">
        <History className="w-7 h-7 text-sky-400/50 mx-auto" />
        <p className="text-sm font-semibold text-slate-200">No uninstalled apps recorded yet</p>
        <p className="text-xs text-slate-400 max-w-md mx-auto">
          Whenever you uninstall an app through PatchBay, a permanent record of the app, date,
          method, and leftover files cleaned will appear here.
        </p>
      </div>
    );
  }

  return (
    <section
      aria-label="Uninstall history"
      className="rounded-lg border border-sky-500/25 bg-[#0A131F]/95 overflow-hidden"
    >
      <div className="px-4 py-3 border-b border-sky-500/20 bg-[#070D14]/90 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
          <History className="w-4 h-4 text-[#38BDF8]" />
          <span>Uninstall History ({records.length})</span>
        </div>
        <button
          type="button"
          onClick={onClearHistory}
          className="h-7 px-2.5 rounded border border-sky-500/25 bg-[#0B1624] hover:border-rose-400/50 hover:text-rose-300 text-slate-400 text-[11px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <Trash2 className="w-3 h-3" />
          <span>Clear History</span>
        </button>
      </div>

      <div className="divide-y divide-sky-500/10">
        {records.map((rec) => {
          const sourceMeta = getSourceBadgeMeta(rec.source);
          return (
            <div
              key={rec.id}
              className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-sky-500/5"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#34D399] shrink-0" />
                  <span className="text-xs font-semibold text-white">{rec.name}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded border font-mono text-[10px] font-semibold ${sourceMeta.className}`}
                  >
                    {sourceMeta.label}
                  </span>
                  {rec.rebootRequired && (
                    <span className="px-1.5 py-0.5 rounded border border-[#FBBF24]/40 bg-[#FBBF24]/15 text-[#FBBF24] text-[10px] font-medium">
                      Restart Recommended
                    </span>
                  )}
                </div>

                <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>{rec.publisher}</span>
                  {rec.version && rec.version !== 'Unknown' && (
                    <span className="font-mono text-slate-500">v{rec.version}</span>
                  )}
                  <span className="text-slate-500">• {formatMethodLabel(rec.method)}</span>
                  {rec.leftoversRemovedCount > 0 ? (
                    <span className="text-[#34D399]">
                      • {rec.leftoversRemovedCount} leftover file(s) cleaned (
                      {formatBytes(rec.leftoverBytesFreed)})
                    </span>
                  ) : rec.leftoversSkippedLocked > 0 ? (
                    <span className="text-[#FBBF24]">
                      • {rec.leftoversSkippedLocked} locked leftover file(s) skipped
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0 text-right">
                {typeof rec.estimatedSizeBytes === 'number' && rec.estimatedSizeBytes > 0 && (
                  <span className="font-mono text-xs tabular-nums text-slate-300">
                    {formatBytes(rec.estimatedSizeBytes)}
                  </span>
                )}
                <span className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-400">
                  <Clock className="w-3 h-3" />
                  <span>{formatTimestamp(rec.uninstalledAt)}</span>
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
