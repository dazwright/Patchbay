/**
 * @fileoverview Read-only `C:\Windows\Minidump` inventory table for Section 02.
 */

import React from 'react';
import { CheckCircle2, FileWarning } from 'lucide-react';
import type { MinidumpEntry } from '../../types/health';

/** Props for {@link MinidumpsPanel}. */
interface MinidumpsPanelProps {
  minidumps: MinidumpEntry[];
  lookbackDays: number;
}

/** Formats a minidump file size in bytes into B / KB / MB for table display. */
function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

/** Formats a minidump last-modified ISO timestamp into a readable local date/time string. */
function formatDumpTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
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

/** Displays a read-only table of `.dmp` files discovered in `C:\Windows\Minidump`. */
export const MinidumpsPanel: React.FC<MinidumpsPanelProps> = ({ minidumps, lookbackDays }) => {
  if (minidumps.length === 0) {
    return (
      <div className="rounded-lg border border-[#34D399]/25 bg-[#070D14]/70 px-6 py-10 text-center space-y-2">
        <CheckCircle2 className="w-7 h-7 text-[#34D399] mx-auto" />
        <div className="text-sm font-semibold text-[#34D399]">
          No Blue Screen Crash Reports in the Last {lookbackDays} Days
        </div>
        <p className="text-xs text-slate-400 max-w-md mx-auto">
          Windows hasn&apos;t saved any Blue Screen crash files during this period.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-sky-500/20 bg-[#0B1624]/90 overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-sky-500/20 bg-[#070D14]/80 text-xs text-slate-400">
              <th className="py-2.5 px-4 font-semibold">Crash File</th>
              <th className="py-2.5 px-4 font-semibold">Folder Location</th>
              <th className="py-2.5 px-4 font-semibold">Date &amp; Time</th>
              <th className="py-2.5 px-4 font-semibold text-right">File Size</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-sky-500/10 font-mono">
            {minidumps.map((dump) => (
              <tr key={dump.fullPath} className="hover:bg-sky-500/5 transition-colors">
                <td className="py-2.5 px-4 font-semibold text-rose-400 whitespace-nowrap">
                  <span className="inline-flex items-center gap-1.5">
                    <FileWarning className="w-3.5 h-3.5 shrink-0" />
                    {dump.fileName}
                  </span>
                </td>
                <td className="py-2.5 px-4 text-slate-400 break-all">{dump.fullPath}</td>
                <td className="py-2.5 px-4 text-slate-200 whitespace-nowrap tabular-nums">
                  {formatDumpTime(dump.timestamp)}
                </td>
                <td className="py-2.5 px-4 text-slate-200 text-right whitespace-nowrap tabular-nums">
                  {formatBytes(dump.sizeBytes)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
