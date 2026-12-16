/**
 * @fileoverview React UI tests for Section 03 (`DiskCleanerView` + `useDiskCleaner`).
 *
 * Uses `createMockElectronApi` so all tests run deterministically offline without
 * booting Electron or touching the Windows filesystem.
 */

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DiskCleanerView } from '../../src/features/disk/DiskCleanerView';
import { useDiskCleaner } from '../../src/hooks/useDiskCleaner';
import { createMockElectronApi } from '../helpers/mockElectronApi';
import type { SystemSpecs } from '../../src/types/driver';
import type { DiskScanPayload, FolderUsageNode } from '../../src/types/disk';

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

const GB = 1024 ** 3;
const MB = 1024 ** 2;

const richDiskPayload: DiskScanPayload = {
  scannedAt: '2026-12-12T12:00:00.000Z',
  status: 'partial',
  warnings: ['Administrator permission is needed to inspect C:\\Windows\\Temp.'],
  volumes: [
    {
      driveLetter: 'C:',
      label: 'Windows',
      fileSystem: 'NTFS',
      mediaType: 'NVMe',
      totalBytes: 1000 * GB,
      usedBytes: 650 * GB,
      freeBytes: 350 * GB,
      isSystemDrive: true,
    },
    {
      driveLetter: 'D:',
      label: 'Projects',
      fileSystem: 'NTFS',
      mediaType: 'SSD',
      totalBytes: 500 * GB,
      usedBytes: 200 * GB,
      freeBytes: 300 * GB,
      isSystemDrive: false,
    },
  ],
  categories: [
    {
      id: 'user_temp',
      title: 'Your Temporary Files',
      description: 'Leftover temporary files created by apps you use every day.',
      riskTier: 'safe',
      requiresElevation: false,
      defaultSelected: true,
      reclaimableBytes: 400 * MB,
      itemCount: 120,
      displayPaths: ['C:\\Users\\Alice\\AppData\\Local\\Temp'],
      safetyNote: 'Safe to remove. Files currently open by running apps are automatically skipped.',
    },
    {
      id: 'stale_driver_store',
      title: 'Old Unused Driver Backups',
      description: 'Older copies of third-party drivers kept in Windows after driver updates.',
      riskTier: 'moderate',
      requiresElevation: true,
      defaultSelected: false,
      reclaimableBytes: 600 * MB,
      itemCount: 2,
      displayPaths: ['C:\\Windows\\System32\\DriverStore\\FileRepository'],
      safetyNote:
        'Only removes old driver packages not used by any device. Active drivers are protected and never force-removed.',
      items: [
        {
          id: 'oem28.inf',
          label: 'NVIDIA — nv_dispi.inf',
          detail: 'Display adapters · v32.0.15.6094 · oem28.inf',
          sizeBytes: 500 * MB,
          itemCount: 1,
          publishedInfName: 'oem28.inf',
        },
        {
          id: 'oem19.inf',
          label: 'Realtek — hdxrt.inf',
          detail: 'Sound, video and game controllers · v6.0.9582.1 · oem19.inf',
          sizeBytes: 100 * MB,
          itemCount: 1,
          publishedInfName: 'oem19.inf',
        },
      ],
    },
    {
      id: 'recycle_bin',
      title: 'Recycle Bin',
      description: 'Deleted files still sitting in your Windows Recycle Bin.',
      riskTier: 'moderate',
      requiresElevation: false,
      defaultSelected: false,
      reclaimableBytes: 200 * MB,
      itemCount: 8,
      displayPaths: ['Windows Recycle Bin'],
      safetyNote: 'Permanently removes items currently in the Recycle Bin.',
    },
  ],
  totalReclaimableBytes: 1200 * MB,
};

const sampleFolderTree: FolderUsageNode = {
  name: 'C:\\',
  path: 'C:\\',
  sizeBytes: 650 * GB,
  fileCount: 95000,
  skippedCount: 3,
  children: [
    {
      name: 'Program Files',
      path: 'C:\\Program Files',
      sizeBytes: 300 * GB,
      fileCount: 40000,
      skippedCount: 1,
    },
    {
      name: 'Users',
      path: 'C:\\Users',
      sizeBytes: 220 * GB,
      fileCount: 35000,
      skippedCount: 2,
    },
  ],
};

function Harness({ onJumpToUpdates = () => {} }: { onJumpToUpdates?: () => void }) {
  const controller = useDiskCleaner();
  return (
    <DiskCleanerView
      controller={controller}
      specs={sampleSpecs}
      onJumpToUpdates={onJumpToUpdates}
    />
  );
}

describe('DiskCleanerView (Section 03 UI)', () => {
  beforeEach(() => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('renders drives, categories, per-item driver selection, dry-run preview, and confirmed cleanup with locked-file reporting', async () => {
    const scanDiskUsage = vi.fn().mockResolvedValue(richDiskPayload);
    const runDiskCleanup = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        dryRun: true,
        totalBytesFreed: 500 * MB,
        totalItemsRemoved: 121,
        totalSkippedLocked: 0,
        outcomes: [
          {
            categoryId: 'user_temp',
            status: 'done',
            bytesFreed: 400 * MB,
            itemsRemoved: 120,
            skippedLocked: 0,
            message: 'Preview: 120 temporary file(s) ready to remove.',
          },
          {
            categoryId: 'stale_driver_store',
            status: 'done',
            bytesFreed: 100 * MB,
            itemsRemoved: 1,
            skippedLocked: 0,
            message: 'Preview: 1 old unused driver package(s) ready to remove.',
          },
        ],
        logs: ['Preview complete'],
      })
      .mockResolvedValueOnce({
        success: true,
        dryRun: false,
        totalBytesFreed: 495 * MB,
        totalItemsRemoved: 119,
        totalSkippedLocked: 2,
        outcomes: [
          {
            categoryId: 'user_temp',
            status: 'partial',
            bytesFreed: 395 * MB,
            itemsRemoved: 118,
            skippedLocked: 2,
            message: 'Removed 118 file(s); skipped 2 file(s) currently in use.',
          },
          {
            categoryId: 'stale_driver_store',
            status: 'done',
            bytesFreed: 100 * MB,
            itemsRemoved: 1,
            skippedLocked: 0,
            message: 'Removed 1 old unused driver package(s).',
          },
        ],
        logs: ['Removed old driver package oem19.inf.'],
      });

    window.electronAPI = createMockElectronApi({ scanDiskUsage, runDiskCleanup });
    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByText('C:')).toBeInTheDocument();
    });

    expect(screen.getByText('NVMe · NTFS')).toBeInTheDocument();
    expect(screen.getByText(/Administrator permission is needed to inspect C:\\Windows\\Temp/i)).toBeInTheDocument();
    expect(screen.getByText('Your Temporary Files')).toBeInTheDocument();
    expect(screen.getByText('Old Unused Driver Backups')).toBeInTheDocument();

    // Select Old Unused Driver Backups and inspect individual items
    fireEvent.click(screen.getByRole('checkbox', { name: /Select Old Unused Driver Backups/i }));
    fireEvent.click(screen.getByRole('button', { name: /Inspect 2 items & folder paths/i }));

    expect(screen.getByText('NVIDIA — nv_dispi.inf')).toBeInTheDocument();
    expect(screen.getByText('Realtek — hdxrt.inf')).toBeInTheDocument();

    // Uncheck oem28.inf so only oem19.inf is targeted
    fireEvent.click(screen.getByRole('checkbox', { name: /Include NVIDIA — nv_dispi\.inf/i }));

    // Step 1: Preview Cleanup (dryRun: true)
    fireEvent.click(screen.getByRole('button', { name: /Preview Cleanup/i }));
    await waitFor(() => {
      expect(runDiskCleanup).toHaveBeenCalledWith({
        categoryIds: ['user_temp', 'stale_driver_store'],
        specificItemIds: { stale_driver_store: ['oem19.inf'] },
        dryRun: true,
      });
    });

    expect(screen.getByText(/Preview complete/i)).toBeInTheDocument();

    // Step 2: Open confirmation modal and confirm live cleanup
    fireEvent.click(screen.getByRole('button', { name: /Clean Selected\.\.\./i }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Confirm Disk Cleanup/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/Windows administrator prompt/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/Active drivers protected/i)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: /Confirm & Free Up Space/i }));

    await waitFor(() => {
      expect(runDiskCleanup).toHaveBeenLastCalledWith({
        categoryIds: ['user_temp', 'stale_driver_store'],
        specificItemIds: { stale_driver_store: ['oem19.inf'] },
        dryRun: false,
      });
    });

    await waitFor(() => {
      expect(screen.getByText(/Cleanup finished: freed/i)).toBeInTheDocument();
      expect(screen.getByText(/files currently in use were safely skipped/i)).toBeInTheDocument();
    });

    // Post-cleanup auto-rescan fired
    expect(scanDiskUsage).toHaveBeenCalledTimes(2);
  });

  it('switches to Folder Breakdown from a drive card and drills into subfolders', async () => {
    const scanDiskUsage = vi.fn().mockResolvedValue(richDiskPayload);
    const analyzeFolderUsage = vi.fn().mockResolvedValue(sampleFolderTree);

    window.electronAPI = createMockElectronApi({ scanDiskUsage, analyzeFolderUsage });
    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByText('C:')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Inspect folders on C:/i }));

    await waitFor(() => {
      expect(analyzeFolderUsage).toHaveBeenCalledWith('C:\\', { maxDepth: 2 });
      expect(screen.getByText('Program Files')).toBeInTheDocument();
      expect(screen.getByText('Users')).toBeInTheDocument();
      expect(screen.getByText(/3 protected or shortcut folders skipped/i)).toBeInTheDocument();
    });

    // Drill into Program Files
    fireEvent.click(screen.getByRole('button', { name: /Drill into Program Files/i }));
    await waitFor(() => {
      expect(analyzeFolderUsage).toHaveBeenLastCalledWith('C:\\Program Files', { maxDepth: 2 });
    });
  });

  it('displays transparent scanStats and an explicit Partial scan banner when folder analysis hits a safety cap', async () => {
    const scanDiskUsage = vi.fn().mockResolvedValue({
      ...richDiskPayload,
      scanStats: {
        durationMs: 2400,
        foldersChecked: 12,
        filesScanned: 130,
        skippedEntries: 1,
      },
    });
    const analyzeFolderUsage = vi.fn().mockResolvedValue({
      ...sampleFolderTree,
      truncated: true,
      truncatedReason: 'entry_limit',
      durationMs: 14500,
    });

    window.electronAPI = createMockElectronApi({ scanDiskUsage, analyzeFolderUsage });
    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByText(/12 targeted folders · 130 items \(2\.4s\)/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Inspect folders on C:/i }));

    await waitFor(() => {
      expect(screen.getByText(/Partial scan:/i)).toBeInTheDocument();
      expect(screen.getByText(/1\.5 million file safety limit/i)).toBeInTheDocument();
      expect(screen.getByText('14.5s')).toBeInTheDocument();
    });
  });

  it('offers on-demand Scan Locked Folders (Admin) and inline Scan as Admin actions when folders require elevation', async () => {
    const lockedPayload: DiskScanPayload = {
      ...richDiskPayload,
      hasLockedFolders: true,
      categories: [
        ...richDiskPayload.categories,
        {
          id: 'windows_temp',
          title: 'Windows Temporary Files',
          description: 'System temporary files stored in the Windows Temp folder.',
          riskTier: 'safe',
          requiresElevation: true,
          defaultSelected: true,
          reclaimableBytes: 0,
          itemCount: 0,
          displayPaths: ['C:\\Windows\\Temp'],
          safetyNote: 'Safe to remove with administrator permission.',
          warning: 'Administrator permission is needed to inspect C:\\Windows\\Temp.',
        },
      ],
    };

    const unlockedPayload: DiskScanPayload = {
      ...richDiskPayload,
      hasLockedFolders: false,
      adminScanUsed: true,
    };

    const scanDiskUsage = vi
      .fn()
      .mockResolvedValueOnce(lockedPayload)
      .mockResolvedValueOnce(unlockedPayload);

    window.electronAPI = createMockElectronApi({ scanDiskUsage });
    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Scan Locked Folders \(Admin\)/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Scan as Admin/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Scan Locked Folders \(Admin\)/i }));

    await waitFor(() => {
      expect(scanDiskUsage).toHaveBeenLastCalledWith({ includeAdminFolders: true });
      expect(screen.getByText(/Locked system folders inspected/i)).toBeInTheDocument();
    });
  });

  it('surfaces honest UAC cancellation feedback when user declines administrator elevation', async () => {
    const scanDiskUsage = vi.fn().mockResolvedValue(richDiskPayload);
    const runDiskCleanup = vi.fn().mockResolvedValue({
      success: false,
      dryRun: false,
      canceledByUser: true,
      totalBytesFreed: 0,
      totalItemsRemoved: 0,
      totalSkippedLocked: 0,
      outcomes: [
        {
          categoryId: 'stale_driver_store',
          status: 'skipped',
          bytesFreed: 0,
          itemsRemoved: 0,
          skippedLocked: 0,
          message: 'Windows administrator permission was canceled.',
        },
      ],
      logs: ['Windows administrator permission was canceled.'],
      error: 'UAC_CANCELED',
    });

    window.electronAPI = createMockElectronApi({ scanDiskUsage, runDiskCleanup });
    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByText('Your Temporary Files')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Clean Selected\.\.\./i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Free Up Space/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/Windows administrator permission was canceled, so system folders were not changed/i)
      ).toBeInTheDocument();
    });
  });
});
