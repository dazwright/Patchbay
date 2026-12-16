/**
 * @fileoverview Stability Score gauge, KPI counters, and transparent deduction audit
 * for Section 02 (Driver Health & Stability Diagnostics).
 */

import React from 'react';
import { Activity, AlertTriangle, FileWarning, HardDrive, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { DriverHealthScanPayload, HealthSeverity } from '../../types/health';

/** Props for {@link StabilityScoreCard}. */
interface StabilityScoreCardProps {
  payload: DriverHealthScanPayload | null;
  isScanning: boolean;
}

/** Color-blind-safe semantic status tokens paired with distinct severity icons. */
const SEVERITY_STYLES: Record<
  HealthSeverity,
  { stroke: string; badge: string; label: string; text: string; iconKind: 'ok' | 'warning' | 'critical' }
> = {
  healthy: {
    stroke: '#2DD4BF',
    badge: 'pb-badge-ok',
    label: 'Healthy',
    text: 'text-teal-300',
    iconKind: 'ok',
  },
  degraded: {
    stroke: '#FBBF24',
    badge: 'pb-badge-warning',
    label: 'Needs Attention',
    text: 'text-amber-300',
    iconKind: 'warning',
  },
  critical: {
    stroke: '#EF4444',
    badge: 'pb-badge-critical',
    label: 'Critical',
    text: 'text-red-400',
    iconKind: 'critical',
  },
};

const SCAN_STATUS_LABELS: Record<DriverHealthScanPayload['status'], string> = {
  ok: 'Live Windows Scan',
  partial: 'Partial Scan',
  preview: 'Web Preview',
  unavailable: 'Unavailable',
  not_implemented: 'Coming Soon',
};

/** Formats the last health scan timestamp into a compact local `HH:MM:SS` readout. */
function formatScanTime(iso?: string): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

/**
 * Renders the 3-column PC Health hero strip:
 *   1. Circular SVG 0–100 stability score gauge
 *   2. Four KPI counters (Hardware Errors, Driver Crashes, Graphics Freezes, Blue Screens)
 *   3. Auditable point-deduction breakdown explaining why points were subtracted
 */
export const StabilityScoreCard: React.FC<StabilityScoreCardProps> = ({ payload, isScanning }) => {
  const summary = payload?.summary;
  const isUnavailable = payload?.status === 'unavailable';
  const severity: HealthSeverity = summary?.status ?? 'healthy';
  const score = summary?.stabilityScore ?? 100;
  const style = isUnavailable
    ? {
        stroke: '#64748B',
        badge: 'pb-badge-warning',
        label: 'Scan Unavailable',
        text: 'text-slate-300',
        iconKind: 'warning' as const,
      }
    : SEVERITY_STYLES[severity];

  // SVG ring geometry: strokeDashoffset sweeps clockwise from 100% (0 offset) down to 0%.
  const radius = 40;
  const circumference = 2 * Math.PI * radius;
  const strokeOffset = isUnavailable
    ? circumference
    : circumference * (1 - Math.max(0, Math.min(100, score)) / 100);

  return (
    <section
      aria-label="PC health overview"
      className="grid grid-cols-1 lg:grid-cols-12 gap-4"
    >
      {/* Left: Circular PC Health Score Gauge */}
      <div className="lg:col-span-4 rounded-lg border border-sky-500/25 bg-[#0A131F]/95 p-5 flex items-center gap-5">
        <div className="relative w-24 h-24 shrink-0">
          <svg
            viewBox="0 0 100 100"
            className="w-full h-full -rotate-90"
            role="img"
            aria-label={isUnavailable ? 'PC health score unavailable' : `PC health score ${score} out of 100`}
          >
            <circle
              cx="50"
              cy="50"
              r={radius}
              fill="none"
              stroke="rgba(56, 189, 248, 0.14)"
              strokeWidth="9"
            />
            <circle
              cx="50"
              cy="50"
              r={radius}
              fill="none"
              stroke={style.stroke}
              strokeWidth="9"
              strokeLinecap="round"
              strokeDasharray={circumference.toFixed(2)}
              strokeDashoffset={strokeOffset.toFixed(2)}
              className="transition-all duration-500"
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center font-mono">
            <span className={`text-2xl font-bold tabular-nums leading-none ${style.text}`}>
              {(isScanning && !payload) || isUnavailable ? '—' : score}
            </span>
            <span className="text-[10px] text-slate-400 mt-0.5">/100</span>
          </div>
        </div>

        <div className="min-w-0 space-y-2">
          <div className="text-xs font-semibold text-slate-400">
            PC Health Score
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-0.5 rounded ${style.badge}`}
            >
              {style.iconKind === 'ok' ? (
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              ) : style.iconKind === 'warning' ? (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{style.label}</span>
            </span>
          </div>
          <div className="text-xs text-slate-400 space-y-0.5">
            <div className="text-slate-300 font-medium">
              {payload ? SCAN_STATUS_LABELS[payload.status] : 'Scanning...'}
            </div>
            <div className="font-mono text-[11px] tabular-nums">
              Last {payload?.lookbackDays ?? 30} days · {formatScanTime(payload?.scannedAt)}
            </div>
          </div>
        </div>
      </div>

      {/* Center: 4 Summary Counters (non-button readouts) */}
      <div className="lg:col-span-4 rounded-lg border border-sky-500/20 bg-[#0A131F]/95 p-4 grid grid-cols-2 gap-3">
        <div className="rounded border border-slate-700/70 bg-[#070D14]/80 p-3 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Hardware Errors</span>
            <ShieldAlert
              className={`w-3.5 h-3.5 ${
                (summary?.faultingDeviceCount ?? 0) > 0 ? 'text-red-400' : 'text-slate-500'
              }`}
            />
          </div>
          <div
            className={`font-mono text-2xl font-bold tabular-nums mt-1 ${
              (summary?.faultingDeviceCount ?? 0) > 0 ? 'text-red-400' : 'text-slate-100'
            }`}
          >
            {summary?.faultingDeviceCount ?? 0}
          </div>
        </div>

        <div className="rounded border border-slate-700/70 bg-[#070D14]/80 p-3 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Driver Crashes</span>
            <FileWarning
              className={`w-3.5 h-3.5 ${
                (summary?.crashEventCount ?? 0) > 0 ? 'text-amber-300' : 'text-slate-500'
              }`}
            />
          </div>
          <div
            className={`font-mono text-2xl font-bold tabular-nums mt-1 ${
              (summary?.crashEventCount ?? 0) > 0 ? 'text-amber-300' : 'text-slate-100'
            }`}
          >
            {summary?.crashEventCount ?? 0}
          </div>
        </div>

        <div className="rounded border border-slate-700/70 bg-[#070D14]/80 p-3 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Graphics Freezes</span>
            <Activity
              className={`w-3.5 h-3.5 ${
                (summary?.tdrResetCount ?? 0) > 0 ? 'text-amber-300' : 'text-slate-500'
              }`}
            />
          </div>
          <div
            className={`font-mono text-2xl font-bold tabular-nums mt-1 ${
              (summary?.tdrResetCount ?? 0) > 0 ? 'text-amber-300' : 'text-slate-100'
            }`}
          >
            {summary?.tdrResetCount ?? 0}
          </div>
        </div>

        <div className="rounded border border-slate-700/70 bg-[#070D14]/80 p-3 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Blue Screens</span>
            <HardDrive
              className={`w-3.5 h-3.5 ${
                (summary?.minidumpCount ?? 0) > 0 ? 'text-red-400' : 'text-slate-500'
              }`}
            />
          </div>
          <div
            className={`font-mono text-2xl font-bold tabular-nums mt-1 ${
              (summary?.minidumpCount ?? 0) > 0 ? 'text-red-400' : 'text-slate-100'
            }`}
          >
            {summary?.minidumpCount ?? 0}
          </div>
        </div>
      </div>

      {/* Right: Score Breakdown */}
      <div className="lg:col-span-4 rounded-lg border border-sky-500/20 bg-[#0A131F]/95 p-4 flex flex-col">
        <div className="flex items-center justify-between pb-2 mb-2.5 border-b border-slate-700/60">
          <span className="text-xs font-semibold text-slate-400">
            What Affected Your Score
          </span>
          <span className="font-mono text-[11px] text-slate-500 tabular-nums">Out of 100</span>
        </div>

        {isUnavailable ? (
          <div className="flex-1 flex items-center gap-2.5 rounded pb-alert-warning px-3 py-3 text-xs">
            <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
            <span>
              Health checks couldn&apos;t run because Windows blocked access to system logs.
            </span>
          </div>
        ) : !summary || summary.scoreDeductions.length === 0 ? (
          <div className="flex-1 flex items-center gap-2.5 rounded pb-alert-ok px-3 py-3 text-xs">
            <ShieldCheck className="w-4 h-4 text-teal-300 shrink-0" />
            <span>
              No crashes or hardware problems found in the last {payload?.lookbackDays ?? 30} days.
            </span>
          </div>
        ) : (
          <ul className="space-y-1.5 text-xs flex-1">
            {summary.scoreDeductions.map((item) => (
              <li
                key={item.reason}
                className="flex items-start justify-between gap-2.5 rounded bg-[#070D14]/80 border border-slate-700/60 px-2.5 py-1.5"
              >
                <span className="text-slate-300 leading-snug" title={item.reason}>
                  {item.reason}
                </span>
                <span className="font-mono text-red-400 font-bold shrink-0 tabular-nums">
                  -{item.points} pts
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
};
