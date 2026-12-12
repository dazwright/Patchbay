/**
 * @fileoverview Section 2 view: Driver Health & Stability Diagnostics.
 *
 * Displays live Windows Plug-and-Play device faults, Event Log driver crashes &
 * TDR resets, read-only BSOD minidump inventory, and a deterministic 0–100
 * stability index powered by `useDriverHealth` (`electron/driverHealth.cjs`).
 */

import React, { useState } from 'react';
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
import type { SystemSpecs } from '../../types/driver';
import type { DriverHealthController } from '../../hooks/useDriverHealth';
import { HEALTH_LOOKBACK_OPTIONS } from '../../services/driverHealthService';
import { StabilityScoreCard } from './StabilityScoreCard';
import { FaultingDevicesPanel } from './FaultingDevicesPanel';
import { CrashEventsPanel } from './CrashEventsPanel';
import { MinidumpsPanel } from './MinidumpsPanel';

type HealthSubTab = 'faults' | 'events' | 'dumps';

interface DriverHealthViewProps {
  controller: DriverHealthController;
  specs: SystemSpecs;
  driverCount: number;
  onJumpToUpdates: () => void;
  onJumpToDriver: (driverId: string) => void;
}

export const DriverHealthView: React.FC<DriverHealthViewProps> = ({
  controller,
  specs,
  driverCount,
  onJumpToUpdates,
  onJumpToDriver,
}) => {
  const {
    isElectron,
    lookbackDays,
    payload,
    isScanning,
    scanError,
    restartingDeviceId,
    lastRestartResult,
    runHealthScan,
    changeLookbackDays,
    restartDevice,
    clearRestartResult,
  } = controller;

  const [activeTab, setActiveTab] = useState<HealthSubTab>('faults');

  const faultingDevices = payload?.faultingDevices ?? [];
  const crashEvents = payload?.crashEvents ?? [];
  const minidumps = payload?.minidumps ?? [];
  const warnings = payload?.warnings ?? [];

  const handleOpenDeviceManager = () => {
    if (isElectron && window.electronAPI?.openDeviceManager) {
      window.electronAPI.openDeviceManager();
    }
  };

  return (
    <main className="flex-1 min-h-0 overflow-y-auto cad-grid-bg p-5 lg:p-7">
      <div className="max-w-6xl mx-auto space-y-5">
        {/* CAD Section Header */}
        <section className="rounded-lg border border-sky-500/25 bg-[#0A131F]/95 p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold tracking-wider text-[#38BDF8] bg-[#070D14] border border-sky-500/30 px-2.5 py-1 rounded">
                <Activity className="w-3.5 h-3.5" />
                <span>SECTION 02 · DRIVER HEALTH &amp; STABILITY</span>
              </div>
              <h1 className="text-xl font-bold tracking-tight text-white">
                Driver Stability &amp; Crash Telemetry
              </h1>
              <p className="text-xs sm:text-sm text-slate-300 max-w-2xl">
                Read-only Windows Plug-and-Play fault codes, Display TDR resets, Kernel-PnP load
                failures, UMDF crashes, WHEA hardware faults, and BSOD minidumps—cross-linked back
                to Section 01 for driver patching or rollback.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Lookback Window Selector */}
              <div
                role="group"
                aria-label="Diagnostic lookback window"
                className="h-9 p-0.5 inline-flex items-center rounded border border-sky-500/25 bg-[#070D14] font-mono text-xs"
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
                          ? 'bg-[#38BDF8]/20 text-[#38BDF8] font-bold border border-[#38BDF8]/40'
                          : 'text-slate-400 hover:text-slate-200 border border-transparent'
                      }`}
                    >
                      {days}D
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={isScanning}
                onClick={() => void runHealthScan()}
                className="h-9 px-3 inline-flex items-center gap-1.5 rounded border border-[#38BDF8]/40 bg-[#38BDF8]/10 hover:bg-[#38BDF8]/20 disabled:opacity-50 text-[#38BDF8] font-mono text-xs font-semibold transition-colors cursor-pointer"
              >
                <RotateCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                <span>{isScanning ? 'SCANNING...' : 'RESCAN'}</span>
              </button>

              {isElectron && (
                <button
                  type="button"
                  onClick={handleOpenDeviceManager}
                  className="h-9 px-3 inline-flex items-center gap-1.5 rounded border border-[#34D399]/40 bg-[#0B1624] hover:border-[#34D399] text-[#34D399] font-mono text-xs font-semibold transition-colors cursor-pointer"
                >
                  <span>DEVICE MANAGER</span>
                </button>
              )}

              <button
                type="button"
                onClick={onJumpToUpdates}
                className="h-9 px-3 inline-flex items-center gap-1.5 rounded border border-sky-500/30 bg-[#0B1624] hover:border-[#38BDF8] text-slate-200 hover:text-white font-mono text-xs font-semibold transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>DRIVER UPDATES</span>
              </button>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-sky-500/15 flex flex-wrap items-center gap-x-6 gap-y-1.5 font-mono text-[11px] text-slate-400 tabular-nums">
            <span>
              HOST: <strong className="text-slate-100">{specs.osBuild}</strong>
            </span>
            <span>
              TRACKED DRIVERS: <strong className="text-[#38BDF8]">{driverCount}</strong>
            </span>
            <span>
              EXECUTION MODE:{' '}
              <strong className={isElectron ? 'text-[#34D399]' : 'text-[#FBBF24]'}>
                {isElectron ? 'READ-ONLY NON-ELEVATED WMI' : 'BROWSER PREVIEW'}
              </strong>
            </span>
          </div>
        </section>

        {/* Warnings / Degraded Channel Notices */}
        {warnings.length > 0 && (
          <section
            role="status"
            className="rounded-lg border border-[#FBBF24]/35 bg-[#FBBF24]/8 px-4 py-3 space-y-1.5"
          >
            <div className="flex items-center gap-2 font-mono text-[11px] font-semibold text-[#FBBF24]">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>DIAGNOSTIC TELEMETRY NOTICES</span>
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
            <span className="font-mono">{scanError}</span>
          </section>
        )}

        {/* UAC Restart Device Feedback Banner */}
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
              <span className="font-mono break-words">{lastRestartResult.message}</span>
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

        {/* Stability Score Gauge, KPIs & Score Deduction Audit */}
        <StabilityScoreCard payload={payload} isScanning={isScanning} />

        {/* Sub-Section Telemetry Matrix */}
        <section className="rounded-lg border border-sky-500/25 bg-[#0A131F]/95 overflow-hidden">
          <div
            role="tablist"
            aria-label="Driver health telemetry sections"
            className="flex overflow-x-auto whitespace-nowrap border-b border-sky-500/20 bg-[#070D14]/80 px-3 pt-2 gap-1 font-mono text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'faults'}
              onClick={() => setActiveTab('faults')}
              className={`px-3.5 py-2.5 inline-flex items-center gap-2 border-b-2 transition-colors cursor-pointer ${
                activeTab === 'faults'
                  ? 'border-[#38BDF8] text-[#38BDF8] font-semibold bg-[#0A131F]'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>PNP FAULTING DEVICES</span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] tabular-nums border ${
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
              onClick={() => setActiveTab('events')}
              className={`px-3.5 py-2.5 inline-flex items-center gap-2 border-b-2 transition-colors cursor-pointer ${
                activeTab === 'events'
                  ? 'border-[#38BDF8] text-[#38BDF8] font-semibold bg-[#0A131F]'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <FileWarning className="w-3.5 h-3.5" />
              <span>EVENT LOG CRASHES</span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] tabular-nums border ${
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
              onClick={() => setActiveTab('dumps')}
              className={`px-3.5 py-2.5 inline-flex items-center gap-2 border-b-2 transition-colors cursor-pointer ${
                activeTab === 'dumps'
                  ? 'border-[#38BDF8] text-[#38BDF8] font-semibold bg-[#0A131F]'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <HardDrive className="w-3.5 h-3.5" />
              <span>BSOD MINIDUMPS</span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] tabular-nums border ${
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
                onJumpToDriver={onJumpToDriver}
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
