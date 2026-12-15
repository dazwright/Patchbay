/**
 * @fileoverview Filterable & groupable Windows Event Log crash & TDR reset timeline
 * for Section 02 (Driver Health & Stability).
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  EyeOff,
  Info,
  Layers,
  List,
  Search,
  ShieldAlert,
} from 'lucide-react';
import type { DriverCrashEvent, DriverCrashSource } from '../../types/health';
import {
  groupCrashEvents,
  type NewIgnoredHealthRule,
} from '../../services/driverHealthService';

/** Deep-link filter payload passed when jumping from a "What To Do Next" action card. */
export interface ExternalCrashFilter {
  source: 'all' | DriverCrashSource;
  query: string;
  /** Monotonic timestamp token so re-clicking the same action card still re-triggers filtering. */
  token: number;
}

/** Props for {@link CrashEventsPanel}. */
interface CrashEventsPanelProps {
  events: DriverCrashEvent[];
  lookbackDays: number;
  externalFilter?: ExternalCrashFilter | null;
  onJumpToDriver: (driverId: string) => void;
  onIgnoreRule?: (rule: NewIgnoredHealthRule) => void;
}

/** Plain-English display labels for each monitored Windows Event Log crash source. */
const SOURCE_LABELS: Record<DriverCrashSource, string> = {
  display_tdr: 'Graphics Freeze',
  kernel_pnp: 'Driver Load Error',
  umdf_crash: 'Driver Crash',
  bugcheck: 'Blue Screen',
  kernel_power: 'Unexpected Restart',
  whea: 'Hardware Error',
  service_control_manager: 'Service Error',
  reliability: 'Stability Alert',
};

const LEVEL_BADGE_CLASSES: Record<DriverCrashEvent['level'], string> = {
  critical: 'pb-badge-critical',
  error: 'pb-badge-critical',
  warning: 'pb-badge-warning',
  info: 'pb-badge-neutral',
};

function renderLevelIcon(level: DriverCrashEvent['level']) {
  if (level === 'critical' || level === 'error') {
    return <ShieldAlert className="w-3 h-3 shrink-0" />;
  }
  if (level === 'warning') {
    return <AlertTriangle className="w-3 h-3 shrink-0" />;
  }
  return <Info className="w-3 h-3 shrink-0" />;
}

/** Formats an ISO-8601 Event Log timestamp into a compact local date/time label. */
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

/**
 * Interactive crash log explorer supporting source pill filtering, full-text
 * search, automatic grouping of repeated culprit events vs. chronological
 * timeline view, raw Windows Event Log message expansion, and Ignore rules.
 */
export const CrashEventsPanel: React.FC<CrashEventsPanelProps> = ({
  events,
  lookbackDays,
  externalFilter,
  onJumpToDriver,
  onIgnoreRule,
}) => {
  const [selectedSource, setSelectedSource] = useState<'all' | DriverCrashSource>('all');
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expandedGroupKey, setExpandedGroupKey] = useState<string | null>(null);
  const [showAllInGroup, setShowAllInGroup] = useState<Record<string, boolean>>({});
  const [viewModeOverride, setViewModeOverride] = useState<'grouped' | 'timeline' | null>(null);

  // Apply deep-link filter requests from RecommendedActionsPanel and switch to
  // Timeline mode so every matching occurrence is immediately visible.
  useEffect(() => {
    if (!externalFilter) return;
    setSelectedSource(externalFilter.source);
    setQuery(externalFilter.query);
    setViewModeOverride('timeline');
  }, [externalFilter]);

  const sourceCounts = useMemo(() => {
    const counts = new Map<DriverCrashSource, number>();
    for (const ev of events) {
      counts.set(ev.source, (counts.get(ev.source) ?? 0) + 1);
    }
    return counts;
  }, [events]);

  const availableSources = useMemo(() => Array.from(sourceCounts.keys()), [sourceCounts]);

  const filteredEvents = useMemo(() => {
    const q = query.trim().toLowerCase();
    return events.filter((ev) => {
      if (selectedSource !== 'all' && ev.source !== selectedSource) return false;
      if (!q) return true;
      const haystack =
        `${ev.provider} ${ev.eventId} ${ev.driverHint ?? ''} ${ev.deviceId ?? ''} ${ev.summary} ${ev.rawMessage}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [events, selectedSource, query]);

  const groupedEvents = useMemo(() => groupCrashEvents(filteredEvents), [filteredEvents]);

  // Default to Grouped mode whenever repeating events collapse into fewer groups;
  // stay in Timeline mode when every event is already unique.
  const hasDuplicates = groupedEvents.length < filteredEvents.length;
  const viewMode = viewModeOverride ?? (hasDuplicates ? 'grouped' : 'timeline');

  if (events.length === 0) {
    return (
      <div className="rounded-lg pb-alert-ok px-6 py-10 text-center space-y-2">
        <CheckCircle2 className="w-7 h-7 text-teal-300 mx-auto" />
        <div className="text-sm font-semibold text-teal-200">
          No Crashes Found in the Last {lookbackDays} Days
        </div>
        <p className="text-xs text-slate-300 max-w-md mx-auto">
          Windows hasn&apos;t recorded any driver crashes, graphics freezes, or Blue Screen errors
          during this period.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Filter, View Mode & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setSelectedSource('all')}
            className={`px-2.5 py-1 rounded border transition-colors cursor-pointer ${
              selectedSource === 'all'
                ? 'border-[#38BDF8] bg-[#38BDF8]/15 text-[#38BDF8] font-semibold'
                : 'border-sky-500/20 bg-[#070D14] text-slate-400 hover:text-slate-200'
            }`}
          >
            All ({events.length})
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

        <div className="flex flex-wrap items-center gap-2 flex-1 sm:flex-none justify-end">
          {/* Grouped vs All Events Toggle */}
          <div
            role="group"
            aria-label="Crash list view mode"
            className="h-8 p-0.5 inline-flex items-center rounded border border-sky-500/20 bg-[#070D14] text-xs shrink-0"
          >
            <button
              type="button"
              aria-pressed={viewMode === 'grouped'}
              onClick={() => setViewModeOverride('grouped')}
              className={`h-full px-2.5 inline-flex items-center gap-1.5 rounded transition-colors cursor-pointer ${
                viewMode === 'grouped'
                  ? 'bg-[#38BDF8]/20 text-[#38BDF8] font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Grouped ({groupedEvents.length})</span>
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'timeline'}
              onClick={() => setViewModeOverride('timeline')}
              className={`h-full px-2.5 inline-flex items-center gap-1.5 rounded transition-colors cursor-pointer ${
                viewMode === 'timeline'
                  ? 'bg-[#38BDF8]/20 text-[#38BDF8] font-semibold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <List className="w-3.5 h-3.5" />
              <span>Timeline ({filteredEvents.length})</span>
            </button>
          </div>

          <label className="relative flex items-center min-w-[180px] flex-1 sm:flex-none sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search crashes or driver names..."
              aria-label="Filter crash events"
              className="w-full h-8 pl-8 pr-3 rounded border border-sky-500/20 bg-[#070D14] text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#38BDF8]"
            />
          </label>
        </div>
      </div>

      {/* Event Stream */}
      {filteredEvents.length === 0 ? (
        <div className="rounded-lg border border-sky-500/15 bg-[#070D14]/70 px-4 py-8 text-center text-xs text-slate-400">
          No crash events match your current filter or search.
        </div>
      ) : viewMode === 'grouped' ? (
        <div className="space-y-2.5">
          {groupedEvents.map((grp) => {
            const isGroupExpanded = expandedGroupKey === grp.key;
            const visibleList = showAllInGroup[grp.key] ? grp.events : grp.events.slice(0, 10);

            return (
              <div
                key={grp.key}
                className="rounded-lg border border-sky-500/20 bg-[#0B1624]/90 overflow-hidden"
              >
                <div className="p-3.5 flex flex-wrap items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setExpandedGroupKey(isGroupExpanded ? null : grp.key)}
                    aria-expanded={isGroupExpanded}
                    className="flex-1 min-w-0 flex items-start gap-2.5 text-left cursor-pointer"
                  >
                    {isGroupExpanded ? (
                      <ChevronDown className="w-4 h-4 text-[#38BDF8] mt-0.5 shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                    )}
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded ${LEVEL_BADGE_CLASSES[grp.level]}`}
                        >
                          {renderLevelIcon(grp.level)}
                          <span>{SOURCE_LABELS[grp.source]}</span>
                        </span>
                        <span className="font-mono text-[11px] font-bold pb-badge-neutral px-2 py-0.5 rounded tabular-nums">
                          {`${grp.count}×`}
                        </span>
                        <span className="font-mono text-[11px] pb-badge-neutral px-2 py-0.5 rounded">
                          {grp.culpritLabel}
                        </span>
                      </div>
                      <p className="text-xs text-slate-200 leading-relaxed">{grp.sampleSummary}</p>
                    </div>
                  </button>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {grp.matchedDriverId && (
                      <button
                        type="button"
                        onClick={() => onJumpToDriver(grp.matchedDriverId!)}
                        className="h-7 px-2.5 inline-flex items-center gap-1 rounded pb-btn-action text-xs cursor-pointer"
                      >
                        <span>View Driver</span>
                        <ArrowUpRight className="w-3 h-3" />
                      </button>
                    )}
                    {onIgnoreRule && (
                      <button
                        type="button"
                        onClick={() => onIgnoreRule(grp.ignoreRule)}
                        title="Ignore and accept this driver warning"
                        className="h-7 px-2.5 inline-flex items-center gap-1 rounded pb-btn-secondary text-xs cursor-pointer"
                      >
                        <EyeOff className="w-3 h-3" />
                        <span>Ignore</span>
                      </button>
                    )}
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                      Latest: {formatEventTime(grp.latestTimestamp)}
                    </span>
                  </div>
                </div>

                {isGroupExpanded && (
                  <div className="px-4 pb-3.5 pt-2.5 border-t border-sky-500/15 bg-[#070D14]/75 space-y-2">
                    <div className="text-[11px] text-slate-400">
                      Showing {visibleList.length} of {grp.events.length} recorded occurrences:
                    </div>
                    {visibleList.map((ev) => {
                      const isRowExpanded = expandedId === ev.id;
                      return (
                        <div
                          key={ev.id}
                          className="rounded border border-sky-500/15 bg-[#050A10]/80 overflow-hidden"
                        >
                          <button
                            type="button"
                            onClick={() => setExpandedId(isRowExpanded ? null : ev.id)}
                            aria-expanded={isRowExpanded}
                            className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-xs hover:bg-sky-500/5 cursor-pointer"
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              {isRowExpanded ? (
                                <ChevronDown className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                              )}
                              <span className="font-mono text-[11px] text-slate-400 shrink-0">
                                Event {ev.eventId}
                              </span>
                              <span className="text-slate-200 truncate">{ev.summary}</span>
                            </span>
                            <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                              {formatEventTime(ev.timestamp)}
                            </span>
                          </button>
                          {isRowExpanded && (
                            <div className="px-3 pb-3 pt-1.5 border-t border-sky-500/10 space-y-1.5">
                              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-400">
                                <span>
                                  Source:{' '}
                                  <strong className="font-mono text-slate-200">{ev.provider}</strong>
                                </span>
                                {ev.deviceId && (
                                  <span className="break-all">
                                    Device ID:{' '}
                                    <strong className="font-mono text-slate-200">{ev.deviceId}</strong>
                                  </span>
                                )}
                              </div>
                              <pre className="font-mono text-[11px] text-slate-300 bg-[#070D14] border border-sky-500/15 rounded p-2.5 whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
                                {ev.rawMessage || 'No additional details recorded by Windows.'}
                              </pre>
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {grp.events.length > 10 && !showAllInGroup[grp.key] && (
                      <button
                        type="button"
                        onClick={() =>
                          setShowAllInGroup((prev) => ({ ...prev, [grp.key]: true }))
                        }
                        className="text-xs font-semibold text-[#38BDF8] hover:underline cursor-pointer"
                      >
                        Show all {grp.events.length} occurrences
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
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
                          className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded ${LEVEL_BADGE_CLASSES[ev.level]}`}
                        >
                          {renderLevelIcon(ev.level)}
                          <span>
                            {SOURCE_LABELS[ev.source]} · Event {ev.eventId}
                          </span>
                        </span>
                        {ev.driverHint && (
                          <span className="font-mono text-[11px] pb-badge-neutral px-2 py-0.5 rounded">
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
                        className="h-7 px-2.5 inline-flex items-center gap-1 rounded pb-btn-action text-xs cursor-pointer"
                      >
                        <span>View Driver</span>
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
                    <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-400">
                      <span>
                        Source:{' '}
                        <strong className="font-mono text-[11px] text-slate-200">
                          {ev.provider}
                        </strong>
                      </span>
                      <span>
                        Severity: <strong className="text-slate-200 capitalize">{ev.level}</strong>
                      </span>
                      {ev.deviceId && (
                        <span className="break-all">
                          Device ID:{' '}
                          <strong className="font-mono text-[11px] text-slate-200">
                            {ev.deviceId}
                          </strong>
                        </span>
                      )}
                    </div>
                    <pre className="font-mono text-[11px] text-slate-300 bg-[#050A10] border border-sky-500/15 rounded p-3 whitespace-pre-wrap break-words max-h-60 overflow-y-auto">
                      {ev.rawMessage || 'No additional details recorded by Windows.'}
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
