/**
 * @fileoverview Post-uninstall Leftover Review Modal for Section 04.
 *
 * Displays allowlisted leftover folders and dead Start Menu shortcuts
 * discovered after uninstalling one or more apps, showing exact byte sizes,
 * file counts, per-folder cleanup outcomes, UAC elevation notices, and
 * selective checkboxes so the user stays in full control before anything is removed.
 */

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FolderX,
  RotateCw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { AppLeftoverCleanupResult, LeftoverCandidate } from '../../types/apps';
import { formatBytes } from '../../services/diskCleanerService';
import { getLeftoverKindLabel } from '../../services/appManagerService';

interface LeftoverReviewModalProps {
  leftovers: LeftoverCandidate[];
  isCleaning: boolean;
  lastResult: AppLeftoverCleanupResult | null;
  onCleanSelected: (leftoverIds: string[]) => Promise<void>;
  onClose: () => void;
}

export const LeftoverReviewModal: React.FC<LeftoverReviewModalProps> = ({
  leftovers,
  isCleaning,
  lastResult,
  onCleanSelected,
  onClose,
}) => {
  const [selectedIds, setSelectedIds] = useState<string[]>(() => leftovers.map((l) => l.id));

  // Keep selectedIds strictly aligned when cleaned leftovers are removed from the list.
  useEffect(() => {
    const valid = new Set(leftovers.map((l) => l.id));
    setSelectedIds((prev) => prev.filter((id) => valid.has(id)));
  }, [leftovers]);

  const toggleId = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const selectedBytes = leftovers
    .filter((l) => selectedIds.includes(l.id))
    .reduce((sum, l) => sum + l.sizeBytes, 0);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="leftover-modal-title"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-2xl rounded-lg border border-sky-500/30 bg-[#0A131F] shadow-2xl flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-sky-500/20 bg-[#0B1624] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <FolderX className="w-5 h-5 text-[#38BDF8] shrink-0" />
            <div>
              <h2 id="leftover-modal-title" className="text-base font-bold text-white">
                Review Leftover Files ({leftovers.length})
              </h2>
              <p className="text-xs text-slate-400">
                These app-specific folders or shortcuts remained after uninstalling. Protected
                folders in Program Files or ProgramData will ask for Windows administrator
                permission once to remove cleanly.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isCleaning}
            onClick={onClose}
            aria-label="Close leftover review"
            className="p-1.5 rounded text-slate-400 hover:text-white hover:bg-sky-500/10 cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          <div className="rounded border border-[#34D399]/30 bg-[#34D399]/10 p-3 text-xs text-emerald-100 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-[#34D399] shrink-0 mt-0.5" />
            <span>
              PatchBay never wipes shared Windows registry keys or shared vendor directories. Uncheck
              any folder you want to keep (for example, saved app settings).
            </span>
          </div>

          {leftovers.length > 0 && (
            <div className="rounded-lg border border-sky-500/20 bg-[#070D14] divide-y divide-sky-500/10">
              {leftovers.map((item) => {
                const checked = selectedIds.includes(item.id);
                return (
                  <label
                    key={item.id}
                    className="flex items-start gap-3 p-3 hover:bg-sky-500/5 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={isCleaning}
                      onChange={() => toggleId(item.id)}
                      className="accent-[#38BDF8] w-4 h-4 mt-0.5 shrink-0"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-100">
                          {item.appName} — {getLeftoverKindLabel(item.kind)}
                        </span>
                        <span className="font-mono text-xs tabular-nums text-[#38BDF8] shrink-0">
                          {formatBytes(item.sizeBytes)}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-400 break-all mt-0.5">
                        {item.displayPath}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {item.fileCount} {item.fileCount === 1 ? 'file' : 'files'}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          )}

          {lastResult && (
            <div className="rounded-lg border border-sky-500/25 bg-[#0B1624] p-3.5 text-xs space-y-2">
              {lastResult.canceledByUser ? (
                <div className="font-semibold text-[#FBBF24] flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>
                    Windows administrator permission was canceled, so protected leftover folders
                    were not removed.
                  </span>
                </div>
              ) : (
                <div className="font-semibold text-[#34D399] flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>
                    Freed {formatBytes(lastResult.totalBytesFreed)} ({lastResult.totalItemsRemoved}{' '}
                    files removed)
                  </span>
                </div>
              )}

              {lastResult.totalSkippedLocked > 0 && (
                <p className="text-[#FBBF24]">
                  {lastResult.totalSkippedLocked} file(s) were in use by another program and safely
                  skipped. Restarting your PC will release any remaining file locks.
                </p>
              )}

              {lastResult.outcomes.length > 0 && (
                <div className="pt-2 border-t border-sky-500/15 space-y-1 font-mono text-[11px] text-slate-300">
                  {lastResult.outcomes.map((o) => (
                    <div key={o.leftoverId} className="leading-relaxed break-all">
                      <span
                        className={
                          o.status === 'done'
                            ? 'text-[#34D399]'
                            : o.status === 'partial'
                            ? 'text-[#FBBF24]'
                            : 'text-rose-300'
                        }
                      >
                        [{o.status.toUpperCase()}]
                      </span>{' '}
                      <span>{o.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-sky-500/20 bg-[#0B1624] flex items-center justify-between gap-3">
          <div className="text-xs text-slate-400">
            Selected:{' '}
            <span className="font-mono font-semibold text-white tabular-nums">
              {selectedIds.length} ({formatBytes(selectedBytes)})
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isCleaning}
              onClick={onClose}
              className="h-9 px-4 rounded border border-sky-500/25 bg-[#070D14] hover:border-sky-400 text-slate-300 hover:text-white text-xs font-semibold cursor-pointer disabled:opacity-40"
            >
              {leftovers.length === 0 ? 'Done' : 'Keep Files & Close'}
            </button>

            {leftovers.length > 0 && (
              <button
                type="button"
                disabled={selectedIds.length === 0 || isCleaning}
                onClick={() => void onCleanSelected(selectedIds)}
                className="h-9 px-4 rounded bg-[#38BDF8] hover:bg-sky-300 disabled:bg-slate-800 disabled:text-slate-500 text-[#070D14] text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
              >
                {isCleaning ? (
                  <>
                    <RotateCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Removing...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Remove Selected Leftovers</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
