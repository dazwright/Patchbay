/**
 * @fileoverview Top telemetry header bar displaying PatchBay branding, 4-section
 * workspace switcher (`updates` | `health` | `disk` | `apps`), live host OS/bus
 * status, and section-specific controls.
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
  AppWindow,
} from 'lucide-react';
import { PatchBayLogo } from './PatchBayLogo';
import { SystemSpecs } from '../types/driver';

/** Active workspace section identifiers shown in the top segmented switcher. */
export type PatchBaySection = 'updates' | 'health' | 'disk' | 'apps';

/** Props for {@link TopTelemetryBar}. */
interface TopTelemetryBarProps {
  activeSection: PatchBaySection;
  onSelectSection: (section: PatchBaySection) => void;
  specs: SystemSpecs;
  outdatedCount: number;
  stagedCount: number;
  healthFaultCount?: number;
  reclaimableLabel?: string;
  installedAppCount?: number;
  bloatwareAppCount?: number;
  queuedAppNames?: string[];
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

/**
 * Persistent top application bar with PatchBay branding, 3-section navigation
 * tabs with live telemetry badges, OS build readout, and Section 01 action buttons.
 */
export const TopTelemetryBar: React.FC<TopTelemetryBarProps> = ({
  activeSection,
  onSelectSection,
  specs,
  outdatedCount,
  stagedCount,
  healthFaultCount,
  reclaimableLabel,
  installedAppCount,
  bloatwareAppCount,
  queuedAppNames = [],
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
    label: string;
    icon: React.ReactNode;
    badge?: string;
    badgeTone?: 'amber' | 'emerald' | 'rose' | 'sky';
  }> = [
    {
      id: 'updates',
      label: 'Drivers',
      icon: <Cpu className="w-3.5 h-3.5 shrink-0" />,
      badge: outdatedCount > 0 ? String(outdatedCount) : undefined,
      badgeTone: outdatedCount > 0 ? 'amber' : 'emerald',
    },
    {
      id: 'health',
      label: 'PC Health',
      icon: <Activity className="w-3.5 h-3.5 shrink-0" />,
      badge:
        typeof healthFaultCount === 'number' && healthFaultCount > 0
          ? String(healthFaultCount)
          : undefined,
      badgeTone: 'rose',
    },
    {
      id: 'disk',
      label: 'Disk Cleanup',
      icon: <HardDrive className="w-3.5 h-3.5 shrink-0" />,
      badge: reclaimableLabel,
      badgeTone: 'sky',
    },
    {
      id: 'apps',
      label: 'Apps',
      icon: <AppWindow className="w-3.5 h-3.5 shrink-0" />,
      badge:
        typeof bloatwareAppCount === 'number' && bloatwareAppCount > 0
          ? String(bloatwareAppCount)
          : typeof installedAppCount === 'number' && installedAppCount > 0
          ? String(installedAppCount)
          : undefined,
      badgeTone:
        typeof bloatwareAppCount === 'number' && bloatwareAppCount > 0 ? 'amber' : 'sky',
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
                className={`h-7 px-2.5 inline-flex items-center gap-1.5 rounded text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  isActive
                    ? 'bg-[#38BDF8]/15 text-[#38BDF8] border border-[#38BDF8]/50'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-sky-500/5 border border-transparent'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
                {item.badge && item.badgeTone && (
                  <span
                    className={`px-1.5 py-0.2 rounded border font-mono text-[10px] tabular-nums ${badgeToneClasses[item.badgeTone]}`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Center: System status strip */}
      <div className="hidden 2xl:flex items-center gap-2.5 text-xs text-slate-300 bg-[#070D14] border border-sky-500/20 px-3.5 py-1.5 rounded">
        <span className="text-slate-200 font-medium truncate max-w-[200px]">{specs.osBuild}</span>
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
            ? 'Scanning your PC...'
            : isCheckingSdio
            ? 'Checking driver library...'
            : specs.wuaStatus === 'unavailable' &&
              specs.catalogStatus === 'unavailable' &&
              !specs.sdioScanRan
            ? "Couldn't reach update servers"
            : outdatedCount > 0
            ? `${outdatedCount} ${outdatedCount === 1 ? 'update available' : 'updates available'}`
            : 'All drivers up to date'}
        </span>
      </div>

      {/* Right: Section-aware controls */}
      {activeSection === 'updates' ? (
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenSdioModal}
            disabled={isExecuting}
            title="Manage the Extra Driver Library (finds updates Windows Update sometimes misses)"
            className={`h-9 px-3 inline-flex items-center gap-1.5 rounded border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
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
                ? 'Checking Library...'
                : sdioInstalled
                ? sdioIndexes > 0
                  ? 'Driver Library'
                  : 'Refresh Library'
                : 'Driver Library'}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleExpertMode}
            title="Show technical details such as Hardware IDs, file names, and driver pack info"
            aria-pressed={expertMode}
            className={`h-9 px-3 inline-flex items-center gap-1.5 rounded border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              expertMode
                ? 'border-[#38BDF8] bg-[#38BDF8]/15 text-[#38BDF8]'
                : 'border-sky-500/25 bg-[#0B1624] text-slate-400 hover:text-slate-200 hover:border-sky-400/50'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Advanced</span>
          </button>

          <button
            type="button"
            onClick={onRescan}
            disabled={isScanning || isExecuting}
            title="Scan your PC for driver updates"
            aria-label="Scan for driver updates"
            className="h-9 w-9 inline-flex items-center justify-center rounded border border-sky-500/25 bg-[#0B1624] hover:bg-sky-500/10 hover:border-[#38BDF8] text-slate-300 hover:text-[#38BDF8] transition-colors disabled:opacity-40 cursor-pointer"
          >
            <RotateCw className={`w-4 h-4 ${isScanning ? 'animate-spin text-[#38BDF8]' : ''}`} />
          </button>

          <button
            type="button"
            onClick={onPatchAll}
            disabled={stagedCount === 0 || isExecuting || isScanning}
            className="h-9 px-4 inline-flex items-center gap-2 rounded text-xs font-semibold bg-[#38BDF8] hover:bg-sky-300 text-[#070D14] disabled:bg-slate-800 disabled:text-slate-500 disabled:border disabled:border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>
              {isExecuting
                ? 'Updating...'
                : stagedCount > 0
                ? `Update ${stagedCount} ${stagedCount === 1 ? 'Driver' : 'Selected'}`
                : 'Select Drivers to Update'}
            </span>
            {!isExecuting && stagedCount > 0 && <ArrowRight className="w-3.5 h-3.5" />}
          </button>
        </div>
      ) : activeSection === 'apps' ? (
        <div className="flex items-center gap-2 text-xs text-slate-400 shrink-0 max-w-[460px]">
          {queuedAppNames.length > 0 ? (
            <div
              title={`Queued to uninstall: ${queuedAppNames.join(', ')}`}
              aria-label="Apps in uninstall queue"
              className="px-2.5 py-1 rounded bg-rose-500/15 border border-rose-500/45 text-rose-200 font-medium flex items-center gap-1.5 min-w-0"
            >
              <span className="font-mono text-[11px] font-bold text-rose-300 shrink-0">
                Queue ({queuedAppNames.length}):
              </span>
              <span className="truncate">
                {queuedAppNames.length <= 2
                  ? queuedAppNames.join(', ')
                  : `${queuedAppNames.slice(0, 2).join(', ')} +${queuedAppNames.length - 2} more`}
              </span>
            </div>
          ) : (
            <span className="px-2.5 py-1 rounded bg-[#070D14] border border-sky-500/20 text-slate-400">
              Uninstall Queue: Empty
            </span>
          )}
          <span className="hidden xl:inline px-2.5 py-1 rounded bg-[#070D14] border border-[#38BDF8]/30 text-[#38BDF8] font-medium shrink-0">
            Installed Apps
          </span>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-xs text-slate-400 shrink-0">
          <span className="hidden md:inline px-2.5 py-1 rounded bg-[#070D14] border border-sky-500/20 text-slate-300">
            {specs.osBuild}
          </span>
          <span className="px-2.5 py-1 rounded bg-[#070D14] border border-[#38BDF8]/30 text-[#38BDF8] font-medium">
            {activeSection === 'health' ? 'PC Health Check' : 'Disk Cleanup'}
          </span>
        </div>
      )}
    </header>
  );
};
