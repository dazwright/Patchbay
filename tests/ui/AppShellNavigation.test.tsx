/**
 * @fileoverview UI smoke tests for the 4-section PatchBay navigation shell.
 */

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from '../../src/App';
import { createMockElectronApi } from '../helpers/mockElectronApi';

describe('PatchBay 5-section shell navigation', () => {
  beforeEach(() => {
    localStorage.clear();
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('switches cleanly between Drivers, PC Health, Disk Cleanup, Apps, and Cookies sections', () => {
    render(<App />);

    const updatesTab = screen.getByRole('tab', { name: /drivers/i });
    const healthTab = screen.getByRole('tab', { name: /pc health/i });
    const diskTab = screen.getByRole('tab', { name: /disk cleanup/i });
    const appsTab = screen.getByRole('tab', { name: /^apps/i });
    const cookiesTab = screen.getByRole('tab', { name: /cookies/i });

    expect(updatesTab).toHaveAttribute('aria-selected', 'true');
    expect(healthTab).toHaveAttribute('aria-selected', 'false');
    expect(diskTab).toHaveAttribute('aria-selected', 'false');
    expect(appsTab).toHaveAttribute('aria-selected', 'false');
    expect(cookiesTab).toHaveAttribute('aria-selected', 'false');

    fireEvent.click(healthTab);
    expect(healthTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/PC Stability & Hardware Health/i)).toBeInTheDocument();

    fireEvent.click(diskTab);
    expect(diskTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/Free Up Disk Space/i)).toBeInTheDocument();

    fireEvent.click(appsTab);
    expect(appsTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: /Installed Apps/i })).toBeInTheDocument();

    fireEvent.click(cookiesTab);
    expect(cookiesTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: /Browser Cookie Cleaner/i })).toBeInTheDocument();

    fireEvent.click(updatesTab);
    expect(updatesTab).toHaveAttribute('aria-selected', 'true');
  });

  it('lazily triggers PC Health, Disk Cleanup, Apps, and Cookies scans only on first visit in Electron mode', async () => {
    const scanPcDrivers = vi.fn().mockResolvedValue({
      hostname: 'LAZY-RIG',
      os: 'Microsoft Windows 11 Pro',
      osBuildNumber: 26100,
      cpu: 'Real Test CPU',
      memoryGb: 32,
      gpu: 'Real Test GPU',
      motherboard: 'Real Board',
      bios: '1.0',
      drivers: [],
      pendingUpdates: [],
      wuaStatus: 'ok',
      catalogMatches: [],
      catalogStatus: 'ok',
    });
    const scanDriverHealth = vi.fn().mockResolvedValue({
      scannedAt: '2026-12-13T10:00:00.000Z',
      lookbackDays: 30,
      status: 'live',
      warnings: [],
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
    });
    const scanDiskUsage = vi.fn().mockResolvedValue({
      scannedAt: '2026-12-13T10:00:00.000Z',
      status: 'live',
      warnings: [],
      volumes: [],
      categories: [],
      totalReclaimableBytes: 0,
      totalSafeReclaimableBytes: 0,
    });
    const scanInstalledApps = vi.fn().mockResolvedValue({
      scannedAt: '2026-12-13T10:00:00.000Z',
      status: 'live',
      warnings: [],
      apps: [],
      summary: {
        totalCount: 0,
        bloatwareCount: 0,
        startupCount: 0,
        totalEstimatedBytes: 0,
        bloatwareEstimatedBytes: 0,
        unusedCount: 0,
      },
    });

    const scanBrowserCookies = vi.fn().mockResolvedValue({
      scannedAt: '2026-12-16T15:50:00.000Z',
      status: 'ok',
      profiles: [],
      sites: [],
      totalSites: 0,
      totalCookies: 0,
      trackerSiteCount: 0,
      staleSiteCount: 0,
      runningBrowsers: [],
      warnings: [],
    });

    window.electronAPI = createMockElectronApi({
      scanPcDrivers,
      scanDriverHealth,
      scanDiskUsage,
      scanInstalledApps,
      scanBrowserCookies,
    });

    render(<App />);

    await waitFor(() => {
      expect(scanPcDrivers).toHaveBeenCalledTimes(1);
    });
    expect(scanDriverHealth).not.toHaveBeenCalled();
    expect(scanDiskUsage).not.toHaveBeenCalled();
    expect(scanInstalledApps).not.toHaveBeenCalled();
    expect(scanBrowserCookies).not.toHaveBeenCalled();

    // Open PC Health -> triggers health scan only
    fireEvent.click(screen.getByRole('tab', { name: /pc health/i }));
    await waitFor(() => {
      expect(scanDriverHealth).toHaveBeenCalledTimes(1);
    });
    expect(scanDiskUsage).not.toHaveBeenCalled();
    expect(scanInstalledApps).not.toHaveBeenCalled();
    expect(scanBrowserCookies).not.toHaveBeenCalled();

    // Open Disk Cleanup -> triggers disk scan only
    fireEvent.click(screen.getByRole('tab', { name: /disk cleanup/i }));
    await waitFor(() => {
      expect(scanDiskUsage).toHaveBeenCalledTimes(1);
    });
    expect(scanInstalledApps).not.toHaveBeenCalled();
    expect(scanBrowserCookies).not.toHaveBeenCalled();

    // Open Apps -> triggers apps scan only
    fireEvent.click(screen.getByRole('tab', { name: /^apps/i }));
    await waitFor(() => {
      expect(scanInstalledApps).toHaveBeenCalledTimes(1);
    });
    expect(scanBrowserCookies).not.toHaveBeenCalled();

    // Open Cookies -> triggers browser cookie scan
    fireEvent.click(screen.getByRole('tab', { name: /cookies/i }));
    await waitFor(() => {
      expect(scanBrowserCookies).toHaveBeenCalledTimes(1);
    });

    // Returning to previously opened tabs reuses cached state without extra scans
    fireEvent.click(screen.getByRole('tab', { name: /drivers/i }));
    fireEvent.click(screen.getByRole('tab', { name: /pc health/i }));
    fireEvent.click(screen.getByRole('tab', { name: /disk cleanup/i }));
    fireEvent.click(screen.getByRole('tab', { name: /^apps/i }));
    fireEvent.click(screen.getByRole('tab', { name: /cookies/i }));

    expect(scanPcDrivers).toHaveBeenCalledTimes(1);
    expect(scanDriverHealth).toHaveBeenCalledTimes(1);
    expect(scanDiskUsage).toHaveBeenCalledTimes(1);
    expect(scanInstalledApps).toHaveBeenCalledTimes(1);
    expect(scanBrowserCookies).toHaveBeenCalledTimes(1);
  });

  it('shows queued app names in the top bar and clears the queue when the Apps window is reloaded', async () => {
    render(<App />);

    const appsTab = screen.getByRole('tab', { name: /^apps/i });
    const updatesTab = screen.getByRole('tab', { name: /drivers/i });

    fireEvent.click(appsTab);
    await waitFor(() => {
      expect(screen.getByText('McAfee LiveSafe')).toBeInTheDocument();
    });
    expect(screen.getByText(/Uninstall Queue: Empty/i)).toBeInTheDocument();

    // Queue an app and verify the top bar displays its name
    fireEvent.click(screen.getByRole('checkbox', { name: /Select McAfee LiveSafe for batch uninstall/i }));
    const topQueue = screen.getByLabelText('Apps in uninstall queue');
    expect(topQueue).toHaveTextContent('Queue (1):');
    expect(topQueue).toHaveTextContent('McAfee LiveSafe');

    // Leaving Apps and reloading the Apps window clears the queue automatically
    fireEvent.click(updatesTab);
    fireEvent.click(appsTab);

    await waitFor(() => {
      expect(screen.getByText(/Uninstall Queue: Empty/i)).toBeInTheDocument();
    });
  });
});
