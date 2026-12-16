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
  Cookie,
  AlertTriangle,
  CheckCircle2,
  ListChecks,
} from 'lucide-react';
import { PatchBayLogo } from './PatchBayLogo';
import { SystemSpecs } from '../types/driver';

/** Active workspace section identifiers shown in the top segmented switcher. */
export type PatchBaySection = 'updates' | 'health' | 'disk' | 'apps' | 'cookies';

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
  cookieProfileCount?: number;
  cookieRunningCount?: number;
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
  cookieProfileCount,
  cookieRunningCount,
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
    badgeTone?: 'warning' | 'critical' | 'neutral';
  }> = [
    {
      id: 'updates',
      label: 'Drivers',
      icon: <Cpu className="w-3.5 h-3.5 shrink-0" />,
      badge: outdatedCount > 0 ? String(outdatedCount) : undefined,
      badgeTone: outdatedCount > 0 ? 'warning' : 'neutral',
    },
    {
      id: 'health',
      label: 'PC Health',
      icon: <Activity className="w-3.5 h-3.5 shrink-0" />,
      badge:
        typeof healthFaultCount === 'number' && healthFaultCount > 0
          ? String(healthFaultCount)
          : undefined,
      badgeTone: 'critical',
    },
    {
      id: 'disk',
      label: 'Disk Cleanup',
      icon: <HardDrive className="w-3.5 h-3.5 shrink-0" />,
      badge: reclaimableLabel,
      badgeTone: 'neutral',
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
        typeof bloatwareAppCount === 'number' && bloatwareAppCount > 0 ? 'warning' : 'neutral',
    },
    {
      id: 'cookies',
      label: 'Cookies',
      icon: <Cookie className="w-3.5 h-3.5 shrink-0" />,
      badge:
        typeof cookieProfileCount === 'number' && cookieProfileCount > 0
          ? String(cookieProfileCount)
          : undefined,
      badgeTone:
        typeof cookieRunningCount === 'number' && cookieRunningCount > 0 ? 'warning' : 'neutral',
    },
  ];

  const badgeToneClasses: Record<'warning' | 'critical' | 'neutral', string> = {
    warning: 'pb-badge-warning',
    critical: 'pb-badge-critical',
    neutral: 'pb-badge-neutral',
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

      {/* Center: System status strip (plain non-button telemetry) */}
      <div className="hidden 2xl:flex items-center gap-2.5 text-xs text-slate-300 bg-[#070D14] border border-slate-700/70 px-3.5 py-1.5 rounded">
        <span className="text-slate-200 font-medium truncate max-w-[200px]">{specs.osBuild}</span>
        <span className="text-slate-600" aria-hidden="true">•</span>
        <span
          className={`inline-flex items-center gap-1.5 font-semibold ${
            isScanning || isCheckingSdio
              ? 'text-slate-200'
              : specs.wuaStatus === 'unavailable' || outdatedCount > 0
              ? 'text-amber-300'
              : 'text-teal-300'
          }`}
        >
          {isScanning || isCheckingSdio ? (
            <RotateCw className="w-3 h-3 animate-spin text-slate-400 shrink-0" />
          ) : specs.wuaStatus === 'unavailable' || outdatedCount > 0 ? (
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>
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
            className={`h-9 px-3 inline-flex items-center gap-1.5 rounded text-xs cursor-pointer whitespace-nowrap ${
              isCheckingSdio ? 'pb-btn-action' : 'pb-btn-secondary'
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
            className={`h-9 px-3 inline-flex items-center gap-1.5 rounded text-xs cursor-pointer whitespace-nowrap ${
              expertMode ? 'pb-btn-action' : 'pb-btn-secondary'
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
            className="h-9 w-9 inline-flex items-center justify-center rounded pb-btn-action cursor-pointer"
          >
            <RotateCw className={`w-4 h-4 ${isScanning ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            onClick={onPatchAll}
            disabled={stagedCount === 0 || isExecuting || isScanning}
            className="h-9 px-4 inline-flex items-center gap-2 rounded text-xs pb-btn-positive whitespace-nowrap shrink-0 cursor-pointer"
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
        <div className="flex items-center gap-2.5 text-xs text-slate-400 shrink-0 max-w-[460px]">
          {queuedAppNames.length > 0 ? (
            <div
              title={`Queued to uninstall: ${queuedAppNames.join(', ')}`}
              aria-label="Apps in uninstall queue"
              className="px-2.5 py-1 rounded pb-alert-warning text-xs font-medium flex items-center gap-1.5 min-w-0"
            >
              <ListChecks className="w-3.5 h-3.5 text-amber-300 shrink-0" />
              <span className="font-mono text-[11px] font-bold text-amber-200 shrink-0">
                Queue ({queuedAppNames.length}):
              </span>
              <span className="truncate text-slate-100">
                {queuedAppNames.length <= 2
                  ? queuedAppNames.join(', ')
                  : `${queuedAppNames.slice(0, 2).join(', ')} +${queuedAppNames.length - 2} more`}
              </span>
            </div>
          ) : (
            <span className="text-slate-400 font-medium">
              Uninstall Queue: Empty
            </span>
          )}
          <span className="hidden xl:inline text-slate-500 font-mono text-[11px] uppercase tracking-wider shrink-0">
            · Installed Apps
          </span>
        </div>
      ) : (
        <div className="flex items-center gap-2.5 text-xs text-slate-400 shrink-0">
          <span className="hidden md:inline text-slate-300 font-medium">
            {specs.osBuild}
          </span>
          <span className="text-slate-500 font-mono text-[11px] uppercase tracking-wider">
            ·{' '}
            {activeSection === 'health'
              ? 'PC Health Check'
              : activeSection === 'disk'
              ? 'Disk Cleanup'
              : 'Browser Cookies'}
          </span>
        </div>
      )}
    </header>
  );
};
