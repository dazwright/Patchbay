/**
 * @fileoverview Section 2 view: Driver Health & Stability Diagnostics.
 *
 * Displays live Windows Plug-and-Play device faults, Event Log driver crashes &
 * TDR resets, read-only BSOD minidump inventory, and a deterministic 0–100
 * stability index powered by `useDriverHealth` (`electron/driverHealth.cjs`).
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  FileWarning,
  HardDrive,
  RotateCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { DriverItem, SystemSpecs } from '../../types/driver';
import type { DriverCrashSource } from '../../types/health';
import type { DriverHealthController } from '../../hooks/useDriverHealth';
import {
  buildHealthActionPlan,
  HEALTH_LOOKBACK_OPTIONS,
} from '../../services/driverHealthService';
import { StabilityScoreCard } from './StabilityScoreCard';
import { RecommendedActionsPanel } from './RecommendedActionsPanel';
import { FaultingDevicesPanel } from './FaultingDevicesPanel';
import { CrashEventsPanel, type ExternalCrashFilter } from './CrashEventsPanel';
import { MinidumpsPanel } from './MinidumpsPanel';

type HealthSubTab = 'faults' | 'events' | 'dumps';

/** Props for {@link DriverHealthView}, wired to `useDriverHealth` in `App.tsx`. */
interface DriverHealthViewProps {
  controller: DriverHealthController;
  specs: SystemSpecs;
  driverCount: number;
  drivers?: DriverItem[];
  /** Navigates back to Section 01 (Driver Updates). */
  onJumpToUpdates: () => void;
  /** Jumps directly to Section 01 and selects the matching driver node. */
  onJumpToDriver: (driverId: string) => void;
}

/**
 * Top-level Section 02 workspace displaying the 0–100 stability score gauge,
 * plain-English prioritized action plan, and tabbed PnP faults, Event Log
 * crashes, and Blue Screen minidump diagnostics.
 */
export const DriverHealthView: React.FC<DriverHealthViewProps> = ({
  controller,
  specs,
  driverCount,
  drivers = [],
  onJumpToUpdates,
  onJumpToDriver,
}) => {
  const {
    isElectron,
    lookbackDays,
    payload,
    ignoredRules,
    hiddenEventCount,
    hiddenFaultCount,
    isScanning,
    scanError,
    restartingDeviceId,
    lastRestartResult,
    runHealthScan,
    changeLookbackDays,
    restartDevice,
    clearRestartResult,
    ignoreHealthRule,
    restoreHealthRule,
    clearIgnoredRules,
  } = controller;

  const [activeTab, setActiveTab] = useState<HealthSubTab>('faults');
  const [userPickedTab, setUserPickedTab] = useState(false);
  const [externalCrashFilter, setExternalCrashFilter] = useState<ExternalCrashFilter | null>(null);
  const detailsSectionRef = useRef<HTMLElement | null>(null);

  const faultingDevices = payload?.faultingDevices ?? [];
  const crashEvents = payload?.crashEvents ?? [];
  const minidumps = payload?.minidumps ?? [];
  const warnings = payload?.warnings ?? [];

  const actionPlan = useMemo(
    () => buildHealthActionPlan(payload, drivers),
    [payload, drivers]
  );

  // If there are no active hardware faults but crash events exist, show Recent Crashes
  // automatically so the user doesn't land on an empty Hardware Errors tab.
  useEffect(() => {
    if (userPickedTab || !payload) return;
    if (payload.faultingDevices.length === 0 && payload.crashEvents.length > 0) {
      setActiveTab('events');
    } else if (
      payload.faultingDevices.length === 0 &&
      payload.crashEvents.length === 0 &&
      payload.minidumps.length > 0
    ) {
      setActiveTab('dumps');
    }
  }, [payload, userPickedTab]);

  const handleSelectTab = (tab: HealthSubTab) => {
    setUserPickedTab(true);
    setActiveTab(tab);
  };

  /** Switches to Recent Crashes, applies a deep-link filter, and scrolls into view. */
  const handleInspectEvents = (source: DriverCrashSource, query: string) => {
    setUserPickedTab(true);
    setActiveTab('events');
    // Unique `token` guarantees re-applying the filter even if source/query repeat.
    setExternalCrashFilter({ source, query, token: Date.now() });
    detailsSectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  const handleOpenDeviceManager = () => {
    if (isElectron && window.electronAPI?.openDeviceManager) {
      window.electronAPI.openDeviceManager();
    }
  };

  const handleOpenSystemProtection = () => {
    if (isElectron && window.electronAPI?.openSystemProtection) {
      window.electronAPI.openSystemProtection();
    }
  };

  return (
    <main className="flex-1 min-h-0 overflow-y-auto cad-grid-bg p-5 lg:p-7">
      <div className="max-w-6xl mx-auto space-y-5">
        {/* Section Header */}
        <section className="rounded-lg border border-sky-500/25 bg-[#0A131F]/95 p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#38BDF8] bg-[#070D14] border border-sky-500/30 px-2.5 py-1 rounded">
                <Activity className="w-3.5 h-3.5" />
                <span>PC Health</span>
              </div>
              <h1 className="text-xl font-bold tracking-tight text-white">
                PC Stability &amp; Hardware Health
              </h1>
              <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
                Checks your PC for hardware errors, driver crashes, graphics freezes, and Blue
                Screen crashes—and links directly to the driver you need to update or restore.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Lookback Window Selector */}
              <div
                role="group"
                aria-label="Time range"
                className="h-9 p-0.5 inline-flex items-center rounded border border-sky-500/25 bg-[#070D14] text-xs"
              >
                {HEALTH_LOOKBACK_OPTIONS.map((days) => {
                  const active = lookbackDays === days;
                  return (
                    <button
                      key={days}
                      type="button"
                      disabled={isScanning}
                      onClick={() => changeLookbackDays(days)}
                      aria-pressed={active}
                      className={`h-full px-2.5 rounded transition-colors cursor-pointer disabled:opacity-50 ${
                        active
                          ? 'bg-[#38BDF8]/20 text-[#38BDF8] font-semibold border border-[#38BDF8]/40'
                          : 'text-slate-400 hover:text-slate-200 border border-transparent'
                      }`}
                    >
                      {days} days
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={isScanning}
                onClick={() => void runHealthScan()}
                className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded border border-[#38BDF8]/40 bg-[#38BDF8]/10 hover:bg-[#38BDF8]/20 disabled:opacity-50 text-[#38BDF8] text-xs font-semibold transition-colors cursor-pointer"
              >
                <RotateCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                <span>{isScanning ? 'Scanning...' : 'Scan Again'}</span>
              </button>

              {isElectron && (
                <button
                  type="button"
                  onClick={handleOpenDeviceManager}
                  className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded border border-[#34D399]/40 bg-[#0B1624] hover:border-[#34D399] text-[#34D399] text-xs font-semibold transition-colors cursor-pointer"
                >
                  <span>Device Manager</span>
                </button>
              )}

              <button
                type="button"
                onClick={onJumpToUpdates}
                className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded border border-sky-500/30 bg-[#0B1624] hover:border-[#38BDF8] text-slate-200 hover:text-white text-xs font-semibold transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Drivers</span>
              </button>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-sky-500/15 flex flex-wrap items-center gap-x-6 gap-y-1.5 text-xs text-slate-400">
            <span>
              System: <strong className="text-slate-100">{specs.osBuild}</strong>
            </span>
            <span>
              Devices checked: <strong className="font-mono text-[#38BDF8] tabular-nums">{driverCount}</strong>
            </span>
            <span>
              Mode:{' '}
              <strong className={isElectron ? 'text-[#34D399]' : 'text-[#FBBF24]'}>
                {isElectron ? 'Safe read-only scan' : 'Web preview'}
              </strong>
            </span>
          </div>
        </section>

        {/* Warnings / Notices */}
        {warnings.length > 0 && (
          <section
            role="status"
            className="rounded-lg border border-[#FBBF24]/35 bg-[#FBBF24]/8 px-4 py-3 space-y-1.5"
          >
            <div className="flex items-center gap-2 text-xs font-semibold text-[#FBBF24]">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>Scan Notes</span>
            </div>
            <ul className="list-disc pl-5 text-xs text-slate-300 space-y-1">
              {warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </section>
        )}

        {/* Fatal Scan Error */}
        {scanError && (
          <section
            role="alert"
            className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 flex items-center gap-2.5 text-xs text-rose-200"
          >
            <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{scanError}</span>
          </section>
        )}

        {/* Restart Device Feedback Banner */}
        {lastRestartResult && (
          <section
            role="status"
            className={`rounded-lg border px-4 py-3 flex items-center justify-between gap-3 text-xs ${
              lastRestartResult.success
                ? 'border-[#34D399]/40 bg-[#34D399]/10 text-emerald-100'
                : lastRestartResult.canceledByUser
                ? 'border-[#FBBF24]/40 bg-[#FBBF24]/10 text-amber-100'
                : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              {lastRestartResult.success ? (
                <CheckCircle2 className="w-4 h-4 text-[#34D399] shrink-0" />
              ) : (
                <AlertTriangle
                  className={`w-4 h-4 shrink-0 ${
                    lastRestartResult.canceledByUser ? 'text-[#FBBF24]' : 'text-rose-400'
                  }`}
                />
              )}
              <span className="break-words">{lastRestartResult.message}</span>
            </div>
            <button
              type="button"
              onClick={clearRestartResult}
              aria-label="Dismiss device restart status"
              className="p-1 rounded hover:bg-white/10 text-slate-300 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </section>
        )}

        {/* Stability Score Gauge, KPIs & Score Breakdown */}
        <StabilityScoreCard payload={payload} isScanning={isScanning} />

        {/* Prioritized Plain-English Action Plan */}
        {payload && (
          <RecommendedActionsPanel
            actions={actionPlan}
            totalCrashEvents={crashEvents.length}
            lookbackDays={lookbackDays}
            isElectron={isElectron}
            restartingDeviceId={restartingDeviceId}
            ignoredRules={ignoredRules}
            hiddenEventCount={hiddenEventCount}
            hiddenFaultCount={hiddenFaultCount}
            onJumpToDriver={onJumpToDriver}
            onJumpToUpdates={onJumpToUpdates}
            onRestartDevice={(deviceId) => void restartDevice(deviceId)}
            onInspectEvents={handleInspectEvents}
            onIgnoreRule={ignoreHealthRule}
            onRestoreRule={restoreHealthRule}
            onClearIgnoredRules={clearIgnoredRules}
            onOpenDeviceManager={handleOpenDeviceManager}
            onOpenSystemProtection={handleOpenSystemProtection}
          />
        )}

        {/* Sub-Section Health Details */}
        <section
          ref={detailsSectionRef}
          className="rounded-lg border border-sky-500/25 bg-[#0A131F]/95 overflow-hidden"
        >
          <div
            role="tablist"
            aria-label="PC health details"
            className="flex overflow-x-auto whitespace-nowrap border-b border-sky-500/20 bg-[#070D14]/80 px-3 pt-2 gap-1 text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'faults'}
              onClick={() => handleSelectTab('faults')}
              className={`px-3.5 py-2.5 inline-flex items-center gap-2 border-b-2 transition-colors cursor-pointer ${
                activeTab === 'faults'
                  ? 'border-[#38BDF8] text-[#38BDF8] font-semibold bg-[#0A131F]'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>Hardware Errors</span>
              <span
                className={`px-1.5 py-0.5 rounded font-mono text-[10px] tabular-nums border ${
                  faultingDevices.length > 0
                    ? 'border-rose-500/40 bg-rose-500/15 text-rose-400'
                    : 'border-sky-500/20 bg-[#070D14] text-slate-400'
                }`}
              >
                {faultingDevices.length}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'events'}
              onClick={() => handleSelectTab('events')}
              className={`px-3.5 py-2.5 inline-flex items-center gap-2 border-b-2 transition-colors cursor-pointer ${
                activeTab === 'events'
                  ? 'border-[#38BDF8] text-[#38BDF8] font-semibold bg-[#0A131F]'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <FileWarning className="w-3.5 h-3.5" />
              <span>Recent Crashes</span>
              <span
                className={`px-1.5 py-0.5 rounded font-mono text-[10px] tabular-nums border ${
                  crashEvents.length > 0
                    ? 'border-[#FBBF24]/40 bg-[#FBBF24]/15 text-[#FBBF24]'
                    : 'border-sky-500/20 bg-[#070D14] text-slate-400'
                }`}
              >
                {crashEvents.length}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'dumps'}
              onClick={() => handleSelectTab('dumps')}
              className={`px-3.5 py-2.5 inline-flex items-center gap-2 border-b-2 transition-colors cursor-pointer ${
                activeTab === 'dumps'
                  ? 'border-[#38BDF8] text-[#38BDF8] font-semibold bg-[#0A131F]'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <HardDrive className="w-3.5 h-3.5" />
              <span>Blue Screen Reports</span>
              <span
                className={`px-1.5 py-0.5 rounded font-mono text-[10px] tabular-nums border ${
                  minidumps.length > 0
                    ? 'border-rose-500/40 bg-rose-500/15 text-rose-400'
                    : 'border-sky-500/20 bg-[#070D14] text-slate-400'
                }`}
              >
                {minidumps.length}
              </span>
            </button>
          </div>

          <div className="p-4 sm:p-5">
            {activeTab === 'faults' && (
              <FaultingDevicesPanel
                devices={faultingDevices}
                isElectron={isElectron}
                restartingDeviceId={restartingDeviceId}
                onRestartDevice={(deviceId) => void restartDevice(deviceId)}
                onJumpToDriver={onJumpToDriver}
              />
            )}

            {activeTab === 'events' && (
              <CrashEventsPanel
                events={crashEvents}
                lookbackDays={lookbackDays}
                externalFilter={externalCrashFilter}
                onJumpToDriver={onJumpToDriver}
                onIgnoreRule={ignoreHealthRule}
              />
            )}

            {activeTab === 'dumps' && (
              <MinidumpsPanel minidumps={minidumps} lookbackDays={lookbackDays} />
            )}
          </div>
        </section>
      </div>
    </main>
  );
};
