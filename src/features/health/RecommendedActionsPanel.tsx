/**
 * @fileoverview Actionable plain-English triage panel ("What To Do Next") for Section 02.
 *
 * Synthesizes active hardware errors, repeating Windows Event Log crash culprits,
 * and Blue Screen minidumps into prioritized cards with clear explanations,
 * step-by-step guidance, one-click actions, and reversible Ignore & Accept rules
 * for benign Windows drivers (such as `dam` and `WudfRd`).
 */

import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  ListChecks,
  RotateCcw,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import type {
  ActionPriority,
  HealthActionItem,
  IgnoredHealthRule,
  NewIgnoredHealthRule,
} from '../../services/driverHealthService';
import type { DriverCrashSource } from '../../types/health';

/** Props for {@link RecommendedActionsPanel}. */
interface RecommendedActionsPanelProps {
  actions: HealthActionItem[];
  totalCrashEvents: number;
  lookbackDays: number;
  isElectron: boolean;
  restartingDeviceId: string | null;
  ignoredRules: IgnoredHealthRule[];
  hiddenEventCount: number;
  hiddenFaultCount: number;
  onJumpToDriver: (driverId: string) => void;
  onJumpToUpdates: () => void;
  onRestartDevice: (deviceId: string) => void;
  onInspectEvents: (source: DriverCrashSource, query: string) => void;
  onIgnoreRule: (rule: NewIgnoredHealthRule) => void;
  onRestoreRule: (ruleId: string) => void;
  onClearIgnoredRules: () => void;
  onOpenDeviceManager: () => void;
  onOpenSystemProtection: () => void;
}

/** Visual badge and border classes for each triage priority tier (color-blind-safe). */
const PRIORITY_META: Record<
  ActionPriority,
  { label: string; badgeClass: string; borderClass: string }
> = {
  critical: {
    label: 'Fix First',
    badgeClass: 'pb-badge-critical',
    borderClass: 'border-red-500/35 border-l-4 border-l-red-500',
  },
  recommended: {
    label: 'Recommended',
    badgeClass: 'pb-badge-warning',
    borderClass: 'border-amber-400/35 border-l-4 border-l-amber-400',
  },
  monitor: {
    label: 'Low Impact · Monitor',
    badgeClass: 'pb-badge-neutral',
    borderClass: 'border-slate-700/80',
  },
};

/** Formats an ISO timestamp for action-card "Last seen" and ignored-rule captions. */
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

/**
 * Prioritized triage card list ("What To Do Next") that translates raw PnP
 * faults, grouped Event Log crashes, and minidumps into plain-English guidance
 * with direct fix buttons and a reversible Ignored Drivers drawer.
 */
export const RecommendedActionsPanel: React.FC<RecommendedActionsPanelProps> = ({
  actions,
  totalCrashEvents,
  lookbackDays,
  isElectron,
  restartingDeviceId,
  ignoredRules,
  hiddenEventCount,
  hiddenFaultCount,
  onJumpToDriver,
  onJumpToUpdates,
  onRestartDevice,
  onInspectEvents,
  onIgnoreRule,
  onRestoreRule,
  onClearIgnoredRules,
  onOpenDeviceManager,
  onOpenSystemProtection,
}) => {
  const [showIgnoredDrawer, setShowIgnoredDrawer] = useState(false);

  const totalHidden = hiddenEventCount + hiddenFaultCount;

  const ignoredTray =
    ignoredRules.length > 0 ? (
      <div className="rounded-lg border border-sky-500/20 bg-[#070D14]/80 overflow-hidden">
        <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <button
            type="button"
            onClick={() => setShowIgnoredDrawer((prev) => !prev)}
            aria-expanded={showIgnoredDrawer}
            className="inline-flex items-center gap-2 text-slate-300 hover:text-white cursor-pointer"
          >
            {showIgnoredDrawer ? (
              <ChevronDown className="w-3.5 h-3.5 text-[#38BDF8]" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            )}
            <EyeOff className="w-3.5 h-3.5 text-slate-400" />
            <span>
              <strong className="text-slate-100">{ignoredRules.length}</strong> accepted{' '}
              {ignoredRules.length === 1 ? 'driver' : 'drivers'} ignored
              {totalHidden > 0
                ? ` (${totalHidden} ${totalHidden === 1 ? 'entry' : 'entries'} excluded from score)`
                : ''}
            </span>
          </button>

          <button
            type="button"
            onClick={onClearIgnoredRules}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded pb-btn-secondary text-xs cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Restore All</span>
          </button>
        </div>

        {showIgnoredDrawer && (
          <div className="px-3.5 pb-3 pt-2 border-t border-slate-700/60 space-y-1.5">
            {ignoredRules.map((rule) => (
              <div
                key={rule.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-700/60 bg-[#0A131F] px-3 py-1.5 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-mono text-slate-200 truncate">{rule.label}</span>
                  <span className="text-[11px] text-slate-500">
                    accepted {formatShortDate(rule.ignoredAt)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onRestoreRule(rule.id)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded pb-btn-secondary text-[11px] cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Restore</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    ) : null;

  if (actions.length === 0) {
    return (
      <section aria-label="What to do next" className="space-y-3">
        <div className="rounded-lg pb-alert-ok px-5 py-4 flex items-center gap-3.5">
          <CheckCircle2 className="w-5 h-5 text-teal-300 shrink-0" />
          <div className="space-y-0.5">
            <h2 className="text-sm font-semibold text-teal-200">
              No Action Needed — Your PC Looks Stable
            </h2>
            <p className="text-xs text-slate-300">
              No active hardware errors, unaccepted driver crashes, or Blue Screen reports were
              found in the last {lookbackDays} days.
            </p>
          </div>
        </div>
        {ignoredTray}
      </section>
    );
  }

  return (
    <section
      aria-label="What to do next"
      className="rounded-lg border border-sky-500/25 bg-[#0A131F]/95 p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-700/60">
        <div className="flex items-center gap-2.5">
          <ListChecks className="w-4 h-4 text-slate-300 shrink-0" />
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
        <span className="font-mono text-[11px] pb-badge-neutral px-2.5 py-1 rounded tabular-nums">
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
                      className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded ${meta.badgeClass}`}
                    >
                      {item.priority === 'critical' ? (
                        <ShieldAlert className="w-3 h-3 shrink-0" />
                      ) : item.priority === 'recommended' ? (
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                      ) : (
                        <Eye className="w-3 h-3 shrink-0" />
                      )}
                      <span>{item.isKnownBenign ? 'Known Benign Windows Driver' : meta.label}</span>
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
              <ol className="space-y-1.5 rounded border border-slate-700/60 bg-[#070D14]/75 p-3 text-xs text-slate-200">
                {item.steps.map((step, idx) => (
                  <li key={step} className="flex items-start gap-2.5">
                    <span className="font-mono text-[11px] font-bold pb-badge-neutral rounded w-5 h-5 inline-flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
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
                    className={`h-8 px-3 inline-flex items-center gap-1.5 rounded text-xs cursor-pointer ${
                      item.hasAvailableUpdate ? 'pb-btn-positive' : 'pb-btn-action'
                    }`}
                  >
                    <span>
                      {item.hasAvailableUpdate
                        ? `Update ${item.matchedDriverName || 'Driver'}`
                        : `Open ${item.matchedDriverName || 'Driver'} in Drivers`}
                    </span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                ) : !item.isKnownBenign ? (
                  <button
                    type="button"
                    onClick={onJumpToUpdates}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded pb-btn-action text-xs cursor-pointer"
                  >
                    <span>Check Driver Updates</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                ) : null}

                {item.isKnownBenign && item.ignoreRule && (
                  <button
                    type="button"
                    onClick={() => onIgnoreRule(item.ignoreRule!)}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded pb-btn-secondary text-xs cursor-pointer"
                  >
                    <EyeOff className="w-3.5 h-3.5" />
                    <span>Ignore &amp; Accept</span>
                  </button>
                )}

                {item.faultingDeviceId && (
                  <button
                    type="button"
                    disabled={restartingDeviceId !== null}
                    onClick={() => onRestartDevice(item.faultingDeviceId!)}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded pb-btn-secondary text-xs cursor-pointer"
                  >
                    <RotateCw className={`w-3.5 h-3.5 ${isRestarting ? 'animate-spin' : ''}`} />
                    <span>{isRestarting ? 'Resetting...' : 'Reset Hardware'}</span>
                  </button>
                )}

                {item.filterSource && (
                  <button
                    type="button"
                    onClick={() => onInspectEvents(item.filterSource!, item.filterQuery || '')}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded pb-btn-secondary text-xs cursor-pointer"
                  >
                    <span>
                      See {item.occurrences} {item.occurrences === 1 ? 'Event' : 'Events'}
                    </span>
                  </button>
                )}

                {!item.isKnownBenign && item.ignoreRule && (
                  <button
                    type="button"
                    onClick={() => onIgnoreRule(item.ignoreRule!)}
                    title="Accept this issue and exclude it from your health score"
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded pb-btn-secondary text-xs cursor-pointer"
                  >
                    <EyeOff className="w-3.5 h-3.5" />
                    <span>Ignore &amp; Accept</span>
                  </button>
                )}

                {isElectron && item.showDeviceManager && (
                  <button
                    type="button"
                    onClick={onOpenDeviceManager}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded pb-btn-secondary text-xs cursor-pointer"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    <span>Device Manager</span>
                  </button>
                )}

                {isElectron && item.showSystemProtection && (
                  <button
                    type="button"
                    onClick={onOpenSystemProtection}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded pb-btn-secondary text-xs cursor-pointer"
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

      {ignoredTray}
    </section>
  );
};
