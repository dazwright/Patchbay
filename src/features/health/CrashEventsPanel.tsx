/**
 * @fileoverview Filterable Windows Event Log crash & TDR reset timeline for Section 02.
 */

import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Search,
} from 'lucide-react';
import type { DriverCrashEvent, DriverCrashSource } from '../../types/health';

interface CrashEventsPanelProps {
  events: DriverCrashEvent[];
  lookbackDays: number;
  onJumpToDriver: (driverId: string) => void;
}

const SOURCE_LABELS: Record<DriverCrashSource, string> = {
  display_tdr: 'DISPLAY TDR',
  kernel_pnp: 'KERNEL-PNP',
  umdf_crash: 'UMDF CRASH',
  bugcheck: 'BUGCHECK',
  kernel_power: 'KERNEL-POWER',
  whea: 'WHEA HW',
  service_control_manager: 'SCM DRIVER',
  reliability: 'RELIABILITY',
};

const LEVEL_BADGE_CLASSES: Record<DriverCrashEvent['level'], string> = {
  critical: 'border-rose-500/40 bg-rose-500/15 text-rose-400',
  error: 'border-rose-500/35 bg-rose-500/10 text-rose-300',
  warning: 'border-[#FBBF24]/40 bg-[#FBBF24]/10 text-[#FBBF24]',
  info: 'border-sky-500/30 bg-sky-500/10 text-[#38BDF8]',
};

function formatEventTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const CrashEventsPanel: React.FC<CrashEventsPanelProps> = ({
  events,
  lookbackDays,
  onJumpToDriver,
}) => {
  const [selectedSource, setSelectedSource] = useState<'all' | DriverCrashSource>('all');
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const sourceCounts = useMemo(() => {
    const counts = new Map<DriverCrashSource, number>();
    for (const ev of events) {
      counts.set(ev.source, (counts.get(ev.source) ?? 0) + 1);
    }
    return counts;
  }, [events]);

  const availableSources = useMemo(
    () => Array.from(sourceCounts.keys()),
    [sourceCounts]
  );

  const filteredEvents = useMemo(() => {
    const q = query.trim().toLowerCase();
    return events.filter((ev) => {
      if (selectedSource !== 'all' && ev.source !== selectedSource) return false;
      if (!q) return true;
      const haystack = `${ev.provider} ${ev.eventId} ${ev.driverHint ?? ''} ${ev.deviceId ?? ''} ${ev.summary} ${ev.rawMessage}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [events, selectedSource, query]);

  if (events.length === 0) {
    return (
      <div className="rounded-lg border border-[#34D399]/25 bg-[#070D14]/70 px-6 py-10 text-center space-y-2">
        <CheckCircle2 className="w-7 h-7 text-[#34D399] mx-auto" />
        <div className="font-mono text-sm font-semibold text-[#34D399]">
          NO DRIVER CRASH EVENTS IN LAST {lookbackDays} DAYS
        </div>
        <p className="text-xs text-slate-400 max-w-md mx-auto">
          No Display TDR resets, Kernel-PnP load failures, UMDF crashes, WHEA hardware faults, or
          BugCheck records matched the selected lookback window.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
          <button
            type="button"
            onClick={() => setSelectedSource('all')}
            className={`px-2.5 py-1 rounded border transition-colors cursor-pointer ${
              selectedSource === 'all'
                ? 'border-[#38BDF8] bg-[#38BDF8]/15 text-[#38BDF8] font-semibold'
                : 'border-sky-500/20 bg-[#070D14] text-slate-400 hover:text-slate-200'
            }`}
          >
            ALL ({events.length})
          </button>
          {availableSources.map((src) => (
            <button
              key={src}
              type="button"
              onClick={() => setSelectedSource(src)}
              className={`px-2.5 py-1 rounded border transition-colors cursor-pointer ${
                selectedSource === src
                  ? 'border-[#38BDF8] bg-[#38BDF8]/15 text-[#38BDF8] font-semibold'
                  : 'border-sky-500/20 bg-[#070D14] text-slate-400 hover:text-slate-200'
              }`}
            >
              {SOURCE_LABELS[src]} ({sourceCounts.get(src) ?? 0})
            </button>
          ))}
        </div>

        <label className="relative flex items-center min-w-[200px] flex-1 sm:flex-none sm:w-72">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter .sys, ID, message..."
            aria-label="Filter crash events"
            className="w-full h-8 pl-8 pr-3 rounded border border-sky-500/20 bg-[#070D14] text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#38BDF8]"
          />
        </label>
      </div>

      {/* Event Stream */}
      {filteredEvents.length === 0 ? (
        <div className="rounded-lg border border-sky-500/15 bg-[#070D14]/70 px-4 py-8 text-center font-mono text-xs text-slate-400">
          No events matched the active source filter or search query.
        </div>
      ) : (
        <div className="space-y-2">
          {filteredEvents.map((ev) => {
            const isExpanded = expandedId === ev.id;
            return (
              <div
                key={ev.id}
                className="rounded-lg border border-sky-500/20 bg-[#0B1624]/90 overflow-hidden"
              >
                <div className="p-3.5 flex flex-wrap items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setExpandedId(isExpanded ? null : ev.id)}
                    aria-expanded={isExpanded}
                    className="flex-1 min-w-0 flex items-start gap-2.5 text-left cursor-pointer"
                  >
                    {isExpanded ? (
                      <ChevronDown className="w-4 h-4 text-[#38BDF8] mt-0.5 shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                    )}
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`font-mono text-[10px] font-bold px-2 py-0.5 rounded border tabular-nums ${LEVEL_BADGE_CLASSES[ev.level]}`}
                        >
                          {SOURCE_LABELS[ev.source]} · ID {ev.eventId}
                        </span>
                        {ev.driverHint && (
                          <span className="font-mono text-[11px] text-sky-300 bg-[#070D14] border border-sky-500/25 px-2 py-0.5 rounded">
                            {ev.driverHint}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-200 leading-relaxed">{ev.summary}</p>
                    </div>
                  </button>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {ev.matchedDriverId && (
                      <button
                        type="button"
                        onClick={() => onJumpToDriver(ev.matchedDriverId!)}
                        className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-[#38BDF8]/35 bg-[#38BDF8]/10 hover:bg-[#38BDF8]/20 text-[#38BDF8] font-mono text-[11px] font-semibold transition-colors cursor-pointer"
                      >
                        <span>INSPECT DRIVER</span>
                        <ArrowUpRight className="w-3 h-3" />
                      </button>
                    )}
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      {formatEventTime(ev.timestamp)}
                    </span>
                  </div>
                </div>

                {isExpanded && (
                  <div className="px-4 pb-3.5 pt-2.5 border-t border-sky-500/15 bg-[#070D14]/75 space-y-2">
                    <div className="flex flex-wrap gap-x-5 gap-y-1 font-mono text-[11px] text-slate-400">
                      <span>
                        PROVIDER: <strong className="text-slate-200">{ev.provider}</strong>
                      </span>
                      <span>
                        LEVEL: <strong className="text-slate-200 uppercase">{ev.level}</strong>
                      </span>
                      {ev.deviceId && (
                        <span className="break-all">
                          DEVICE: <strong className="text-sky-300">{ev.deviceId}</strong>
                        </span>
                      )}
                    </div>
                    <pre className="font-mono text-[11px] text-slate-300 bg-[#050A10] border border-sky-500/15 rounded p-3 whitespace-pre-wrap break-words max-h-60 overflow-y-auto">
                      {ev.rawMessage || 'No raw event log message payload provided.'}
                    </pre>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
