/**
 * @fileoverview Top telemetry header bar displaying PatchBay branding, 3-section
 * workspace switcher (`updates` | `health` | `disk`), live host OS/bus status,
 * and section-specific controls.
 */

import React from 'react';
import {
  RotateCw,
  ArrowRight,
  SlidersHorizontal,
  PackageCheck,
  Cpu,
  Activity,
  HardDrive,
} from 'lucide-react';
import { PatchBayLogo } from './PatchBayLogo';
import { SystemSpecs } from '../types/driver';

export type PatchBaySection = 'updates' | 'health' | 'disk';

interface TopTelemetryBarProps {
  activeSection: PatchBaySection;
  onSelectSection: (section: PatchBaySection) => void;
  specs: SystemSpecs;
  outdatedCount: number;
  stagedCount: number;
  healthFaultCount?: number;
  reclaimableLabel?: string;
  isScanning: boolean;
  isCheckingSdio: boolean;
  isExecuting: boolean;
  isElectron: boolean;
  expertMode: boolean;
  onToggleExpertMode: () => void;
  onOpenSdioModal: () => void;
  onPatchAll: () => void;
  onRescan: () => void;
}

export const TopTelemetryBar: React.FC<TopTelemetryBarProps> = ({
  activeSection,
  onSelectSection,
  specs,
  outdatedCount,
  stagedCount,
  healthFaultCount,
  reclaimableLabel,
  isScanning,
  isCheckingSdio,
  isExecuting,
  isElectron,
  expertMode,
  onToggleExpertMode,
  onOpenSdioModal,
  onPatchAll,
  onRescan,
}) => {
  const sdioIndexes = specs.sdioStatus?.indexCount || 0;
  const sdioInstalled = !!specs.sdioStatus?.installed;

  const navItems: Array<{
    id: PatchBaySection;
    code: string;
    label: string;
    icon: React.ReactNode;
    badge?: string;
    badgeTone?: 'amber' | 'emerald' | 'rose' | 'sky';
  }> = [
    {
      id: 'updates',
      code: '01',
      label: 'UPDATES',
      icon: <Cpu className="w-3.5 h-3.5 shrink-0" />,
      badge: outdatedCount > 0 ? String(outdatedCount) : undefined,
      badgeTone: outdatedCount > 0 ? 'amber' : 'emerald',
    },
    {
      id: 'health',
      code: '02',
      label: 'HEALTH',
      icon: <Activity className="w-3.5 h-3.5 shrink-0" />,
      badge:
        typeof healthFaultCount === 'number' && healthFaultCount > 0
          ? String(healthFaultCount)
          : undefined,
      badgeTone: 'rose',
    },
    {
      id: 'disk',
      code: '03',
      label: 'DISK',
      icon: <HardDrive className="w-3.5 h-3.5 shrink-0" />,
      badge: reclaimableLabel,
      badgeTone: 'sky',
    },
  ];

  const badgeToneClasses: Record<'amber' | 'emerald' | 'rose' | 'sky', string> = {
    amber: 'bg-[#FBBF24]/15 text-[#FBBF24] border-[#FBBF24]/40',
    emerald: 'bg-[#34D399]/15 text-[#34D399] border-[#34D399]/40',
    rose: 'bg-rose-500/15 text-rose-400 border-rose-500/40',
    sky: 'bg-[#38BDF8]/15 text-[#38BDF8] border-[#38BDF8]/40',
  };

  return (
    <header className="h-14 shrink-0 px-4 lg:px-5 bg-[#0A131F] border-b border-sky-500/25 flex items-center justify-between gap-3 select-none">
      {/* Left: PatchBay emblem, title, and 3-section switcher */}
      <div className="flex items-center gap-3 shrink-0">
        <PatchBayLogo className="w-8 h-8 shrink-0" />
        <div className="flex items-center gap-2">
          <span className="text-[15px] font-bold tracking-tight text-white whitespace-nowrap">
            PatchBay
          </span>
          {isElectron && (
            <span className="hidden 2xl:inline-block font-mono text-[10px] font-semibold tracking-wider px-2 py-0.5 rounded bg-[#070D14] border border-sky-500/30 text-[#38BDF8] whitespace-nowrap">
              NATIVE WMI
            </span>
          )}
        </div>

        {/* Three-Section Segmented Navigation */}
        <nav
          role="tablist"
          aria-label="PatchBay sections"
          className="ml-1 flex items-center gap-1 p-1 rounded bg-[#070D14] border border-sky-500/20"
        >
          {navItems.map((item) => {
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => onSelectSection(item.id)}
                className={`h-7 px-2.5 inline-flex items-center gap-1.5 rounded font-mono text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  isActive
                    ? 'bg-[#38BDF8]/15 text-[#38BDF8] border border-[#38BDF8]/50'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-sky-500/5 border border-transparent'
                }`}
              >
                {item.icon}
                <span className="hidden sm:inline text-slate-500 text-[10px]">{item.code}</span>
                <span>{item.label}</span>
                {item.badge && item.badgeTone && (
                  <span
                    className={`px-1.5 py-0.2 rounded border text-[10px] tabular-nums ${badgeToneClasses[item.badgeTone]}`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Center: Real-time host telemetry strip */}
      <div className="hidden 2xl:flex items-center gap-2.5 font-mono text-[11px] tabular-nums text-slate-300 bg-[#070D14] border border-sky-500/20 px-3.5 py-1.5 rounded">
        <span className="text-slate-400">HOST:</span>
        <span className="text-slate-100 font-medium truncate max-w-[180px]">{specs.osBuild}</span>
        <span className="text-sky-500/50" aria-hidden="true">•</span>
        <span className="text-slate-400">BUS_CLK:</span>
        <span className="text-[#38BDF8] font-medium">{specs.busClockMhz}</span>
        <span className="text-sky-500/50" aria-hidden="true">•</span>
        <span
          className={
            isScanning || isCheckingSdio
              ? 'text-[#38BDF8] font-semibold'
              : specs.wuaStatus === 'unavailable' || outdatedCount > 0
              ? 'text-[#FBBF24] font-semibold'
              : 'text-[#34D399] font-semibold'
          }
        >
          {isScanning
            ? 'SCANNING WMI + WUA + SDIO...'
            : isCheckingSdio
            ? 'CHECKING FOR NEW SDIO PACKS...'
            : specs.wuaStatus === 'unavailable' &&
              specs.catalogStatus === 'unavailable' &&
              !specs.sdioScanRan
            ? 'CATALOG QUERY UNAVAILABLE'
            : outdatedCount > 0
            ? `${outdatedCount} ${outdatedCount === 1 ? 'DRIVER REQUIRES' : 'DRIVERS REQUIRE'} INF PATCH`
            : 'ALL DRIVERS VERIFIED CURRENT'}
        </span>
      </div>

      {/* Right: Section-aware controls */}
      {activeSection === 'updates' ? (
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenSdioModal}
            disabled={isExecuting}
            title="Configure Snappy Driver Installer Origin (SDIO) DriverPacks & Indexes"
            className={`h-9 px-2.5 inline-flex items-center gap-1.5 rounded border font-mono text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              isCheckingSdio
                ? 'border-[#38BDF8] bg-[#38BDF8]/15 text-[#38BDF8]'
                : sdioInstalled && sdioIndexes > 0
                ? 'border-[#34D399]/40 bg-[#0B1624] text-[#34D399] hover:border-[#34D399]'
                : 'border-sky-500/25 bg-[#0B1624] text-slate-300 hover:border-[#38BDF8] hover:text-white'
            }`}
          >
            {isCheckingSdio ? (
              <RotateCw className="w-3.5 h-3.5 shrink-0 animate-spin" />
            ) : (
              <PackageCheck className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="hidden md:inline">
              {isCheckingSdio
                ? 'CHECKING SDIO...'
                : sdioInstalled
                ? sdioIndexes > 0
                  ? `SDIO (${sdioIndexes} IDX)`
                  : 'SDIO (SYNC IDX)'
                : 'SDIO PACKS'}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleExpertMode}
            title="Toggle SDIO Expert Mode driver pack & hardware ID diagnostics"
            className={`h-9 px-2.5 inline-flex items-center gap-1.5 rounded border font-mono text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              expertMode
                ? 'border-[#38BDF8] bg-[#38BDF8]/15 text-[#38BDF8]'
                : 'border-sky-500/25 bg-[#0B1624] text-slate-400 hover:text-slate-200 hover:border-sky-400/50'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">EXPERT MODE</span>
          </button>

          <button
            type="button"
            onClick={onRescan}
            disabled={isScanning || isExecuting}
            title="Re-Scan Hardware Drivers (WMI + WUA + MS Catalog + SDIO)"
            aria-label="Re-Scan Bus"
            className="h-9 w-9 inline-flex items-center justify-center rounded border border-sky-500/25 bg-[#0B1624] hover:bg-sky-500/10 hover:border-[#38BDF8] text-slate-300 hover:text-[#38BDF8] transition-colors disabled:opacity-40 cursor-pointer"
          >
            <RotateCw className={`w-4 h-4 ${isScanning ? 'animate-spin text-[#38BDF8]' : ''}`} />
          </button>

          <button
            type="button"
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
      ) : (
        <div className="flex items-center gap-2 font-mono text-[11px] text-slate-400 shrink-0">
          <span className="hidden md:inline px-2.5 py-1 rounded bg-[#070D14] border border-sky-500/20 text-slate-300 tabular-nums">
            {specs.osBuild}
          </span>
          <span className="px-2.5 py-1 rounded bg-[#070D14] border border-[#38BDF8]/30 text-[#38BDF8]">
            {activeSection === 'health' ? 'DIAGNOSTIC MODE' : 'STORAGE ANALYZER'}
          </span>
        </div>
      )}
    </header>
  );
};
