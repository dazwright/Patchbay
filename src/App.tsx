/**
 * @fileoverview Root application shell for PatchBay.
 *
 * Hosts the four modular PatchBay sections behind a unified CAD blueprint header:
 *   - **01 · Driver Updates (`updates`)**: Live WMI + WUA + MS Catalog + SDIO scanning
 *     and SHA-256-verified elevated driver patching.
 *   - **02 · Driver Health (`health`)**: PnP fault codes, Event Log crashes, TDR resets,
 *     and BSOD minidump diagnostics (Phase 1).
 *   - **03 · Disk Usage (`disk`)**: Volume telemetry, allowlisted safe cleanup, and
 *     superseded OEM Driver Store reclamation (Phase 2).
 *   - **04 · Installed Apps (`apps`)**: Win32/MSI + Store AppX + Winget inventory,
 *     offline plain-English explanations, and safe leftover cleanup (Phase 4).
 */

import React, { useState, useEffect } from 'react';
import { TopTelemetryBar, type PatchBaySection } from './components/TopTelemetryBar';
import { OfflineIndicator } from './components/OfflineIndicator';
import { useDriverUpdates } from './hooks/useDriverUpdates';
import { useDriverHealth } from './hooks/useDriverHealth';
import { useDiskCleaner } from './hooks/useDiskCleaner';
import { useInstalledApps } from './hooks/useInstalledApps';
import { useCookieCleaner } from './hooks/useCookieCleaner';
import { formatBytes } from './services/diskCleanerService';
import { DriverUpdatesView } from './features/updates/DriverUpdatesView';
import { DriverHealthView } from './features/health/DriverHealthView';
import { DiskCleanerView } from './features/disk/DiskCleanerView';
import { InstalledAppsView } from './features/apps/InstalledAppsView';
import { CookieCleanerView } from './features/cookies/CookieCleanerView';

const STORAGE_SECTION_KEY = 'patchbay_active_section_v1';

/** Type guard validating persisted active-tab values read from `localStorage`. */
function isValidSection(value: unknown): value is PatchBaySection {
  return (
    value === 'updates' ||
    value === 'health' ||
    value === 'disk' ||
    value === 'apps' ||
    value === 'cookies'
  );
}

/**
 * Top-level PatchBay shell that initializes all three section controllers
 * (`useDriverUpdates`, `useDriverHealth`, `useDiskCleaner`) at the root so
 * switching tabs preserves scan results and cross-links seamlessly.
 */
export default function App() {
  const [activeSection, setActiveSection] = useState<PatchBaySection>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_SECTION_KEY);
      if (isValidSection(saved)) return saved;
    } catch {
      // Ignore storage access errors.
    }
    return 'updates';
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SECTION_KEY, activeSection);
    } catch {
      // Ignore storage quota errors.
    }
  }, [activeSection]);

  // Track which secondary tabs have been opened at least once so cold startup
  // avoids spawning 4 parallel PowerShell/.NET processes simultaneously.
  const [openedSections, setOpenedSections] = useState<Record<PatchBaySection, boolean>>(() => ({
    updates: true,
    health: activeSection === 'health',
    disk: activeSection === 'disk',
    apps: activeSection === 'apps',
    cookies: activeSection === 'cookies',
  }));

  const handleSelectSection = (section: PatchBaySection) => {
    setActiveSection(section);
    setOpenedSections((prev) => (prev[section] ? prev : { ...prev, [section]: true }));
  };

  // Keep all four section controllers mounted at root level so tab switching
  // preserves scan telemetry, while deferring non-active tabs' first scan until opened.
  const driverUpdates = useDriverUpdates();
  const driverHealth = useDriverHealth(driverUpdates.correlationDrivers, {
    autoScan: openedSections.health,
  });
  const diskCleaner = useDiskCleaner({ autoScan: openedSections.disk });
  const installedApps = useInstalledApps(driverUpdates.correlationDrivers, {
    autoScan: openedSections.apps,
  });
  const cookieCleaner = useCookieCleaner({ autoScan: openedSections.cookies });

  const reclaimableLabel =
    diskCleaner.payload && diskCleaner.payload.totalReclaimableBytes > 0
      ? formatBytes(diskCleaner.payload.totalReclaimableBytes)
      : undefined;

  /** Cross-section deep link: selects a driver node in Section 01 and switches tabs. */
  const handleJumpToDriver = (driverId: string) => {
    driverUpdates.handleSelectLinkedDriver(driverId);
    handleSelectSection('updates');
  };

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-[#070D14] text-slate-100 font-sans">
      <TopTelemetryBar
        activeSection={activeSection}
        onSelectSection={handleSelectSection}
        specs={driverUpdates.specs}
        outdatedCount={driverUpdates.outdatedNodes.length}
        stagedCount={driverUpdates.stagedNodes.length}
        healthFaultCount={driverHealth.payload?.summary.faultingDeviceCount}
        reclaimableLabel={reclaimableLabel}
        installedAppCount={installedApps.payload?.totalInstalledCount}
        bloatwareAppCount={installedApps.payload?.bloatwareCount}
        queuedAppNames={installedApps.queuedApps.map((a) => a.name)}
        cookieProfileCount={
          cookieCleaner.payload && cookieCleaner.payload.trackerSiteCount > 0
            ? cookieCleaner.payload.trackerSiteCount
            : cookieCleaner.payload?.totalSites
        }
        cookieRunningCount={cookieCleaner.payload?.trackerSiteCount}
        isScanning={driverUpdates.isScanning}
        isCheckingSdio={driverUpdates.isCheckingSdio}
        isExecuting={driverUpdates.isExecuting}
        isElectron={driverUpdates.isElectron}
        expertMode={driverUpdates.expertMode}
        onToggleExpertMode={driverUpdates.handleToggleExpertMode}
        onOpenSdioModal={() => driverUpdates.setModalState({ open: true, tab: 'sdio' })}
        onPatchAll={driverUpdates.handlePatchAll}
        onRescan={driverUpdates.handleRescanBus}
      />

      {activeSection === 'updates' && <DriverUpdatesView controller={driverUpdates} />}

      {activeSection === 'health' && (
        <DriverHealthView
          controller={driverHealth}
          specs={driverUpdates.specs}
          driverCount={driverUpdates.drivers.length}
          drivers={driverUpdates.correlationDrivers}
          onJumpToUpdates={() => handleSelectSection('updates')}
          onJumpToDriver={handleJumpToDriver}
        />
      )}

      {activeSection === 'disk' && (
        <DiskCleanerView
          controller={diskCleaner}
          specs={driverUpdates.specs}
          onJumpToUpdates={() => handleSelectSection('updates')}
        />
      )}

      {activeSection === 'apps' && (
        <InstalledAppsView
          controller={installedApps}
          specs={driverUpdates.specs}
          onJumpToUpdates={() => handleSelectSection('updates')}
          onJumpToDriver={handleJumpToDriver}
          onJumpToDisk={() => handleSelectSection('disk')}
        />
      )}

      {activeSection === 'cookies' && (
        <CookieCleanerView
          controller={cookieCleaner}
          specs={driverUpdates.specs}
          onJumpToUpdates={() => handleSelectSection('updates')}
        />
      )}

      <OfflineIndicator />
    </div>
  );
}
