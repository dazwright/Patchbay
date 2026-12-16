/**
 * @fileoverview React UI tests for Section 02 (`DriverHealthView` + `useDriverHealth`).
 *
 * Uses `createMockElectronApi` so all tests run deterministically offline without
 * booting Electron or touching Windows Event Logs.
 */

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DriverHealthView } from '../../src/features/health/DriverHealthView';
import { useDriverHealth } from '../../src/hooks/useDriverHealth';
import { createMockElectronApi } from '../helpers/mockElectronApi';
import type { DriverItem, SystemSpecs } from '../../src/types/driver';
import type { DriverHealthScanPayload } from '../../src/types/health';

const sampleSpecs: SystemSpecs = {
  osName: 'Windows 11 Pro 64-bit',
  osBuild: 'Windows 11 Build 26100',
  cpuName: 'AMD Ryzen 7 7800X3D',
  cpuCores: 16,
  busClockMhz: '100.0 MHz',
  systemMemory: '32 GB DDR5',
  gpuName: 'NVIDIA GeForce RTX 4080',
  motherboard: 'AM5 X670E',
  biosVersion: 'UEFI 1.2.0',
  lastScanDate: '12:00:00',
  hardwareProbedViaBrowser: false,
};

const sampleDrivers: DriverItem[] = [
  {
    id: 'drv-gpu-4080',
    name: 'NVIDIA GeForce RTX 4080',
    busLane: 'PCIe x16',
    category: 'display',
    manufacturer: 'NVIDIA',
    hardwareId: 'PCI\\VEN_10DE&DEV_2704&SUBSYS_40701458&REV_A1',
    infFile: 'oem42.inf',
    sha256: 'CAT:demo',
    installedVersion: '32.0.15.6603',
    shortInstalledVersion: '566.03',
    installedDate: '2026-10-01',
    latestVersion: '32.0.15.6636',
    shortLatestVersion: '566.36',
    latestDate: '2026-12-01',
    severity: 'recommended',
    staged: false,
    whqlCertified: true,
    fileSize: '612 MB',
    releaseType: 'WHQL Certified',
    releaseNotes: [],
    downloadUrl: '',
    microsoftCatalogUrl: '',
  },
];

const richHealthPayload: DriverHealthScanPayload = {
  scannedAt: '2026-12-12T12:00:00.000Z',
  lookbackDays: 30,
  status: 'partial',
  warnings: ['Access denied reading C:\\Windows\\Minidump during non-elevated scan.'],
  summary: {
    stabilityScore: 64,
    status: 'critical',
    faultingDeviceCount: 1,
    crashEventCount: 2,
    tdrResetCount: 1,
    minidumpCount: 1,
    scoreDeductions: [
      { reason: '1 critical Plug-and-Play device fault', points: 15 },
      { reason: '1 BSOD BugCheck / crash minidump', points: 15 },
      { reason: '1 Display TDR driver reset', points: 6 },
    ],
  },
  faultingDevices: [
    {
      deviceId: 'PCI\\VEN_10DE&DEV_2704&SUBSYS_40701458&REV_A1\\4&1A2B3C&0&0008',
      name: 'NVIDIA GeForce RTX 4080',
      pnpClass: 'Display',
      manufacturer: 'NVIDIA',
      service: 'nvlddmkm',
      infName: 'oem42.inf',
      status: 'Error',
      errorCode: 43,
      errorSummary: 'Windows has stopped this device because it has reported problems (Code 43).',
      remediationHint: 'Restart the device or perform a clean WHQL driver reinstall.',
      severity: 'critical',
    },
  ],
  crashEvents: [
    {
      id: 'display_tdr-4101-1',
      timestamp: '2026-12-11T10:00:00.000Z',
      source: 'display_tdr',
      provider: 'Display',
      eventId: 4101,
      level: 'warning',
      driverHint: 'nvlddmkm.sys',
      summary: 'Display driver nvlddmkm.sys stopped responding and recovered (TDR reset).',
      rawMessage: 'Display driver nvlddmkm stopped responding and has successfully recovered.',
    },
    {
      id: 'bugcheck-1001-2',
      timestamp: '2026-12-10T09:00:00.000Z',
      source: 'bugcheck',
      provider: 'Microsoft-Windows-WER-SystemErrorReporting',
      eventId: 1001,
      level: 'critical',
      driverHint: 'nvlddmkm.sys',
      summary: 'System rebooted after a kernel BugCheck (0x00000116).',
      rawMessage: 'The computer has rebooted from a bugcheck. The bugcheck was: 0x00000116.',
    },
  ],
  minidumps: [
    {
      fileName: '121026-11421-01.dmp',
      fullPath: 'C:\\Windows\\Minidump\\121026-11421-01.dmp',
      timestamp: '2026-12-10T09:01:00.000Z',
      sizeBytes: 2_097_152,
    },
  ],
};

function Harness({
  onJumpToUpdates = () => {},
  onJumpToDriver = () => {},
}: {
  onJumpToUpdates?: () => void;
  onJumpToDriver?: (id: string) => void;
}) {
  const controller = useDriverHealth(sampleDrivers);
  return (
    <DriverHealthView
      controller={controller}
      specs={sampleSpecs}
      driverCount={sampleDrivers.length}
      drivers={sampleDrivers}
      onJumpToUpdates={onJumpToUpdates}
      onJumpToDriver={onJumpToDriver}
    />
  );
}

describe('DriverHealthView (Section 02 UI)', () => {
  beforeEach(() => {
    localStorage.clear();
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('renders stability score, warnings, faults, crash events, minidumps, and Section 01 cross-links', async () => {
    const scanDriverHealth = vi.fn().mockResolvedValue(richHealthPayload);
    const onJumpToDriver = vi.fn();

    window.electronAPI = createMockElectronApi({ scanDriverHealth });
    render(<Harness onJumpToDriver={onJumpToDriver} />);

    // Waits for initial auto-scan to populate telemetry
    await waitFor(() => {
      expect(screen.getByText('64')).toBeInTheDocument();
    });

    expect(screen.getByText('Critical')).toBeInTheDocument();
    expect(screen.getByText(/Access denied reading C:\\Windows\\Minidump/i)).toBeInTheDocument();
    expect(screen.getByText('Code 43')).toBeInTheDocument();
    expect(screen.getByText('oem42.inf')).toBeInTheDocument();
    expect(screen.getAllByText('-15 pts', { exact: false })).toHaveLength(2);
    expect(screen.getByText('-6 pts', { exact: false })).toBeInTheDocument();

    // Cross-link into Drivers tab
    fireEvent.click(screen.getByRole('button', { name: /View Driver/i }));
    expect(onJumpToDriver).toHaveBeenCalledWith('drv-gpu-4080');

    // Switch to Recent Crashes tab & expand raw message
    fireEvent.click(screen.getByRole('tab', { name: /Recent Crashes/i }));
    expect(screen.getByText(/Graphics Freeze · Event 4101/i)).toBeInTheDocument();
    expect(screen.getByText(/Blue Screen · Event 1001/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Graphics Freeze \(1\)/i }));
    expect(screen.queryByText(/Blue Screen · Event 1001/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByText(/Display driver nvlddmkm\.sys stopped responding/i));
    expect(
      screen.getByText(/Display driver nvlddmkm stopped responding and has successfully recovered\./i)
    ).toBeInTheDocument();

    // Switch to Blue Screen Reports tab
    fireEvent.click(screen.getByRole('tab', { name: /Blue Screen Reports/i }));
    expect(screen.getByText('121026-11421-01.dmp')).toBeInTheDocument();
    expect(screen.getByText('2.00 MB')).toBeInTheDocument();
  });

  it('triggers lookback window rescans and UAC PnP device restart with honest feedback', async () => {
    const scanDriverHealth = vi.fn().mockResolvedValue(richHealthPayload);
    const restartPnpDevice = vi.fn().mockResolvedValue({
      success: false,
      deviceId: richHealthPayload.faultingDevices[0].deviceId,
      canceledByUser: true,
      message: 'Windows administrator permission was canceled, so the device was not restarted.',
      error: 'UAC_CANCELED',
    });

    window.electronAPI = createMockElectronApi({ scanDriverHealth, restartPnpDevice });
    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByText('Code 43')).toBeInTheDocument();
    });

    // Switch lookback window to 7 days
    fireEvent.click(screen.getByRole('button', { name: '7 days' }));
    await waitFor(() => {
      expect(scanDriverHealth).toHaveBeenCalledWith({ lookbackDays: 7 });
    });

    // Trigger UAC restart & verify honest cancellation banner
    fireEvent.click(screen.getByRole('button', { name: /Restart Device/i }));
    await waitFor(() => {
      expect(restartPnpDevice).toHaveBeenCalledWith(richHealthPayload.faultingDevices[0].deviceId);
      expect(
        screen.getByText(/Windows administrator permission was canceled/i)
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Dismiss device restart status/i }));
    expect(
      screen.queryByText(/Windows administrator permission was canceled/i)
    ).not.toBeInTheDocument();
  });

  it('displays What To Do Next action plan and groups repeating crashes by cause', async () => {
    const repeatedCrashPayload: DriverHealthScanPayload = {
      scannedAt: '2026-12-12T12:00:00.000Z',
      lookbackDays: 30,
      status: 'ok',
      warnings: [],
      summary: {
        stabilityScore: 82,
        status: 'degraded',
        faultingDeviceCount: 0,
        crashEventCount: 3,
        tdrResetCount: 3,
        minidumpCount: 0,
        scoreDeductions: [{ reason: '3 graphics freezes and recoveries', points: 18 }],
      },
      faultingDevices: [],
      crashEvents: [
        {
          id: 'tdr-1',
          timestamp: '2026-12-12T11:00:00.000Z',
          source: 'display_tdr',
          provider: 'Display',
          eventId: 4101,
          level: 'warning',
          driverHint: 'nvlddmkm.sys',
          summary: 'Graphics driver nvlddmkm.sys froze briefly and recovered.',
          rawMessage: 'Display driver nvlddmkm stopped responding.',
        },
        {
          id: 'tdr-2',
          timestamp: '2026-12-11T11:00:00.000Z',
          source: 'display_tdr',
          provider: 'Display',
          eventId: 4101,
          level: 'warning',
          driverHint: 'nvlddmkm.sys',
          summary: 'Graphics driver nvlddmkm.sys froze briefly and recovered.',
          rawMessage: 'Display driver nvlddmkm stopped responding.',
        },
        {
          id: 'tdr-3',
          timestamp: '2026-12-10T11:00:00.000Z',
          source: 'display_tdr',
          provider: 'Display',
          eventId: 4101,
          level: 'warning',
          driverHint: 'nvlddmkm.sys',
          summary: 'Graphics driver nvlddmkm.sys froze briefly and recovered.',
          rawMessage: 'Display driver nvlddmkm stopped responding.',
        },
      ],
      minidumps: [],
    };

    const scanDriverHealth = vi.fn().mockResolvedValue(repeatedCrashPayload);
    const onJumpToDriver = vi.fn();
    window.electronAPI = createMockElectronApi({ scanDriverHealth });
    render(<Harness onJumpToDriver={onJumpToDriver} />);

    await waitFor(() => {
      expect(screen.getByText('What To Do Next')).toBeInTheDocument();
    });

    // Shows plain-English grouped action card with direct update button
    expect(screen.getByText(/Graphics driver froze 3 times/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Update NVIDIA GeForce RTX 4080/i }));
    expect(onJumpToDriver).toHaveBeenCalledWith('drv-gpu-4080');

    // Automatically focused Recent Crashes in Grouped mode showing 3× badge
    await waitFor(() => {
      expect(screen.getByText('3×')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Grouped \(1\)/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // Clicking "See 3 Events" jumps to timeline view filtered to that culprit
    fireEvent.click(screen.getByRole('button', { name: /See 3 Events/i }));
    expect(screen.getByRole('button', { name: /Timeline \(3\)/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('lets the user Ignore & Accept benign drivers (dam / WudfRd) and Restore them anytime', async () => {
    const benignPayload: DriverHealthScanPayload = {
      scannedAt: '2026-12-12T12:00:00.000Z',
      lookbackDays: 30,
      status: 'ok',
      warnings: [],
      summary: {
        stabilityScore: 96,
        status: 'degraded',
        faultingDeviceCount: 0,
        crashEventCount: 1,
        tdrResetCount: 0,
        minidumpCount: 0,
        scoreDeductions: [{ reason: '1 driver failed to start', points: 4 }],
      },
      faultingDevices: [],
      crashEvents: [
        {
          id: 'scm-7026-dam',
          timestamp: '2026-12-12T08:00:00.000Z',
          source: 'service_control_manager',
          provider: 'Service Control Manager',
          eventId: 7026,
          level: 'error',
          driverHint: 'dam',
          summary: 'A driver service failed to start.',
          rawMessage: 'The following boot-start or system-start driver(s) did not load:\n dam',
        },
      ],
      minidumps: [],
    };

    window.electronAPI = createMockElectronApi({
      scanDriverHealth: vi.fn().mockResolvedValue(benignPayload),
    });
    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByText(/Known Benign Windows Driver/i)).toBeInTheDocument();
    });
    expect(screen.getByText('96')).toBeInTheDocument();

    // Ignore & Accept removes dam from active actions and restores score to 100
    fireEvent.click(screen.getByRole('button', { name: /Ignore & Accept/i }));
    await waitFor(() => {
      expect(screen.getByText('100')).toBeInTheDocument();
    });
    expect(screen.getByText(/No Action Needed — Your PC Looks Stable/i)).toBeInTheDocument();
    expect(screen.getByText(/accepted driver ignored/i)).toBeInTheDocument();

    // Restore All brings dam back cleanly
    fireEvent.click(screen.getByRole('button', { name: /Restore All/i }));
    await waitFor(() => {
      expect(screen.getByText('96')).toBeInTheDocument();
    });
  });
});
