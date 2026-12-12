/**
 * @fileoverview Stability Score gauge, KPI counters, and transparent deduction audit
 * for Section 02 (Driver Health & Stability Diagnostics).
 */

import React from 'react';
import { Activity, AlertTriangle, FileWarning, HardDrive, ShieldCheck } from 'lucide-react';
import type { DriverHealthScanPayload, HealthSeverity } from '../../types/health';

/** Props for {@link StabilityScoreCard}. */
interface StabilityScoreCardProps {
  payload: DriverHealthScanPayload | null;
  isScanning: boolean;
}

/** CAD Blueprint palette tokens mapped to each host health severity tier. */
const SEVERITY_STYLES: Record<
  HealthSeverity,
  { stroke: string; badge: string; label: string; text: string }
> = {
  healthy: {
    stroke: '#34D399',
    badge: 'border-[#34D399]/40 bg-[#34D399]/10 text-[#34D399]',
    label: 'Healthy',
    text: 'text-[#34D399]',
  },
  degraded: {
    stroke: '#FBBF24',
    badge: 'border-[#FBBF24]/40 bg-[#FBBF24]/10 text-[#FBBF24]',
    label: 'Needs Attention',
    text: 'text-[#FBBF24]',
  },
  critical: {
    stroke: '#FB7185',
    badge: 'border-rose-500/40 bg-rose-500/15 text-rose-400',
    label: 'Critical',
    text: 'text-rose-400',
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
        badge: 'border-[#FBBF24]/40 bg-[#FBBF24]/10 text-[#FBBF24]',
        label: 'Scan Unavailable',
        text: 'text-slate-300',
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
              className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-0.5 rounded border ${style.badge}`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              {style.label}
            </span>
          </div>
          <div className="text-xs text-slate-400 space-y-0.5">
            <div className="text-[#38BDF8] font-medium">
              {payload ? SCAN_STATUS_LABELS[payload.status] : 'Scanning...'}
            </div>
            <div className="font-mono text-[11px] tabular-nums">
              Last {payload?.lookbackDays ?? 30} days · {formatScanTime(payload?.scannedAt)}
            </div>
          </div>
        </div>
      </div>

      {/* Center: 4 Summary Counters */}
      <div className="lg:col-span-4 rounded-lg border border-sky-500/20 bg-[#0A131F]/95 p-4 grid grid-cols-2 gap-3">
        <div className="rounded border border-sky-500/15 bg-[#070D14]/80 p-3 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Hardware Errors</span>
            <AlertTriangle
              className={`w-3.5 h-3.5 ${
                (summary?.faultingDeviceCount ?? 0) > 0 ? 'text-rose-400' : 'text-slate-500'
              }`}
            />
          </div>
          <div
            className={`font-mono text-2xl font-bold tabular-nums mt-1 ${
              (summary?.faultingDeviceCount ?? 0) > 0 ? 'text-rose-400' : 'text-slate-100'
            }`}
          >
            {summary?.faultingDeviceCount ?? 0}
          </div>
        </div>

        <div className="rounded border border-sky-500/15 bg-[#070D14]/80 p-3 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Driver Crashes</span>
            <FileWarning
              className={`w-3.5 h-3.5 ${
                (summary?.crashEventCount ?? 0) > 0 ? 'text-[#FBBF24]' : 'text-slate-500'
              }`}
            />
          </div>
          <div
            className={`font-mono text-2xl font-bold tabular-nums mt-1 ${
              (summary?.crashEventCount ?? 0) > 0 ? 'text-[#FBBF24]' : 'text-slate-100'
            }`}
          >
            {summary?.crashEventCount ?? 0}
          </div>
        </div>

        <div className="rounded border border-sky-500/15 bg-[#070D14]/80 p-3 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Graphics Freezes</span>
            <Activity
              className={`w-3.5 h-3.5 ${
                (summary?.tdrResetCount ?? 0) > 0 ? 'text-[#38BDF8]' : 'text-slate-500'
              }`}
            />
          </div>
          <div
            className={`font-mono text-2xl font-bold tabular-nums mt-1 ${
              (summary?.tdrResetCount ?? 0) > 0 ? 'text-[#38BDF8]' : 'text-slate-100'
            }`}
          >
            {summary?.tdrResetCount ?? 0}
          </div>
        </div>

        <div className="rounded border border-sky-500/15 bg-[#070D14]/80 p-3 flex flex-col justify-between">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Blue Screens</span>
            <HardDrive
              className={`w-3.5 h-3.5 ${
                (summary?.minidumpCount ?? 0) > 0 ? 'text-rose-400' : 'text-slate-500'
              }`}
            />
          </div>
          <div
            className={`font-mono text-2xl font-bold tabular-nums mt-1 ${
              (summary?.minidumpCount ?? 0) > 0 ? 'text-rose-400' : 'text-slate-100'
            }`}
          >
            {summary?.minidumpCount ?? 0}
          </div>
        </div>
      </div>

      {/* Right: Score Breakdown */}
      <div className="lg:col-span-4 rounded-lg border border-sky-500/20 bg-[#0A131F]/95 p-4 flex flex-col">
        <div className="flex items-center justify-between pb-2 mb-2.5 border-b border-sky-500/15">
          <span className="text-xs font-semibold text-slate-400">
            What Affected Your Score
          </span>
          <span className="font-mono text-[11px] text-slate-500 tabular-nums">Out of 100</span>
        </div>

        {isUnavailable ? (
          <div className="flex-1 flex items-center gap-2.5 rounded border border-[#FBBF24]/30 bg-[#FBBF24]/8 px-3 py-3 text-xs text-amber-100">
            <AlertTriangle className="w-4 h-4 text-[#FBBF24] shrink-0" />
            <span>
              Health checks couldn&apos;t run because Windows blocked access to system logs.
            </span>
          </div>
        ) : !summary || summary.scoreDeductions.length === 0 ? (
          <div className="flex-1 flex items-center gap-2.5 rounded border border-[#34D399]/25 bg-[#34D399]/5 px-3 py-3 text-xs text-[#34D399]">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>
              No crashes or hardware problems found in the last {payload?.lookbackDays ?? 30} days.
            </span>
          </div>
        ) : (
          <ul className="space-y-1.5 text-xs flex-1">
            {summary.scoreDeductions.map((item) => (
              <li
                key={item.reason}
                className="flex items-start justify-between gap-2.5 rounded bg-[#070D14]/80 border border-sky-500/10 px-2.5 py-1.5"
              >
                <span className="text-slate-300 leading-snug" title={item.reason}>
                  {item.reason}
                </span>
                <span className="font-mono text-rose-400 font-bold shrink-0 tabular-nums">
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
