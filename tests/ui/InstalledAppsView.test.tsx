/**
 * @fileoverview React UI tests for Section 04 (`InstalledAppsView` + `useInstalledApps`).
 *
 * Uses `createMockElectronApi` so every interaction runs deterministically offline
 * without booting Electron or running real Windows uninstallers.
 */

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { InstalledAppsView } from '../../src/features/apps/InstalledAppsView';
import { useInstalledApps } from '../../src/hooks/useInstalledApps';
import { createMockElectronApi } from '../helpers/mockElectronApi';
import type { DriverItem, SystemSpecs } from '../../src/types/driver';
import type { InstalledAppsScanPayload } from '../../src/types/apps';

const MB = 1024 ** 2;

const sampleSpecs: SystemSpecs = {
  osName: 'Windows 11 Pro 64-bit',
  osBuild: 'Windows 11 Build 26100',
  cpuName: 'Test CPU',
  cpuCores: 8,
  busClockMhz: '100.0 MHz',
  systemMemory: '32 GB RAM',
  gpuName: 'NVIDIA GeForce RTX 4070',
  motherboard: 'Test Board',
  biosVersion: '1.0',
  lastScanDate: '10:00:00',
  hardwareProbedViaBrowser: false,
};

const sampleDrivers: DriverItem[] = [
  {
    id: 'drv-nvidia-gpu',
    name: 'NVIDIA GeForce RTX 4070',
    busLane: 'PCIe x16',
    category: 'display',
    manufacturer: 'NVIDIA',
    hardwareId: 'PCI\\VEN_10DE&DEV_2786',
    infFile: 'oem12.inf',
    sha256: 'a'.repeat(64),
    installedVersion: '32.0.15.6636',
    shortInstalledVersion: '566.36',
    installedDate: '2026-10-01',
    latestVersion: '32.0.15.6636',
    shortLatestVersion: '566.36',
    latestDate: '2026-10-01',
    severity: 'up_to_date',
    staged: false,
    whqlCertified: true,
    fileSize: '650 MB',
    releaseType: 'WHQL Certified',
    releaseNotes: [],
    downloadUrl: '',
    microsoftCatalogUrl: '',
  },
];

const richAppsPayload: InstalledAppsScanPayload = {
  scannedAt: '2026-12-13T10:00:00.000Z',
  status: 'ok',
  totalInstalledCount: 4,
  bloatwareCount: 1,
  protectedHiddenCount: 2,
  totalEstimatedBytes: 1850 * MB,
  wingetAvailable: true,
  warnings: [],
  apps: [
    {
      id: 'app_mcafee01',
      name: 'McAfee LiveSafe',
      publisher: 'McAfee, LLC',
      version: '16.0.128',
      installDate: '2026-08-01',
      estimatedSizeBytes: 600 * MB,
      source: 'win32',
      installLocation: 'C:\\Program Files\\McAfee\\MSC',
      supportsSilentUninstall: true,
      category: 'bloatware',
      safetyTier: 'bloatware_oem',
      explanation: {
        summary: 'Preinstalled McAfee antivirus commonly bundled with new Windows PCs.',
        removalImpact: 'Safe to remove if you use Windows Security.',
        confidence: 'curated',
      },
      isProtectedSystemApp: false,
    },
    {
      id: 'app_nvidia02',
      name: 'NVIDIA Graphics Driver 566.36',
      publisher: 'NVIDIA Corporation',
      version: '566.36',
      installDate: '2026-10-05',
      estimatedSizeBytes: 1200 * MB,
      source: 'win32',
      supportsSilentUninstall: true,
      category: 'driver_suite',
      safetyTier: 'driver_suite',
      matchedDriverHint: 'NVIDIA',
      explanation: {
        summary: 'NVIDIA graphics driver controlling display output and GPU features.',
        removalImpact: 'Uninstalling can reset display resolution until reinstalled.',
        confidence: 'curated',
      },
      isProtectedSystemApp: false,
    },
    {
      id: 'app_vcpp03',
      name: 'Microsoft Visual C++ 2015-2022 Redistributable (x64)',
      publisher: 'Microsoft Corporation',
      version: '14.40.33810',
      installDate: '2026-09-12',
      estimatedSizeBytes: 25 * MB,
      source: 'winget_matched',
      wingetId: 'Microsoft.VCRedist.2015+.x64',
      supportsSilentUninstall: true,
      category: 'runtime',
      safetyTier: 'shared_runtime',
      explanation: {
        summary: 'Shared Microsoft C++ library used by games and desktop apps.',
        removalImpact: 'Removing this can stop games and desktop apps from launching.',
        confidence: 'curated',
      },
      isProtectedSystemApp: false,
    },
    {
      id: 'app_news04',
      name: 'Microsoft News',
      publisher: 'Microsoft Corporation',
      version: '4.55.0',
      estimatedSizeBytes: 25 * MB,
      source: 'store_appx',
      appxPackageFullName: 'Microsoft.BingNews_4.55.0_x64__8wekyb3d8bbwe',
      supportsSilentUninstall: true,
      category: 'utility',
      safetyTier: 'safe_to_remove',
      explanation: {
        summary: 'Preinstalled Microsoft Store news reader.',
        removalImpact: 'Completely safe to remove.',
        confidence: 'curated',
      },
      isProtectedSystemApp: false,
    },
  ],
};

function Harness({
  onJumpToUpdates = () => {},
  onJumpToDriver = () => {},
  onJumpToDisk = () => {},
}: {
  onJumpToUpdates?: () => void;
  onJumpToDriver?: (id: string) => void;
  onJumpToDisk?: () => void;
}) {
  const controller = useInstalledApps(sampleDrivers);
  return (
    <InstalledAppsView
      controller={controller}
      specs={sampleSpecs}
      onJumpToUpdates={onJumpToUpdates}
      onJumpToDriver={onJumpToDriver}
      onJumpToDisk={onJumpToDisk}
    />
  );
}

describe('InstalledAppsView (Section 04 UI)', () => {
  beforeEach(() => {
    localStorage.clear();
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('does not auto-select the first app by default and populates the inspector when a checkbox is ticked', async () => {
    window.electronAPI = createMockElectronApi({
      scanInstalledApps: vi.fn().mockResolvedValue(richAppsPayload),
    });

    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByText('McAfee LiveSafe')).toBeInTheDocument();
    });

    // Inspector must start empty so users cannot accidentally uninstall apps[0].
    const inspector = screen.getByLabelText('App inspector');
    expect(within(inspector).getByText(/Select an App to Inspect/i)).toBeInTheDocument();
    expect(within(inspector).queryByRole('button', { name: /Uninstall/i })).not.toBeInTheDocument();

    // Ticking a checkbox populates that exact app in the inspector AND queues it.
    fireEvent.click(screen.getByRole('checkbox', { name: /Select Microsoft News for batch uninstall/i }));
    expect(within(inspector).getByRole('heading', { name: 'Microsoft News' })).toBeInTheDocument();
    expect(within(inspector).getByRole('button', { name: /Uninstall Microsoft News/i })).toBeInTheDocument();

    // Ticking a second checkbox links the inspector Uninstall button directly to the queue.
    fireEvent.click(screen.getByRole('checkbox', { name: /Select McAfee LiveSafe for batch uninstall/i }));
    expect(within(inspector).getByRole('heading', { name: 'McAfee LiveSafe' })).toBeInTheDocument();
    expect(within(inspector).getByRole('button', { name: /Uninstall Queue \(2\)/i })).toBeInTheDocument();
  });

  it('filters apps, shows loud warnings on runtimes/driver suites, and deep-links driver suites to Drivers', async () => {
    const onJumpToDriver = vi.fn();
    window.electronAPI = createMockElectronApi({
      scanInstalledApps: vi.fn().mockResolvedValue(richAppsPayload),
    });

    render(<Harness onJumpToDriver={onJumpToDriver} />);

    await waitFor(() => {
      expect(screen.getAllByText('McAfee LiveSafe').length).toBeGreaterThan(0);
    });

    // Quick filter to Runtimes
    fireEvent.click(screen.getByRole('button', { name: 'Runtimes' }));
    const table = screen.getByRole('table');
    expect(within(table).queryByText('McAfee LiveSafe')).not.toBeInTheDocument();
    expect(
      within(table).getByText('Microsoft Visual C++ 2015-2022 Redistributable (x64)')
    ).toBeInTheDocument();

    // Select Visual C++ and check loud Shared Runtime warning in inspector
    fireEvent.click(screen.getByText('Microsoft Visual C++ 2015-2022 Redistributable (x64)'));
    const inspector = screen.getByLabelText('App inspector');
    expect(within(inspector).getByText(/Shared Runtime Warning/i)).toBeInTheDocument();

    // Switch filter to Driver Suites and test deep-link to Section 01 Drivers
    fireEvent.click(screen.getByRole('button', { name: 'Driver Suites' }));
    fireEvent.click(screen.getByText('NVIDIA Graphics Driver 566.36'));
    fireEvent.click(
      within(inspector).getByRole('button', { name: /Inspect Related Hardware Driver/i })
    );
    expect(onJumpToDriver).toHaveBeenCalledWith('drv-nvidia-gpu');
  });

  it('requires Expert override checkbox before uninstalling a protected system app', async () => {
    const protectedPayload: InstalledAppsScanPayload = {
      ...richAppsPayload,
      protectedHiddenCount: 0,
      apps: [
        ...richAppsPayload.apps,
        {
          id: 'app_store_sys',
          name: 'Microsoft Store',
          publisher: 'Microsoft Corporation',
          version: '22408.1401.3.0',
          source: 'store_appx',
          appxPackageFullName: 'Microsoft.WindowsStore_22408.1401.3.0_x64__8wekyb3d8bbwe',
          supportsSilentUninstall: true,
          category: 'system',
          safetyTier: 'system_critical',
          explanation: {
            summary: 'Core Microsoft Store component.',
            removalImpact: 'Removing this can break Store downloads.',
            confidence: 'curated',
          },
          isProtectedSystemApp: true,
        },
      ],
    };

    const scanInstalledApps = vi
      .fn()
      .mockResolvedValueOnce(richAppsPayload)
      .mockResolvedValue(protectedPayload);
    const uninstallApps = vi.fn().mockResolvedValue({
      success: true,
      outcomes: [],
      leftovers: [],
      logs: [],
    });

    window.electronAPI = createMockElectronApi({ scanInstalledApps, uninstallApps });
    render(<Harness />);

    await waitFor(() => {
      expect(screen.getAllByText('McAfee LiveSafe').length).toBeGreaterThan(0);
    });

    // Toggle "Show protected system apps" on -> triggers rescan with includeSystemApps: true
    fireEvent.click(screen.getByRole('switch', { name: /Show protected system apps/i }));
    await waitFor(() => {
      expect(scanInstalledApps).toHaveBeenLastCalledWith({
        includeSystemApps: true,
        includeWinget: true,
      });
      expect(screen.getByText('Microsoft Store')).toBeInTheDocument();
    });

    // Open confirm modal for Microsoft Store -> confirm button must stay disabled until Expert override checked
    fireEvent.click(screen.getByText('Microsoft Store'));
    fireEvent.click(screen.getByRole('button', { name: /Uninstall Microsoft Store/i }));

    const dialog = screen.getByRole('dialog');
    const confirmBtn = within(dialog).getByRole('button', { name: /Uninstall 1 App/i });
    expect(confirmBtn).toBeDisabled();

    fireEvent.click(
      within(dialog).getByRole('checkbox', { name: /Expert override to allow protected app removal/i })
    );
    expect(confirmBtn).toBeEnabled();
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(uninstallApps).toHaveBeenCalledWith({
        appIds: ['app_store_sys'],
        silent: true,
        createRestorePoint: true,
        allowProtectedOverride: true,
      });
    });
  });

  it('executes sequential batch uninstall, cleans leftovers, and records entries in persistent Uninstall History', async () => {
    const scanInstalledApps = vi.fn().mockResolvedValue(richAppsPayload);
    const uninstallApps = vi.fn().mockResolvedValue({
      success: true,
      restorePointStatus: 'created',
      outcomes: [
        {
          appId: 'app_mcafee01',
          appName: 'McAfee LiveSafe',
          status: 'done',
          method: 'uninstaller',
          message: 'Uninstalled.',
        },
        {
          appId: 'app_news04',
          appName: 'Microsoft News',
          status: 'done',
          method: 'appx',
          message: 'Uninstalled.',
        },
      ],
      leftovers: [
        {
          id: 'lft_mcafee_dir01',
          appId: 'app_mcafee01',
          appName: 'McAfee LiveSafe',
          displayPath: 'C:\\ProgramData\\McAfee LiveSafe',
          kind: 'program_data',
          sizeBytes: 42 * MB,
          fileCount: 18,
        },
      ],
      logs: ['Done'],
    });
    const cleanAppLeftovers = vi.fn().mockResolvedValue({
      success: true,
      dryRun: false,
      totalBytesFreed: 40 * MB,
      totalItemsRemoved: 17,
      totalSkippedLocked: 1,
      outcomes: [
        {
          leftoverId: 'lft_mcafee_dir01',
          displayPath: 'C:\\ProgramData\\McAfee LiveSafe',
          status: 'partial',
          bytesFreed: 40 * MB,
          itemsRemoved: 17,
          skippedLocked: 1,
          message: 'Removed 17 files; 1 locked file skipped.',
        },
      ],
      logs: [],
    });

    window.electronAPI = createMockElectronApi({
      scanInstalledApps,
      uninstallApps,
      cleanAppLeftovers,
    });
    render(<Harness />);

    await waitFor(() => {
      expect(screen.getAllByText('McAfee LiveSafe').length).toBeGreaterThan(0);
    });

    // Queue two apps via table checkboxes and click the linked Uninstall Queue button in the inspector drawer
    fireEvent.click(screen.getByRole('checkbox', { name: /Select McAfee LiveSafe for batch uninstall/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Select Microsoft News for batch uninstall/i }));

    const inspector = screen.getByLabelText('App inspector');
    fireEvent.click(within(inspector).getByRole('button', { name: /Uninstall Queue \(2\)/i }));

    const confirmDialog = screen.getByRole('dialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: /Uninstall 2 Apps/i }));

    await waitFor(() => {
      expect(uninstallApps).toHaveBeenCalledWith({
        appIds: ['app_mcafee01', 'app_news04'],
        silent: true,
        createRestorePoint: true,
        allowProtectedOverride: undefined,
      });
    });

    // LeftoverReviewModal should open automatically after uninstall returns leftovers
    await waitFor(() => {
      expect(screen.getByText(/Review Leftover Files \(1\)/i)).toBeInTheDocument();
      expect(screen.getByText('C:\\ProgramData\\McAfee LiveSafe')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Remove Selected Leftovers/i }));
    await waitFor(() => {
      expect(cleanAppLeftovers).toHaveBeenCalledWith({
        leftoverIds: ['lft_mcafee_dir01'],
        dryRun: false,
      });
      expect(screen.getByText(/1 file\(s\) were in use by another program and safely skipped/i)).toBeInTheDocument();
    });

    // Close LeftoverReviewModal and verify both apps were logged in Uninstall History
    fireEvent.click(screen.getByRole('button', { name: /Keep Files & Close/i }));
    fireEvent.click(screen.getByRole('button', { name: /Uninstall History \(2\)/i }));

    const historyPanel = screen.getByLabelText('Uninstall history');
    expect(within(historyPanel).getByText('McAfee LiveSafe')).toBeInTheDocument();
    expect(within(historyPanel).getByText('Microsoft News')).toBeInTheDocument();
    expect(within(historyPanel).getByText(/17 leftover file\(s\) cleaned/i)).toBeInTheDocument();
  });

  it('honestly blocks live uninstalls in browser preview mode', async () => {
    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByText(/Browser preview mode: showing sample installed apps/i)).toBeInTheDocument();
    });

    // Explicitly click an app first (none is pre-selected by default)
    fireEvent.click(screen.getByText('McAfee LiveSafe'));
    fireEvent.click(screen.getByRole('button', { name: /Uninstall McAfee LiveSafe/i }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Browser Preview Mode:/i)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: /Uninstall 1 App/i }));
    await waitFor(() => {
      expect(within(dialog).getByText(/Uninstall blocked in browser preview mode/i)).toBeInTheDocument();
    });
  });
});
