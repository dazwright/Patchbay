import React from 'react';
import { RotateCw, ArrowRight } from 'lucide-react';
import { PatchBayLogo } from './PatchBayLogo';
import { SystemSpecs } from '../types/driver';

interface TopTelemetryBarProps {
  specs: SystemSpecs;
  outdatedCount: number;
  stagedCount: number;
  isScanning: boolean;
  isExecuting: boolean;
  isElectron: boolean;
  onPatchAll: () => void;
  onRescan: () => void;
}

export const TopTelemetryBar: React.FC<TopTelemetryBarProps> = ({
  specs,
  outdatedCount,
  stagedCount,
  isScanning,
  isExecuting,
  isElectron,
  onPatchAll,
  onRescan,
}) => {
  return (
    <header className="h-14 shrink-0 px-4 lg:px-5 bg-[#0A131F] border-b border-sky-500/25 flex items-center justify-between gap-4 select-none">
      {/* Left: PatchBay SVG icon and title */}
      <div className="flex items-center gap-3 shrink-0">
        <PatchBayLogo className="w-8 h-8 shrink-0" />
        <div className="flex items-center gap-2.5">
          <span className="text-[15px] font-bold tracking-tight text-white whitespace-nowrap">
            PatchBay
          </span>
          {isElectron && (
            <span className="hidden sm:inline-block font-mono text-[10px] font-semibold tracking-wider px-2 py-0.5 rounded bg-[#070D14] border border-sky-500/30 text-[#38BDF8] whitespace-nowrap">
              NATIVE WMI
            </span>
          )}
        </div>
      </div>

      {/* Center: Real-time host readout */}
      <div className="hidden xl:flex items-center gap-2.5 font-mono text-[11px] tabular-nums text-slate-300 bg-[#070D14] border border-sky-500/20 px-3.5 py-1.5 rounded">
        <span className="text-slate-400">HOST:</span>
        <span className="text-slate-100 font-medium">{specs.osBuild}</span>
        <span className="text-sky-500/50" aria-hidden="true">•</span>
        <span className="text-slate-400">BUS_CLK:</span>
        <span className="text-[#38BDF8] font-medium">{specs.busClockMhz}</span>
        <span className="text-sky-500/50" aria-hidden="true">•</span>
        <span
          className={
            isScanning
              ? 'text-[#38BDF8] font-semibold'
              : specs.wuaStatus === 'unavailable' || outdatedCount > 0
              ? 'text-[#FBBF24] font-semibold'
              : 'text-[#34D399] font-semibold'
          }
        >
          {isScanning
            ? 'SCANNING WMI + WINDOWS UPDATE...'
            : specs.wuaStatus === 'unavailable'
            ? 'WUA QUERY UNAVAILABLE'
            : outdatedCount > 0
            ? `${outdatedCount} ${outdatedCount === 1 ? 'DRIVER REQUIRES' : 'DRIVERS REQUIRE'} INF PATCH`
            : 'ALL DRIVERS VERIFIED CURRENT'}
        </span>
      </div>

      {/* Right: Single unambiguous primary CTA + secondary Re-Scan Bus icon button */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          onClick={onRescan}
          disabled={isScanning || isExecuting}
          title="Re-Scan Hardware Drivers"
          aria-label="Re-Scan Bus"
          className="h-9 w-9 inline-flex items-center justify-center rounded border border-sky-500/25 bg-[#0B1624] hover:bg-sky-500/10 hover:border-[#38BDF8] text-slate-300 hover:text-[#38BDF8] transition-colors disabled:opacity-40 cursor-pointer"
        >
          <RotateCw className={`w-4 h-4 ${isScanning ? 'animate-spin text-[#38BDF8]' : ''}`} />
        </button>

        <button
          onClick={onPatchAll}
          disabled={stagedCount === 0 || isExecuting || isScanning}
          className="h-9 px-4 inline-flex items-center gap-2 rounded font-mono text-xs font-semibold tracking-wide bg-[#38BDF8] hover:bg-sky-300 text-[#070D14] disabled:bg-slate-800 disabled:text-slate-500 disabled:border disabled:border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <span>
            {isExecuting
              ? 'EXECUTING PIPELINE...'
              : stagedCount > 0
              ? `PATCH ALL ${stagedCount} ${stagedCount === 1 ? 'DRIVER' : 'DRIVERS'}`
              : '0 DRIVERS STAGED'}
          </span>
          {!isExecuting && stagedCount > 0 && <ArrowRight className="w-3.5 h-3.5" />}
        </button>
      </div>
    </header>
  );
};
