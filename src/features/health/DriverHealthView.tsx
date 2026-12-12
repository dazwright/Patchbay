/**
 * @fileoverview Section 2 shell scaffold: Driver Health & Stability Diagnostics.
 *
 * Wired to the locked `src/types/health.ts` + `window.electronAPI.scanDriverHealth`
 * contract in Phase 0; full backend (`electron/driverHealth.cjs`) and interactive
 * matrix UI are built in Phase 1.
 */

import React from 'react';
import { Activity, AlertTriangle, ArrowLeft, Cpu, FileWarning, ShieldCheck } from 'lucide-react';
import { SystemSpecs } from '../../types/driver';

interface DriverHealthViewProps {
  specs: SystemSpecs;
  driverCount: number;
  isElectron: boolean;
  onJumpToUpdates: () => void;
}

export const DriverHealthView: React.FC<DriverHealthViewProps> = ({
  specs,
  driverCount,
  isElectron,
  onJumpToUpdates,
}) => {
  const handleOpenDeviceManager = () => {
    if (isElectron && window.electronAPI?.openDeviceManager) {
      window.electronAPI.openDeviceManager();
    }
  };

  return (
    <main className="flex-1 min-h-0 overflow-y-auto cad-grid-bg p-6 lg:p-8">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header card */}
        <section className="rounded-lg border border-sky-500/25 bg-[#0A131F]/95 p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold tracking-wider text-[#38BDF8] bg-[#070D14] border border-sky-500/30 px-2.5 py-1 rounded">
                <Activity className="w-3.5 h-3.5" />
                <span>SECTION 02 · DRIVER HEALTH &amp; STABILITY</span>
              </div>
              <h1 className="text-xl font-bold tracking-tight text-white">
                Driver Stability &amp; Crash Telemetry
              </h1>
              <p className="text-sm text-slate-300 max-w-2xl">
                Monitors Windows Plug-and-Play device fault codes, Display TDR resets, Kernel-PnP
                load failures, UMDF crashes, WHEA hardware errors, and BSOD minidumps—then
                cross-links faulting drivers back to Section 01 for patching or rollback.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onJumpToUpdates}
                className="h-9 px-3 inline-flex items-center gap-1.5 rounded border border-sky-500/30 bg-[#0B1624] hover:border-[#38BDF8] text-slate-200 hover:text-white font-mono text-xs font-semibold transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>DRIVER UPDATES</span>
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
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-sky-500/15 flex flex-wrap items-center gap-x-6 gap-y-2 font-mono text-xs text-slate-400 tabular-nums">
            <span>
              HOST: <strong className="text-slate-100">{specs.osBuild}</strong>
            </span>
            <span>
              TRACKED DRIVERS: <strong className="text-[#38BDF8]">{driverCount}</strong>
            </span>
            <span>
              CONTRACT STATUS:{' '}
              <strong className="text-[#34D399]">IPC LOCKED (PHASE 1 READY)</strong>
            </span>
          </div>
        </section>

        {/* Planned Phase 1 Telemetry Modules */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="rounded-lg border border-sky-500/20 bg-[#0B1624]/90 p-5 space-y-2">
            <div className="flex items-center gap-2 font-mono text-xs font-semibold text-[#FBBF24]">
              <AlertTriangle className="w-4 h-4" />
              <span>PNP DEVICE FAULTS</span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Detects non-zero <code className="font-mono text-sky-300">ConfigManagerErrorCode</code>{' '}
              states (Codes 10, 28, 31, 39, 43) via read-only{' '}
              <code className="font-mono text-sky-300">Win32_PnPEntity</code> inspection.
            </p>
          </div>

          <div className="rounded-lg border border-sky-500/20 bg-[#0B1624]/90 p-5 space-y-2">
            <div className="flex items-center gap-2 font-mono text-xs font-semibold text-rose-400">
              <FileWarning className="w-4 h-4" />
              <span>EVENT LOG CRASHES</span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Parses 30-day Windows Event Logs for Display TDR (<code className="font-mono">4101</code>),
              Kernel-PnP (<code className="font-mono">219/411</code>), UMDF crashes, WHEA hardware
              faults, and BugCheck records.
            </p>
          </div>

          <div className="rounded-lg border border-sky-500/20 bg-[#0B1624]/90 p-5 space-y-2">
            <div className="flex items-center gap-2 font-mono text-xs font-semibold text-[#34D399]">
              <ShieldCheck className="w-4 h-4" />
              <span>STABILITY SCORE &amp; DUMPS</span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Inventories <code className="font-mono text-sky-300">C:\Windows\Minidump</code>{' '}
              metadata read-only and computes a transparent <code className="font-mono">0–100</code>{' '}
              host stability index.
            </p>
          </div>
        </section>

        <section className="rounded-lg border border-sky-500/20 bg-[#0A131F]/80 p-4 flex items-center gap-3 font-mono text-xs text-slate-300">
          <Cpu className="w-4 h-4 text-[#38BDF8] shrink-0" />
          <span>
            IPC contract <code className="text-[#38BDF8]">scanDriverHealth</code> and{' '}
            <code className="text-[#38BDF8]">restartPnpDevice</code> are registered. Run Phase 1A (
            <code className="text-slate-100">core/driver-health</code>) and Phase 1B (
            <code className="text-slate-100">design/driver-health-ui</code>) to activate live crash
            telemetry.
          </span>
        </section>
      </div>
    </main>
  );
};
