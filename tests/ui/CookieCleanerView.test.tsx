/**
 * @fileoverview UI interaction tests for Section 05 (Browser Cookie Cleaner):
 *   - Renders detected browsers, profiles, running/closed status badges, and KPIs
 *   - Keeps checkboxes unchecked by default so active sessions aren't wiped by mistake
 *   - Supports "Select Closed Browsers", per-profile details expansion, dry-run
 *     preview, sign-out confirmation dialog, and confirmed live cleanup
 *   - Honestly surfaces running-browser and locked-file outcomes in the banner
 *   - Handles web preview mode safely (blocking real file deletion)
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
  scannedAt: '2026-12-16T15:50:00.000Z',
  status: 'ok',
  browsers: [
    {
      browserId: 'chrome',
      browserName: 'Google Chrome',
      engine: 'chromium',
      profileCount: 1,
      totalBytes: 512 * 1024,
      totalFiles: 2,
      isRunning: true,
      runningProcesses: ['chrome.exe'],
    },
    {
      browserId: 'firefox',
      browserName: 'Mozilla Firefox',
      engine: 'firefox',
      profileCount: 1,
      totalBytes: 256 * 1024,
      totalFiles: 2,
      isRunning: false,
      runningProcesses: [],
    },
  ],
  targets: [
    {
      id: 'ck_aaaaaaaaaaaa',
      browserId: 'chrome',
      browserName: 'Google Chrome',
      engine: 'chromium',
      profileFolder: 'Default',
      profileName: 'Personal',
      sizeBytes: 512 * 1024,
      fileCount: 2,
      isBrowserRunning: true,
      runningProcesses: ['chrome.exe'],
      displayPaths: [
        'C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Network\\Cookies',
      ],
      safetyNote:
        'Close Google Chrome before clearing cookies. Clearing cookies will sign you out of websites in this profile.',
    },
    {
      id: 'ck_bbbbbbbbbbbb',
      browserId: 'firefox',
      browserName: 'Mozilla Firefox',
      engine: 'firefox',
      profileFolder: 'abc123.default-release',
      profileName: 'Main Firefox',
      sizeBytes: 256 * 1024,
      fileCount: 2,
      isBrowserRunning: false,
      runningProcesses: [],
      displayPaths: [
        'C:\\Users\\Alice\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\abc123.default-release\\cookies.sqlite',
      ],
      safetyNote:
        'Clearing cookies will sign you out of websites in Mozilla Firefox (Main Firefox). Saved passwords and bookmarks are not touched.',
    },
  ],
  totalReclaimableBytes: 768 * 1024,
  totalFiles: 4,
  runningBrowsers: ['chrome'],
  warnings: ['Google Chrome is currently running. Close it before clearing cookies.'],
  scanStats: {
    durationMs: 35,
    browsersChecked: 7,
    browsersDetected: 2,
    profilesDetected: 2,
    filesFound: 4,
    skippedEntries: 0,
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

describe('CookieCleanerView (Section 05 UI)', () => {
  beforeEach(() => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('renders browsers, keeps checkboxes unchecked by default, previews dry run, and confirms live cleanup', async () => {
    const scanBrowserCookies = vi.fn().mockResolvedValue(LIVE_SCAN_PAYLOAD);
    const cleanBrowserCookies = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        dryRun: true,
        totalBytesFreed: 256 * 1024,
        totalFilesRemoved: 2,
        totalSkippedLocked: 0,
        totalSkippedRunning: 0,
        outcomes: [
          {
            targetId: 'ck_bbbbbbbbbbbb',
            browserId: 'firefox',
            browserName: 'Mozilla Firefox',
            profileName: 'Main Firefox',
            status: 'done',
            bytesFreed: 256 * 1024,
            filesRemoved: 2,
            skippedLocked: 0,
            skippedRunning: false,
            message: 'Preview: 2 cookie file(s) ready to remove.',
          },
        ],
        logs: ['Mozilla Firefox (Main Firefox): Preview: 2 cookie file(s) ready to remove.'],
      })
      .mockResolvedValueOnce({
        success: true,
        dryRun: false,
        totalBytesFreed: 256 * 1024,
        totalFilesRemoved: 2,
        totalSkippedLocked: 0,
        totalSkippedRunning: 0,
        outcomes: [
          {
            targetId: 'ck_bbbbbbbbbbbb',
            browserId: 'firefox',
            browserName: 'Mozilla Firefox',
            profileName: 'Main Firefox',
            status: 'done',
            bytesFreed: 256 * 1024,
            filesRemoved: 2,
            skippedLocked: 0,
            skippedRunning: false,
            message: 'Cleared 2 cookie file(s).',
          },
        ],
        logs: ['Mozilla Firefox (Main Firefox): Cleared 2 cookie file(s).'],
      });

    window.electronAPI = createMockElectronApi({
      scanBrowserCookies,
      cleanBrowserCookies,
    });

    render(<CookieCleanerHarness />);

    await waitFor(() => {
      expect(screen.getByText('Google Chrome')).toBeInTheDocument();
      expect(screen.getByText('Mozilla Firefox')).toBeInTheDocument();
    });

    // Running vs closed status indicators
    expect(screen.getByText(/Running — close to clear/i)).toBeInTheDocument();
    expect(screen.getByText(/Closed — ready/i)).toBeInTheDocument();

    // Checkboxes default to unchecked so users don't accidentally sign out
    const chromeBox = screen.getByRole('checkbox', {
      name: /Select Google Chrome \(Personal\) cookies/i,
    });
    const firefoxBox = screen.getByRole('checkbox', {
      name: /Select Mozilla Firefox \(Main Firefox\) cookies/i,
    });
    expect(chromeBox).not.toBeChecked();
    expect(firefoxBox).not.toBeChecked();

    // "Select Closed Browsers" selects Firefox only
    fireEvent.click(screen.getByRole('button', { name: /Select Closed Browsers/i }));
    expect(firefoxBox).toBeChecked();
    expect(chromeBox).not.toBeChecked();

    // Expand details to inspect display-only cookie path
    const detailsButtons = screen.getAllByRole('button', { name: /Details/i });
    fireEvent.click(detailsButtons[1]);
    expect(screen.getByText(/cookies\.sqlite/i)).toBeInTheDocument();

    // Preview dry run
    fireEvent.click(screen.getByRole('button', { name: /Preview Cleanup/i }));
    await waitFor(() => {
      expect(cleanBrowserCookies).toHaveBeenCalledWith({
        targetIds: ['ck_bbbbbbbbbbbb'],
        dryRun: true,
      });
      expect(screen.getByText(/Preview complete:/i)).toBeInTheDocument();
    });

    // Open confirmation dialog and verify explicit sign-out warning
    fireEvent.click(screen.getByRole('button', { name: /Clear Selected Cookies/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/You will be signed out of websites:/i)).toBeInTheDocument();
    expect(screen.getByText(/Passwords & bookmarks are untouched:/i)).toBeInTheDocument();

    // Confirm live cleanup
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Clear Cookies/i }));
    await waitFor(() => {
      expect(cleanBrowserCookies).toHaveBeenLastCalledWith({
        targetIds: ['ck_bbbbbbbbbbbb'],
        dryRun: false,
      });
      expect(screen.getByText(/Cookies cleared: freed/i)).toBeInTheDocument();
    });

    // Auto-rescans after live deletion
    expect(scanBrowserCookies).toHaveBeenCalledTimes(2);
  });

  it('disables live confirmation button cleanly in web preview mode', async () => {
    render(<CookieCleanerHarness />);

    await waitFor(() => {
      expect(screen.getByText('Microsoft Edge')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Select Closed Browsers/i }));
    fireEvent.click(screen.getByRole('button', { name: /Clear Selected Cookies/i }));

    expect(screen.getByText(/web preview mode/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Confirm & Clear Cookies/i })).toBeDisabled();
  });

  it('renders an honest empty state when no cookie databases exist', async () => {
    window.electronAPI = createMockElectronApi({
      scanBrowserCookies: vi.fn().mockResolvedValue({
        scannedAt: '2026-12-16T15:50:00.000Z',
        status: 'ok',
        browsers: [],
        targets: [],
        totalReclaimableBytes: 0,
        totalFiles: 0,
        runningBrowsers: [],
        warnings: [],
      }),
    });

    render(<CookieCleanerHarness />);

    await waitFor(() => {
      expect(screen.getByText(/No browser cookie databases found/i)).toBeInTheDocument();
    });
  });
});
