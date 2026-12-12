/**
 * @fileoverview Actionable plain-English triage panel ("What To Do Next") for Section 02.
 *
 * Synthesizes active hardware errors, repeating Windows Event Log crash culprits,
 * and Blue Screen minidumps into prioritized cards with clear explanations,
 * step-by-step guidance, and one-click actions.
 */

import React from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Eye,
  ListChecks,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import type { ActionPriority, HealthActionItem } from '../../services/driverHealthService';
import type { DriverCrashSource } from '../../types/health';

interface RecommendedActionsPanelProps {
  actions: HealthActionItem[];
  totalCrashEvents: number;
  lookbackDays: number;
  isElectron: boolean;
  restartingDeviceId: string | null;
  onJumpToDriver: (driverId: string) => void;
  onJumpToUpdates: () => void;
  onRestartDevice: (deviceId: string) => void;
  onInspectEvents: (source: DriverCrashSource, query: string) => void;
  onOpenDeviceManager: () => void;
  onOpenSystemProtection: () => void;
}

const PRIORITY_META: Record<
  ActionPriority,
  { label: string; badgeClass: string; borderClass: string }
> = {
  critical: {
    label: 'Fix First',
    badgeClass: 'border-rose-500/40 bg-rose-500/15 text-rose-400',
    borderClass: 'border-rose-500/30',
  },
  recommended: {
    label: 'Recommended',
    badgeClass: 'border-[#FBBF24]/40 bg-[#FBBF24]/15 text-[#FBBF24]',
    borderClass: 'border-[#FBBF24]/25',
  },
  monitor: {
    label: 'Low Impact · Monitor',
    badgeClass: 'border-sky-500/35 bg-sky-500/10 text-[#38BDF8]',
    borderClass: 'border-sky-500/20',
  },
};

function formatShortDate(iso?: string): string {
  if (!iso) return '';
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

export const RecommendedActionsPanel: React.FC<RecommendedActionsPanelProps> = ({
  actions,
  totalCrashEvents,
  lookbackDays,
  isElectron,
  restartingDeviceId,
  onJumpToDriver,
  onJumpToUpdates,
  onRestartDevice,
  onInspectEvents,
  onOpenDeviceManager,
  onOpenSystemProtection,
}) => {
  if (actions.length === 0) {
    return (
      <section
        aria-label="What to do next"
        className="rounded-lg border border-[#34D399]/30 bg-[#0A131F]/95 px-5 py-4 flex items-center gap-3.5"
      >
        <CheckCircle2 className="w-5 h-5 text-[#34D399] shrink-0" />
        <div className="space-y-0.5">
          <h2 className="text-sm font-semibold text-[#34D399]">
            No Action Needed — Your PC Looks Stable
          </h2>
          <p className="text-xs text-slate-300">
            No broken hardware, recurring driver crashes, or Blue Screen reports were found in the
            last {lookbackDays} days.
          </p>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="What to do next"
      className="rounded-lg border border-sky-500/25 bg-[#0A131F]/95 p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-sky-500/15">
        <div className="flex items-center gap-2.5">
          <ListChecks className="w-4 h-4 text-[#38BDF8] shrink-0" />
          <div>
            <h2 className="text-sm font-bold text-white">What To Do Next</h2>
            <p className="text-xs text-slate-400">
              {totalCrashEvents > actions.length
                ? `Grouped ${totalCrashEvents} log entries into ${actions.length} distinct ${
                    actions.length === 1 ? 'issue' : 'issues'
                  }, ordered by priority.`
                : `${actions.length} ${
                    actions.length === 1 ? 'item' : 'items'
                  } prioritized with plain-English next steps.`}
            </p>
          </div>
        </div>
        <span className="font-mono text-[11px] text-slate-400 bg-[#070D14] border border-sky-500/20 px-2.5 py-1 rounded tabular-nums">
          {actions.length} {actions.length === 1 ? 'ACTION' : 'ACTIONS'}
        </span>
      </div>

      <div className="space-y-3">
        {actions.map((item) => {
          const meta = PRIORITY_META[item.priority];
          const isRestarting =
            !!item.faultingDeviceId && restartingDeviceId === item.faultingDeviceId;

          return (
            <article
              key={item.id}
              className={`rounded-lg border ${meta.borderClass} bg-[#0B1624]/90 p-4 space-y-3`}
            >
              {/* Title & Priority Row */}
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded border ${meta.badgeClass}`}
                    >
                      {item.priority === 'critical' ? (
                        <ShieldAlert className="w-3 h-3" />
                      ) : item.priority === 'recommended' ? (
                        <AlertTriangle className="w-3 h-3" />
                      ) : (
                        <Eye className="w-3 h-3" />
                      )}
                      {meta.label}
                    </span>
                    <h3 className="text-sm font-semibold text-white">{item.title}</h3>
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">{item.whatItMeans}</p>
                </div>

                {item.latestTimestamp && (
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                    Last seen {formatShortDate(item.latestTimestamp)}
                  </span>
                )}
              </div>

              {/* Numbered Next Steps */}
              <ol className="space-y-1.5 rounded border border-sky-500/15 bg-[#070D14]/75 p-3 text-xs text-slate-200">
                {item.steps.map((step, idx) => (
                  <li key={step} className="flex items-start gap-2.5">
                    <span className="font-mono text-[11px] font-bold text-[#38BDF8] bg-[#38BDF8]/10 border border-[#38BDF8]/30 rounded w-5 h-5 inline-flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
                      {idx + 1}
                    </span>
                    <span className="leading-relaxed">{step}</span>
                  </li>
                ))}
              </ol>

              {/* Direct Action Buttons */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {item.matchedDriverId ? (
                  <button
                    type="button"
                    onClick={() => onJumpToDriver(item.matchedDriverId!)}
                    className={`h-8 px-3 inline-flex items-center gap-1.5 rounded border text-xs font-semibold transition-colors cursor-pointer ${
                      item.hasAvailableUpdate
                        ? 'border-[#34D399]/50 bg-[#34D399]/15 hover:bg-[#34D399]/25 text-[#34D399]'
                        : 'border-[#38BDF8]/40 bg-[#38BDF8]/10 hover:bg-[#38BDF8]/20 text-[#38BDF8]'
                    }`}
                  >
                    <span>
                      {item.hasAvailableUpdate
                        ? `Update ${item.matchedDriverName || 'Driver'}`
                        : `Open ${item.matchedDriverName || 'Driver'} in Drivers`}
                    </span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onJumpToUpdates}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded border border-[#38BDF8]/40 bg-[#38BDF8]/10 hover:bg-[#38BDF8]/20 text-[#38BDF8] text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <span>Check Driver Updates</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                )}

                {item.faultingDeviceId && (
                  <button
                    type="button"
                    disabled={restartingDeviceId !== null}
                    onClick={() => onRestartDevice(item.faultingDeviceId!)}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded border border-sky-500/30 bg-[#070D14] hover:border-[#38BDF8] disabled:opacity-50 text-slate-200 hover:text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <RotateCw className={`w-3.5 h-3.5 ${isRestarting ? 'animate-spin' : ''}`} />
                    <span>{isRestarting ? 'Resetting...' : 'Reset Hardware'}</span>
                  </button>
                )}

                {item.filterSource && (
                  <button
                    type="button"
                    onClick={() => onInspectEvents(item.filterSource!, item.filterQuery || '')}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded border border-sky-500/25 bg-[#070D14] hover:border-[#38BDF8] text-slate-300 hover:text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <span>
                      See {item.occurrences} {item.occurrences === 1 ? 'Event' : 'Events'}
                    </span>
                  </button>
                )}

                {isElectron && item.showDeviceManager && (
                  <button
                    type="button"
                    onClick={onOpenDeviceManager}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded border border-sky-500/20 bg-[#070D14] hover:border-[#34D399]/60 text-slate-300 hover:text-[#34D399] text-xs font-medium transition-colors cursor-pointer"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    <span>Device Manager</span>
                  </button>
                )}

                {isElectron && item.showSystemProtection && (
                  <button
                    type="button"
                    onClick={onOpenSystemProtection}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded border border-sky-500/20 bg-[#070D14] hover:border-[#34D399]/60 text-slate-300 hover:text-[#34D399] text-xs font-medium transition-colors cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>System Restore</span>
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
};
