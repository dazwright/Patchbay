/**
 * @fileoverview UI interaction tests for Section 05 (Site & Tracking Cookie Cleaner):
 *   - Displays individual site domains, tracker badges, multi-year age labels,
 *     and scanned browser status chips
 *   - Filters by Ad & Trackers / Old 1+ Year and searches by domain or cookie name
 *   - Supports "Select All Trackers", inline cookie inspection, dry-run preview,
 *     confirmation modal (with safe-for-logins vs sign-out messaging & mode toggle),
 *     and confirmed surgical live cleanup
 *   - Disables live confirmation button safely in web preview mode
 */

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CookieCleanerView } from '../../src/features/cookies/CookieCleanerView';
import { useCookieCleaner } from '../../src/hooks/useCookieCleaner';
import type { SystemSpecs } from '../../src/types/driver';
import type { CookieScanPayload } from '../../src/types/cookies';
import { createMockElectronApi } from '../helpers/mockElectronApi';

const MOCK_SPECS: SystemSpecs = {
  osName: 'Windows 11 Pro',
  osBuild: 'Windows 11 Pro (Build 26100)',
  cpuName: 'AMD Ryzen 7 9800X3D',
  cpuCores: 8,
  busClockMhz: '100 MHz',
  systemMemory: '32 GB',
  gpuName: 'NVIDIA GeForce RTX 4080',
  motherboard: 'ASUS ROG STRIX X870E',
  biosVersion: '1.04',
  lastScanDate: '2026-12-16T15:50:00.000Z',
  hardwareProbedViaBrowser: false,
};

const LIVE_SCAN_PAYLOAD: CookieScanPayload = {
  scannedAt: '2026-12-16T16:20:00.000Z',
  status: 'ok',
  profiles: [
    {
      browserId: 'edge',
      browserName: 'Microsoft Edge',
      engine: 'chromium',
      profileFolder: 'Default',
      profileName: 'Profile 1',
      siteCount: 2,
      cookieCount: 8,
      trackerSiteCount: 1,
      staleSiteCount: 1,
      dbSizeBytes: 256 * 1024,
      isRunning: false,
      runningProcesses: [],
      isLockedForRead: false,
      displayDbPath: 'C:\\Users\\Alice\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Network\\Cookies',
    },
  ],
  sites: [
    {
      id: 'cks_aaaaaaaaaaaa',
      domain: 'doubleclick.net',
      hostKeys: ['.doubleclick.net'],
      browserId: 'edge',
      browserName: 'Microsoft Edge',
      engine: 'chromium',
      profileFolder: 'Default',
      profileName: 'Profile 1',
      cookieCount: 5,
      trackerCookieCount: 5,
      persistentCount: 5,
      category: 'tracker',
      isKnownTrackerDomain: true,
      trackerLabel: 'Google DoubleClick ad network',
      isStale: true,
      oldestCookieAgeDays: 1120,
      daysSinceLastAccess: 420,
      oldestCreatedAt: '2023-11-22T00:00:00.000Z',
      lastAccessedAt: '2025-10-22T00:00:00.000Z',
      isBrowserRunning: false,
      sampleCookies: [
        {
          name: 'IDE',
          hostKey: '.doubleclick.net',
          createdAt: '2023-11-22T00:00:00.000Z',
          isPersistent: true,
          isTracker: true,
          trackerReason: 'DoubleClick advertising ID',
        },
      ],
    },
    {
      id: 'cks_bbbbbbbbbbbb',
      domain: 'github.com',
      hostKeys: ['.github.com'],
      browserId: 'edge',
      browserName: 'Microsoft Edge',
      engine: 'chromium',
      profileFolder: 'Default',
      profileName: 'Profile 1',
      cookieCount: 3,
      trackerCookieCount: 0,
      persistentCount: 2,
      category: 'site',
      isKnownTrackerDomain: false,
      isStale: false,
      oldestCookieAgeDays: 45,
      daysSinceLastAccess: 1,
      oldestCreatedAt: '2026-11-01T00:00:00.000Z',
      lastAccessedAt: '2026-12-15T00:00:00.000Z',
      isBrowserRunning: false,
      sampleCookies: [
        {
          name: 'logged_in',
          hostKey: '.github.com',
          createdAt: '2026-11-01T00:00:00.000Z',
          isPersistent: true,
          isTracker: false,
        },
      ],
    },
  ],
  totalSites: 2,
  totalCookies: 8,
  trackerSiteCount: 1,
  staleSiteCount: 1,
  runningBrowsers: [],
  warnings: [],
  scanStats: {
    durationMs: 28,
    browsersChecked: 7,
    profilesDetected: 1,
    profilesRead: 1,
    profilesLocked: 0,
    totalSites: 2,
    totalCookies: 8,
    trackerSites: 1,
    staleSites: 1,
  },
};

function CookieCleanerHarness({ onJumpToUpdates = () => {} }: { onJumpToUpdates?: () => void }) {
  const controller = useCookieCleaner({ autoScan: true });
  return (
    <CookieCleanerView
      controller={controller}
      specs={MOCK_SPECS}
      onJumpToUpdates={onJumpToUpdates}
    />
  );
}

describe('CookieCleanerView (Section 05 Per-Site UI)', () => {
  beforeEach(() => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('lists individual sites, supports Select All Trackers, inspects cookies, previews dry run, and removes trackers surgically', async () => {
    const scanBrowserCookies = vi.fn().mockResolvedValue(LIVE_SCAN_PAYLOAD);
    const cleanBrowserCookies = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        dryRun: true,
        mode: 'all',
        totalSitesCleaned: 1,
        totalCookiesRemoved: 5,
        totalSkippedRunning: 0,
        totalSkippedLocked: 0,
        outcomes: [
          {
            browserId: 'edge',
            browserName: 'Microsoft Edge',
            profileName: 'Profile 1',
            status: 'done',
            sitesTargeted: 1,
            sitesCleaned: 1,
            cookiesRemoved: 5,
            skippedRunningSites: 0,
            skippedLockedSites: 0,
            message: 'Preview: 5 cookie(s) across 1 site(s) ready to remove.',
          },
        ],
        logs: ['Microsoft Edge (Profile 1): Preview: 5 cookie(s) across 1 site(s) ready to remove.'],
      })
      .mockResolvedValueOnce({
        success: true,
        dryRun: false,
        mode: 'all',
        totalSitesCleaned: 1,
        totalCookiesRemoved: 5,
        totalSkippedRunning: 0,
        totalSkippedLocked: 0,
        outcomes: [
          {
            browserId: 'edge',
            browserName: 'Microsoft Edge',
            profileName: 'Profile 1',
            status: 'done',
            sitesTargeted: 1,
            sitesCleaned: 1,
            cookiesRemoved: 5,
            skippedRunningSites: 0,
            skippedLockedSites: 0,
            message: 'Removed 5 cookie(s) across 1 site(s).',
          },
        ],
        logs: ['Microsoft Edge (Profile 1): Removed 5 cookie(s) across 1 site(s).'],
      });

    window.electronAPI = createMockElectronApi({
      scanBrowserCookies,
      cleanBrowserCookies,
    });

    render(<CookieCleanerHarness />);

    await waitFor(() => {
      expect(screen.getByText('doubleclick.net')).toBeInTheDocument();
      expect(screen.getByText('github.com')).toBeInTheDocument();
    });

    expect(screen.getByText('Google DoubleClick ad network')).toBeInTheDocument();

    // Filter to Ad & Trackers hides github.com
    fireEvent.click(screen.getByRole('button', { name: /Ad & Trackers/i }));
    expect(screen.getByText('doubleclick.net')).toBeInTheDocument();
    expect(screen.queryByText('github.com')).not.toBeInTheDocument();

    // Expand individual cookies for doubleclick.net
    fireEvent.click(screen.getByRole('button', { name: /^Cookies$/i }));
    expect(screen.getByText('IDE')).toBeInTheDocument();
    expect(screen.getByText(/DoubleClick advertising ID/i)).toBeInTheDocument();

    // Click "Select All Trackers"
    fireEvent.click(screen.getByRole('button', { name: /Select All Trackers/i }));
    const dcCheckbox = screen.getByRole('checkbox', {
      name: /Select doubleclick\.net cookies/i,
    });
    expect(dcCheckbox).toBeChecked();

    // Preview Removal (dry run)
    fireEvent.click(screen.getByRole('button', { name: /Preview Removal/i }));
    await waitFor(() => {
      expect(cleanBrowserCookies).toHaveBeenCalledWith({
        siteIds: ['cks_aaaaaaaaaaaa'],
        mode: 'all',
        dryRun: true,
      });
      expect(screen.getByText(/Preview complete:/i)).toBeInTheDocument();
    });

    // Open confirmation dialog and verify safe-for-logins callout (tracker-only selection)
    fireEvent.click(screen.getByRole('button', { name: /Remove Selected Cookies/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/Safe for your logins:/i)).toBeInTheDocument();

    // Confirm surgical removal
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Remove 5 Cookies/i }));
    await waitFor(() => {
      expect(cleanBrowserCookies).toHaveBeenLastCalledWith({
        siteIds: ['cks_aaaaaaaaaaaa'],
        mode: 'all',
        dryRun: false,
      });
      expect(screen.getByText(/Cleanup finished: removed/i)).toBeInTheDocument();
    });

    expect(scanBrowserCookies).toHaveBeenCalledTimes(2);
  });

  it('disables live confirmation button cleanly in web preview mode', async () => {
    render(<CookieCleanerHarness />);

    await waitFor(() => {
      expect(screen.getByText('doubleclick.net')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Select All Trackers/i }));
    fireEvent.click(screen.getByRole('button', { name: /Remove Selected Cookies/i }));

    expect(screen.getByText(/web preview mode/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Confirm & Remove/i })).toBeDisabled();
  });

  it('toggles all visible site checkboxes via the Select all column header checkbox', async () => {
    window.electronAPI = createMockElectronApi({
      scanBrowserCookies: vi.fn().mockResolvedValue(LIVE_SCAN_PAYLOAD),
    });

    render(<CookieCleanerHarness />);

    await waitFor(() => {
      expect(screen.getByText('doubleclick.net')).toBeInTheDocument();
      expect(screen.getByText('github.com')).toBeInTheDocument();
    });

    const selectAllBox = screen.getByRole('checkbox', { name: /Select all visible sites/i });
    const dcBox = screen.getByRole('checkbox', { name: /Select doubleclick\.net cookies/i });
    const ghBox = screen.getByRole('checkbox', { name: /Select github\.com cookies/i });

    expect(selectAllBox).not.toBeChecked();

    // Select all visible sites
    fireEvent.click(selectAllBox);
    expect(selectAllBox).toBeChecked();
    expect(dcBox).toBeChecked();
    expect(ghBox).toBeChecked();

    // Unchecking one site leaves Select all unchecked (indeterminate)
    fireEvent.click(ghBox);
    expect(selectAllBox).not.toBeChecked();
    expect((selectAllBox as HTMLInputElement).indeterminate).toBe(true);

    // Clicking Select all again selects all, then clicking once more deselects all
    fireEvent.click(selectAllBox);
    expect(selectAllBox).toBeChecked();
    expect(ghBox).toBeChecked();

    fireEvent.click(selectAllBox);
    expect(selectAllBox).not.toBeChecked();
    expect(dcBox).not.toBeChecked();
    expect(ghBox).not.toBeChecked();
  });

  it('renders an honest locked-browser empty state when running browsers block SQLite reads', async () => {
    window.electronAPI = createMockElectronApi({
      scanBrowserCookies: vi.fn().mockResolvedValue({
        scannedAt: '2026-12-16T16:20:00.000Z',
        status: 'partial',
        profiles: [
          {
            browserId: 'chrome',
            browserName: 'Google Chrome',
            engine: 'chromium',
            profileFolder: 'Default',
            profileName: 'Personal',
            siteCount: 0,
            cookieCount: 0,
            trackerSiteCount: 0,
            staleSiteCount: 0,
            dbSizeBytes: 512 * 1024,
            isRunning: true,
            runningProcesses: ['chrome.exe'],
            isLockedForRead: true,
            readError: 'Cookie database is locked while this browser is running.',
            displayDbPath: 'C:\\Users\\Alice\\Cookies',
          },
        ],
        sites: [],
        totalSites: 0,
        totalCookies: 0,
        trackerSiteCount: 0,
        staleSiteCount: 0,
        runningBrowsers: ['chrome'],
        warnings: ['Google Chrome locks its cookie database while running.'],
      }),
    });

    render(<CookieCleanerHarness />);

    await waitFor(() => {
      expect(screen.getByText(/No readable site cookies found/i)).toBeInTheDocument();
      expect(screen.getByText(/Locked — close to scan/i)).toBeInTheDocument();
    });
  });
});
