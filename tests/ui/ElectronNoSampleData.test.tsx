/**
 * @fileoverview Regression UI tests ensuring that in Electron desktop mode:
 *   1. No fabricated/sample hardware specs or fake drivers ever render during
 *      initial scanning, after a failed scan, or when optional WMI fields are blank.
 *   2. Initial scanning shows a scanning state (never "All 0 Drivers Are Up to Date").
 *   3. Failed driver scans show an actionable error state (never "All 0 Drivers Are Up to Date").
 *   4. Unavailable PC Health scans do not show a fake "100 / 100 · Healthy" score.
 */

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from '../../src/App';
import { createMockElectronApi } from '../helpers/mockElectronApi';

const FORBIDDEN_SAMPLE_STRINGS = [
  'AMD Ryzen 7 7800X3D',
  'AM5 X670E Motherboard',
  'NVIDIA GeForce RTX 3060',
  'Samsung 990 PRO',
  'Intel Wi-Fi 6E AX210',
  'Realtek 2.5Gb Ethernet Network',
  'BIOS 1.2.0.2',
  'Games & Media',
  'Acme Plotter Spooler',
];

describe('Electron desktop mode zero-sample-data & honest state guarantees', () => {
  beforeEach(() => {
    localStorage.clear();
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('never displays fabricated specs or sample drivers while initial Electron scan is running', () => {
    const neverResolvingScan = vi.fn(() => new Promise<never>(() => {}));
    const neverResolvingHealth = vi.fn(() => new Promise<never>(() => {}));
    const neverResolvingDisk = vi.fn(() => new Promise<never>(() => {}));
    const neverResolvingApps = vi.fn(() => new Promise<never>(() => {}));

    window.electronAPI = createMockElectronApi({
      scanPcDrivers: neverResolvingScan,
      scanDriverHealth: neverResolvingHealth,
      scanDiskUsage: neverResolvingDisk,
      scanInstalledApps: neverResolvingApps,
    });

    render(<App />);

    expect(screen.getByText(/Scanning Your PC Hardware/i)).toBeInTheDocument();
    expect(screen.getByText(/Detecting processor/i)).toBeInTheDocument();
    expect(screen.queryByText(/All 0 Drivers Are Up to Date/i)).not.toBeInTheDocument();

    const bodyText = document.body.textContent || '';
    for (const sample of FORBIDDEN_SAMPLE_STRINGS) {
      expect(bodyText, `Sample string "${sample}" leaked into Electron UI`).not.toContain(sample);
    }
  });

  it('shows an honest error state instead of fake hardware or "All 0 Drivers Are Up to Date" when scan fails', async () => {
    window.electronAPI = createMockElectronApi({
      scanPcDrivers: vi.fn().mockRejectedValue(new Error('WMI service unavailable')),
      scanDriverHealth: vi.fn().mockResolvedValue({
        scannedAt: '2026-12-12T12:00:00.000Z',
        lookbackDays: 30,
        status: 'unavailable',
        warnings: ["Couldn't read the System log without administrator access."],
        summary: {
          stabilityScore: 100,
          status: 'healthy',
          faultingDeviceCount: 0,
          crashEventCount: 0,
          tdrResetCount: 0,
          minidumpCount: 0,
          scoreDeductions: [],
        },
        faultingDevices: [],
        crashEvents: [],
        minidumps: [],
        error: 'Windows blocked access to hardware error and crash logs.',
      }),
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(/Driver Scan Couldn't Complete/i)).toBeInTheDocument();
    });

    expect(screen.getByText(/WMI service unavailable/i)).toBeInTheDocument();
    expect(screen.queryByText(/All 0 Drivers Are Up to Date/i)).not.toBeInTheDocument();

    const bodyText = document.body.textContent || '';
    for (const sample of FORBIDDEN_SAMPLE_STRINGS) {
      expect(bodyText, `Sample string "${sample}" leaked after failed scan`).not.toContain(sample);
    }

    // Switch to PC Health and verify unavailable scan does NOT show a fake "Healthy" / "100" score
    fireEvent.click(screen.getByRole('tab', { name: /pc health/i }));
    await waitFor(() => {
      expect(screen.getByText(/Scan Unavailable/i)).toBeInTheDocument();
    });
    expect(
      screen.getByText(/Health checks couldn't run because Windows blocked access to system logs/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/No crashes or hardware problems found/i)).not.toBeInTheDocument();
  });

  it('renders only real scanned hardware and uses honest Unknown fallbacks when optional WMI fields are empty', async () => {
    window.electronAPI = createMockElectronApi({
      scanPcDrivers: vi.fn().mockResolvedValue({
        hostname: 'TEST-RIG',
        os: 'Microsoft Windows 11 Pro',
        osBuildNumber: 26100,
        cpu: 'Custom Real CPU',
        memoryGb: 64,
        gpu: '',
        motherboard: '',
        bios: '',
        drivers: [
          {
            DeviceName: 'Custom Real Network Adapter',
            DriverVersion: '10.0.1.2',
            DriverDate: '2025-05-01',
            Manufacturer: 'RealVendor',
            HardWareID: 'PCI\\VEN_1234&DEV_5678',
            DeviceClass: 'Net',
            InfName: '',
          },
        ],
        pendingUpdates: [],
        wuaStatus: 'ok',
        catalogMatches: [],
        catalogStatus: 'ok',
      }),
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText('Custom Real CPU')).toBeInTheDocument();
    });

    expect(screen.getByText('64 GB RAM')).toBeInTheDocument();
    expect(screen.getByText('Unknown Motherboard')).toBeInTheDocument();
    expect(screen.getByText(/All 1 Drivers Are Up to Date/i)).toBeInTheDocument();

    const bodyText = document.body.textContent || '';
    for (const sample of FORBIDDEN_SAMPLE_STRINGS) {
      expect(bodyText, `Sample string "${sample}" leaked into live scan UI`).not.toContain(sample);
    }
  });
});
