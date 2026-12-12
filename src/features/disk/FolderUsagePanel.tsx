/**
 * @fileoverview Read-only Folder Breakdown panel powered by `analyze-folder-usage`.
 *
 * Lets users inspect which folders take up the most space on any drive or local
 * path without modifying any files.
 */

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderSearch,
  HardDrive,
  RotateCw,
  ShieldCheck,
} from 'lucide-react';
import type { DriveVolume, FolderUsageNode } from '../../types/disk';
import { formatBytes } from '../../services/diskCleanerService';

/** Props for {@link FolderUsagePanel}. */
interface FolderUsagePanelProps {
  volumes: DriveVolume[];
  folderUsage: FolderUsageNode | null;
  analyzingFolderPath: string | null;
  isAnalyzingFolder: boolean;
  folderProgressMessage?: string | null;
  folderError: string | null;
  onAnalyzeFolder: (rootPath: string, maxDepth?: number) => void;
}

/** Allowed directory recursion depths exposed in the UI (bounded by main-process caps). */
const DEPTH_OPTIONS = [1, 2, 3] as const;

/**
 * Interactive read-only folder size explorer with drive shortcuts, depth
 * selector, live async progress streaming, and subfolder drill-down.
 */
export const FolderUsagePanel: React.FC<FolderUsagePanelProps> = ({
  volumes,
  folderUsage,
  analyzingFolderPath,
  isAnalyzingFolder,
  folderProgressMessage,
  folderError,
  onAnalyzeFolder,
}) => {
  const defaultPath = volumes[0] ? `${volumes[0].driveLetter}\\` : 'C:\\';
  const [pathInput, setPathInput] = useState<string>(analyzingFolderPath || defaultPath);
  const [depth, setDepth] = useState<number>(2);

  // Keep the path input synced when the user clicks "Inspect Folders" on a drive card.
  useEffect(() => {
    if (analyzingFolderPath) {
      setPathInput(analyzingFolderPath);
    }
  }, [analyzingFolderPath]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = pathInput.trim();
    if (!trimmed) return;
    onAnalyzeFolder(trimmed, depth);
  };

  const handleQuickAnalyze = (targetPath: string) => {
    setPathInput(targetPath);
    onAnalyzeFolder(targetPath, depth);
  };

  const children = folderUsage?.children ?? [];
  const parentSize = folderUsage?.sizeBytes ?? 0;

  return (
    <div className="space-y-4">
      {/* Search / Path Form */}
      <form
        onSubmit={handleSubmit}
        className="rounded-lg border border-sky-500/20 bg-[#070D14]/80 p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <FolderSearch className="w-4 h-4 text-[#38BDF8]" />
            <span>Check Folder Sizes</span>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] text-[#34D399]">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Never deletes or changes files</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            placeholder="e.g. C:\ or C:\Users"
            aria-label="Folder path to inspect"
            className="flex-1 min-w-[220px] h-9 px-3 rounded border border-sky-500/25 bg-[#0A131F] focus:border-[#38BDF8] focus:outline-none text-xs font-mono text-slate-100 placeholder:text-slate-500"
          />

          <div
            role="group"
            aria-label="Folder scan depth"
            className="h-9 p-0.5 inline-flex items-center rounded border border-sky-500/25 bg-[#0A131F] text-xs"
          >
            {DEPTH_OPTIONS.map((d) => {
              const active = depth === d;
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDepth(d)}
                  aria-pressed={active}
                  className={`h-full px-2.5 rounded transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#38BDF8]/20 text-[#38BDF8] font-semibold border border-[#38BDF8]/40'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {d} {d === 1 ? 'level' : 'levels'}
                </button>
              );
            })}
          </div>

          <button
            type="submit"
            disabled={isAnalyzingFolder || !pathInput.trim()}
            className="h-9 px-4 inline-flex items-center gap-1.5 rounded bg-[#38BDF8] hover:bg-sky-300 disabled:bg-slate-800 disabled:text-slate-500 text-[#070D14] text-xs font-semibold transition-colors cursor-pointer"
          >
            {isAnalyzingFolder ? (
              <RotateCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FolderSearch className="w-3.5 h-3.5" />
            )}
            <span>{isAnalyzingFolder ? 'Analyzing...' : 'Analyze Folder'}</span>
          </button>
        </div>

        {/* Quick Drive Shortcuts */}
        {volumes.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-[11px] text-slate-400">Quick inspect:</span>
            {volumes.map((vol) => {
              const root = `${vol.driveLetter}\\`;
              return (
                <button
                  key={vol.driveLetter}
                  type="button"
                  disabled={isAnalyzingFolder}
                  onClick={() => handleQuickAnalyze(root)}
                  className="h-7 px-2.5 inline-flex items-center gap-1.5 rounded border border-sky-500/20 bg-[#0B1624] hover:border-[#38BDF8] text-[11px] font-mono text-slate-300 hover:text-[#38BDF8] transition-colors cursor-pointer disabled:opacity-50"
                >
                  <HardDrive className="w-3 h-3 text-[#38BDF8]" />
                  <span>
                    {root} ({vol.label})
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </form>

      {/* Live Async Scan Progress */}
      {isAnalyzingFolder && (
        <div
          role="status"
          className="rounded-lg border border-[#38BDF8]/40 bg-[#38BDF8]/10 px-4 py-3 flex items-center gap-2.5 text-xs text-sky-100"
        >
          <RotateCw className="w-4 h-4 text-[#38BDF8] animate-spin shrink-0" />
          <span className="font-mono text-[11px] truncate">
            {folderProgressMessage || `Scanning ${analyzingFolderPath || 'folder'}...`}
          </span>
        </div>
      )}

      {/* Error State */}
      {folderError && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 flex items-center gap-2.5 text-xs text-rose-200"
        >
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{folderError}</span>
        </div>
      )}

      {/* Results Tree */}
      {folderUsage ? (
        <div className="rounded-lg border border-sky-500/20 bg-[#0B1624]/85 overflow-hidden">
          <div className="px-4 py-3 border-b border-sky-500/15 bg-[#070D14]/70 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <FolderOpen className="w-4 h-4 text-[#38BDF8] shrink-0" />
              <span className="font-mono text-xs font-semibold text-white truncate">
                {folderUsage.path}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
              <span className="text-[#38BDF8] font-bold">{formatBytes(folderUsage.sizeBytes)}</span>
              <span className="text-slate-400">
                {folderUsage.fileCount.toLocaleString()} files
              </span>
              {typeof folderUsage.durationMs === 'number' && (
                <span className="text-slate-400">
                  {(folderUsage.durationMs / 1000).toFixed(1)}s
                </span>
              )}
              {folderUsage.skippedCount > 0 && (
                <span className="text-[#FBBF24]">
                  {folderUsage.skippedCount.toLocaleString()} protected or shortcut folders skipped
                </span>
              )}
            </div>
          </div>

          {/* Partial Scan / Cap Reached Warning */}
          {folderUsage.truncated && (
            <div
              role="status"
              className="px-4 py-2.5 border-b border-[#FBBF24]/30 bg-[#FBBF24]/10 flex items-start gap-2.5 text-xs text-amber-100"
            >
              <AlertTriangle className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" />
              <span>
                <strong>Partial scan:</strong>{' '}
                {folderUsage.truncatedReason === 'time_limit'
                  ? 'Stopped after reaching the 45-second safety time limit so the app stays responsive.'
                  : 'Stopped after reaching the 1.5 million file safety limit.'}{' '}
                Folder totals below may be incomplete — click <strong>Open</strong> on a specific
                subfolder (like <span className="font-mono">Users</span> or{' '}
                <span className="font-mono">Program Files</span>) for an exact count.
              </span>
            </div>
          )}

          {children.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              No subfolders were found inside <span className="font-mono">{folderUsage.path}</span>.
            </div>
          ) : (
            <div className="divide-y divide-sky-500/10">
              {children.map((child) => {
                const sharePct =
                  parentSize > 0
                    ? Math.max(1, Math.min(100, Math.round((child.sizeBytes / parentSize) * 100)))
                    : 0;
                const nestedChildren = child.children ?? [];

                return (
                  <div key={child.path} className="px-4 py-3 space-y-2 hover:bg-sky-500/5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <Folder className="w-4 h-4 text-[#FBBF24] shrink-0" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-100 truncate">
                            {child.name}
                          </div>
                          <div className="text-[11px] font-mono text-slate-400 truncate">
                            {child.path}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right font-mono tabular-nums">
                          <div className="text-xs font-bold text-white">
                            {formatBytes(child.sizeBytes)}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {child.fileCount.toLocaleString()} files · {sharePct}%
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={isAnalyzingFolder}
                          onClick={() => handleQuickAnalyze(child.path)}
                          aria-label={`Drill into ${child.name}`}
                          className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-sky-500/25 bg-[#070D14] hover:border-[#38BDF8] text-[11px] font-semibold text-slate-300 hover:text-[#38BDF8] transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <span>Open</span>
                          <ChevronRight className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    {/* Proportional usage bar */}
                    <div className="h-1.5 w-full rounded-full bg-[#070D14] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#38BDF8]/80"
                        style={{ width: `${sharePct}%` }}
                      />
                    </div>

                    {/* Top nested subfolders preview if depth >= 2 */}
                    {nestedChildren.length > 0 && (
                      <div className="pl-6 pt-1 flex flex-wrap gap-1.5">
                        {nestedChildren.slice(0, 5).map((sub) => (
                          <button
                            key={sub.path}
                            type="button"
                            onClick={() => handleQuickAnalyze(sub.path)}
                            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded border border-sky-500/15 bg-[#070D14] hover:border-[#38BDF8]/50 text-[11px] font-mono text-slate-300 hover:text-[#38BDF8] transition-colors cursor-pointer"
                          >
                            <span className="truncate max-w-[160px]">{sub.name}</span>
                            <span className="text-slate-400 tabular-nums">
                              {formatBytes(sub.sizeBytes)}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-lg border border-sky-500/20 bg-[#0B1624]/60 px-5 py-8 text-center space-y-2">
          <FolderSearch className="w-7 h-7 text-[#38BDF8]/70 mx-auto" />
          <p className="text-xs font-semibold text-slate-200">
            Choose a drive or folder above to see what&apos;s taking up the most room
          </p>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Folder Breakdown is completely read-only. Protected system folders and shortcut folders
            are safely skipped automatically.
          </p>
        </div>
      )}
    </div>
  );
};
