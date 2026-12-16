/**
 * @fileoverview Offline core unit & security-invariant tests for Section 3
 * (Disk Usage & Safe Cleaner):
 *   - `electron/diskCleaner.cjs`: path safety guardrails, symlink/junction
 *     rejection, protected OS/user directory blocks, strict allowlist request
 *     sanitization, drive volume & `pnputil /enum-drivers` parsers, stale driver
 *     filtering (never touching active drivers), safe dry-run & locked-file
 *     cleanup accounting, read-only folder usage analysis, elevated script
 *     invariants (no `/force`), and end-to-end mocked scan/cleanup flows.
 *   - `src/services/diskCleanerService.ts`: formatting, selection summaries,
 *     item-level request construction, and browser preview safety.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import {
  buildCleanupRequest,
  computeCleanupSelectionSummary,
  computeVolumeUsedPercent,
  formatBytes,
  getDefaultSelectedCategoryIds,
  getDefaultSelectedItemIds,
  getPreviewDiskScanPayload,
  getPreviewFolderUsage,
  runPreviewDiskCleanup,
} from '../../src/services/diskCleanerService';

const require = createRequire(import.meta.url);
const diskCleaner = require('../../electron/diskCleaner.cjs');

const MOCK_WIN_ENV: NodeJS.ProcessEnv = {
  SystemDrive: 'C:',
  SystemRoot: 'C:\\Windows',
  WINDIR: 'C:\\Windows',
  ProgramData: 'C:\\ProgramData',
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  USERPROFILE: 'C:\\Users\\Alice',
  LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
  APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming',
  TEMP: 'C:\\Users\\Alice\\AppData\\Local\\Temp',
};

describe('electron/diskCleaner.cjs path & allowlist security guardrails', () => {
  it('rejects traversal, UNC paths, null bytes, and empty strings', () => {
    expect(diskCleaner.hasUnsafePathSyntax('')).toBe(true);
    expect(diskCleaner.hasUnsafePathSyntax(null)).toBe(true);
    expect(diskCleaner.hasUnsafePathSyntax('C:\\Temp\\..\\Windows')).toBe(true);
    expect(diskCleaner.hasUnsafePathSyntax('\\\\fileserver\\share\\temp')).toBe(true);
    expect(diskCleaner.hasUnsafePathSyntax('C:\\Temp\\bad\0path')).toBe(true);
    expect(diskCleaner.hasUnsafePathSyntax('C:\\Users\\Alice\\AppData\\Local\\Temp')).toBe(false);
  });

  it('blocks protected OS and personal user directories while permitting allowlisted cache subdirs', () => {
    const blocked = [
      'C:\\',
      'C:\\Windows',
      'C:\\Windows\\System32',
      'C:\\Windows\\System32\\drivers',
      'C:\\Windows\\System32\\DriverStore\\FileRepository',
      'C:\\Windows\\SysWOW64',
      'C:\\Windows\\WinSxS',
      'C:\\Program Files',
      'C:\\Program Files\\SomeApp',
      'C:\\ProgramData',
      'C:\\Users',
      'C:\\Users\\Alice',
      'C:\\Users\\Alice\\Documents',
      'C:\\Users\\Alice\\Documents\\TaxReturns',
      'C:\\Users\\Alice\\Desktop',
      'C:\\Users\\Alice\\Downloads',
      'C:\\Users\\Alice\\Pictures',
      'C:\\Users\\Alice\\AppData\\Local',
      'C:\\Windows\\SoftwareDistribution',
    ];
    for (const p of blocked) {
      expect(diskCleaner.isProtectedPath(p, MOCK_WIN_ENV), `expected blocked: ${p}`).toBe(true);
    }

    const allowed = [
      'C:\\Users\\Alice\\AppData\\Local\\Temp',
      'C:\\Windows\\Temp',
      'C:\\Windows\\SoftwareDistribution\\Download',
      'C:\\ProgramData\\Microsoft\\Windows\\WER\\ReportArchive',
      'C:\\Users\\Alice\\AppData\\Local\\CrashDumps',
      'C:\\Users\\Alice\\AppData\\Local\\NVIDIA\\DXCache',
    ];
    for (const p of allowed) {
      expect(diskCleaner.isProtectedPath(p, MOCK_WIN_ENV), `expected allowed: ${p}`).toBe(false);
    }
  });

  it('enforces strict root containment and prevents prefix-collision escapes', () => {
    expect(diskCleaner.isPathStrictlyInsideRoot('C:\\Temp', 'C:\\Temp\\a.tmp')).toBe(true);
    expect(diskCleaner.isPathStrictlyInsideRoot('C:\\Temp', 'C:\\Temp')).toBe(false);
    expect(diskCleaner.isPathStrictlyInsideRoot('C:\\Temp', 'C:\\Temp2\\a.tmp')).toBe(false);
    expect(diskCleaner.isPathStrictlyInsideRoot('C:\\Temp', 'C:\\Windows\\System32\\cmd.exe')).toBe(
      false
    );
  });

  it('sanitizes cleanup requests strictly to allowlisted IDs and safe item identifiers', () => {
    const res = diskCleaner.sanitizeCleanupRequest({
      categoryIds: [
        'user_temp',
        'C:\\Windows\\System32',
        'stale_driver_store',
        'user_temp',
        'arbitrary_delete',
        'sdio_cache',
      ],
      specificItemIds: {
        stale_driver_store: [
          'OEM42.INF',
          'nv_dispi.inf',
          'oem12.inf & calc.exe',
          '..\\oem1.inf',
          'oem42.inf',
        ],
        sdio_cache: [
          'DP_Video_nVIDIA-NT_25010.7z',
          '..\\secret.7z',
          'sub\\pack.7z',
          'readme.txt',
        ],
      },
      dryRun: true,
    });

    expect(res.categoryIds).toEqual(['user_temp', 'stale_driver_store', 'sdio_cache']);
    expect(res.rejectedCategoryIds).toEqual(['C:\\Windows\\System32', 'arbitrary_delete']);
    expect(res.specificItemIds.stale_driver_store).toEqual(['oem42.inf']);
    expect(res.specificItemIds.sdio_cache).toEqual(['DP_Video_nVIDIA-NT_25010.7z']);
    expect(res.dryRun).toBe(true);
  });
});

describe('electron/diskCleaner.cjs Windows telemetry parsers', () => {
  it('parses drive volumes, unwraps single objects, classifies media types, and sorts system drive first', () => {
    const single = diskCleaner.parseDriveVolumes(
      {
        DriveLetter: 'C',
        FileSystemLabel: 'OS',
        FileSystem: 'NTFS',
        MediaType: 'SSD',
        BusType: 'NVMe',
        Size: 500000000000,
        SizeRemaining: 200000000000,
      },
      'C:'
    );
    expect(single).toHaveLength(1);
    expect(single[0]).toMatchObject({
      driveLetter: 'C:',
      label: 'OS',
      mediaType: 'NVMe',
      totalBytes: 500000000000,
      freeBytes: 200000000000,
      usedBytes: 300000000000,
      isSystemDrive: true,
    });

    const multi = diskCleaner.parseDriveVolumes(
      [
        {
          DriveLetter: 'E:',
          FileSystemLabel: 'Archive',
          FileSystem: 'NTFS',
          MediaType: 'HDD',
          BusType: 'SATA',
          Size: 2000,
          SizeRemaining: 500,
        },
        {
          DriveLetter: 'C:',
          FileSystemLabel: '',
          FileSystem: 'NTFS',
          MediaType: '4',
          BusType: 'SATA',
          Size: 1000,
          SizeRemaining: 400,
        },
      ],
      'C:'
    );

    expect(multi.map((v: { driveLetter: string }) => v.driveLetter)).toEqual(['C:', 'E:']);
    expect(multi[0].mediaType).toBe('SSD');
    expect(multi[0].label).toBe('Windows');
    expect(multi[1].mediaType).toBe('HDD');
  });

  it('parses pnputil /enum-drivers output and strictly excludes active drivers from stale items', () => {
    const sampleOutput = `
Microsoft PnP Utility

Published Name:     oem14.inf
Original Name:      e2fn.inf
Provider Name:      Intel
Class Name:         Network adapters
Class GUID:         {4d36e972-e325-11ce-bfc1-08002be10318}
Driver Version:     05/12/2025 2.1.4.3
Signer Name:        Microsoft Windows Hardware Compatibility Publisher

Published Name:     oem42.inf
Original Name:      nv_dispi.inf
Provider Name:      NVIDIA
Class Name:         Display adapters
Class GUID:         {4d36e968-e325-11ce-bfc1-08002be10318}
Driver Version:     10/15/2025 32.0.15.6636
Signer Name:        Microsoft Windows Hardware Compatibility Publisher

Published Name:     oem19.inf
Original Name:      hdxrt.inf
Provider Name:      Realtek
Class Name:         Sound, video and game controllers
Driver Version:     03/22/2025 6.0.9582.1
Signer Name:        Microsoft Windows Hardware Compatibility Publisher

Published Name:     display.inf
Original Name:      display.inf
Provider Name:      Microsoft
Class Name:         Display adapters
Driver Version:     06/21/2006 10.0.22621.1
`;

    const parsed = diskCleaner.parsePnputilEnumDrivers(sampleOutput);
    expect(parsed).toHaveLength(3); // inbox display.inf is excluded
    expect(parsed.map((p: { publishedName: string }) => p.publishedName)).toEqual([
      'oem14.inf',
      'oem42.inf',
      'oem19.inf',
    ]);

    // oem14.inf is currently active on the PC -> MUST NEVER appear as stale!
    const stale = diskCleaner.identifyStaleDrivers(parsed, ['OEM14.INF', 'display.inf'], {
      'oem42.inf': 1500000000,
      'oem19.inf': 120000000,
    });

    expect(stale).toHaveLength(2);
    expect(stale.map((s: { publishedInfName: string }) => s.publishedInfName)).toEqual([
      'oem42.inf',
      'oem19.inf',
    ]);
    expect(stale[0].label).toBe('NVIDIA — nv_dispi.inf');
    expect(stale[0].sizeBytes).toBe(1500000000);
    expect(stale[0].detail).toContain('v32.0.15.6636');
  });
});

describe('electron/diskCleaner.cjs safe filesystem operations (offline temp sandbox)', () => {
  it('measures, dry-runs, cleans files & empty subdirs, and reports locked files honestly without deleting the root', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-disk-test-'));
    try {
      const subDir = path.join(tmpRoot, 'nested');
      fs.mkdirSync(subDir, { recursive: true });
      const fileA = path.join(tmpRoot, 'a.tmp');
      const fileB = path.join(subDir, 'b.tmp');
      const lockedFile = path.join(subDir, 'locked.tmp');
      fs.writeFileSync(fileA, Buffer.alloc(1000));
      fs.writeFileSync(fileB, Buffer.alloc(2500));
      fs.writeFileSync(lockedFile, Buffer.alloc(500));

      // 1. Measure
      const measured = diskCleaner.measureDirectorySafe(tmpRoot, { env: MOCK_WIN_ENV });
      expect(measured.exists).toBe(true);
      expect(measured.itemCount).toBe(3);
      expect(measured.bytes).toBe(4000);

      // 2. Dry-run must leave every file intact while returning exact counts
      const dry = diskCleaner.cleanDirectorySafe(tmpRoot, {
        dryRun: true,
        env: MOCK_WIN_ENV,
      });
      expect(dry.itemsRemoved).toBe(3);
      expect(dry.bytesFreed).toBe(4000);
      expect(dry.skippedLocked).toBe(0);
      expect(fs.existsSync(fileA)).toBe(true);
      expect(fs.existsSync(fileB)).toBe(true);
      expect(fs.existsSync(lockedFile)).toBe(true);

      // 3. Real cleanup with a simulated EBUSY lock on `locked.tmp`
      const real = diskCleaner.cleanDirectorySafe(tmpRoot, {
        dryRun: false,
        env: MOCK_WIN_ENV,
        unlinkFile: (p: string) => {
          if (p.endsWith('locked.tmp')) {
            const err = new Error('Resource busy') as NodeJS.ErrnoException;
            err.code = 'EBUSY';
            throw err;
          }
          fs.unlinkSync(p);
        },
      });

      expect(real.itemsRemoved).toBe(2);
      expect(real.bytesFreed).toBe(3500);
      expect(real.skippedLocked).toBe(1);
      expect(fs.existsSync(tmpRoot)).toBe(true); // Root directory is NEVER deleted
      expect(fs.existsSync(fileA)).toBe(false);
      expect(fs.existsSync(fileB)).toBe(false);
      expect(fs.existsSync(lockedFile)).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('never follows or deletes targets across NTFS junctions / symlinks', () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-symlink-outer-'));
    const victimDir = path.join(outer, 'victim');
    const cleanRoot = path.join(outer, 'cache-root');
    fs.mkdirSync(victimDir, { recursive: true });
    fs.mkdirSync(cleanRoot, { recursive: true });

    const victimFile = path.join(victimDir, 'important.txt');
    fs.writeFileSync(victimFile, 'DO NOT DELETE');
    fs.writeFileSync(path.join(cleanRoot, 'junk.tmp'), 'temp');

    const linkPath = path.join(cleanRoot, 'escape-link');
    let linkCreated = false;
    try {
      // 'junction' works on Windows without administrator privileges.
      fs.symlinkSync(victimDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
      linkCreated = true;
    } catch {
      linkCreated = false;
    }

    try {
      if (linkCreated) {
        const measured = diskCleaner.measureDirectorySafe(cleanRoot, { env: MOCK_WIN_ENV });
        expect(measured.itemCount).toBe(1); // Only junk.tmp, never victimFile
        expect(measured.skippedCount).toBeGreaterThanOrEqual(1);

        const cleaned = diskCleaner.cleanDirectorySafe(cleanRoot, {
          dryRun: false,
          env: MOCK_WIN_ENV,
        });
        expect(cleaned.itemsRemoved).toBe(1);
        expect(fs.existsSync(victimFile)).toBe(true);
        expect(fs.readFileSync(victimFile, 'utf8')).toBe('DO NOT DELETE');

        const analyzed = diskCleaner.analyzeFolderUsage(cleanRoot);
        expect(analyzed).not.toBeNull();
        expect(analyzed.skippedCount).toBeGreaterThanOrEqual(1);
      }
    } finally {
      try {
        if (linkCreated) fs.rmSync(linkPath, { recursive: false, force: true });
      } catch {
        // Ignore cleanup errors on symlink
      }
      fs.rmSync(outer, { recursive: true, force: true });
    }
  });

  it('analyzes folder usage read-only with depth clamping and largest-first sorting', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-usage-'));
    try {
      fs.mkdirSync(path.join(root, 'small'));
      fs.mkdirSync(path.join(root, 'large', 'deep'), { recursive: true });
      fs.writeFileSync(path.join(root, 'root.bin'), Buffer.alloc(100));
      fs.writeFileSync(path.join(root, 'small', 's.bin'), Buffer.alloc(200));
      fs.writeFileSync(path.join(root, 'large', 'l.bin'), Buffer.alloc(1000));
      fs.writeFileSync(path.join(root, 'large', 'deep', 'd.bin'), Buffer.alloc(3000));

      expect(diskCleaner.clampAnalyzeDepth(undefined)).toBe(2);
      expect(diskCleaner.clampAnalyzeDepth(0)).toBe(1);
      expect(diskCleaner.clampAnalyzeDepth(99)).toBe(4);

      const tree = diskCleaner.analyzeFolderUsage(root, { maxDepth: 1 });
      expect(tree).not.toBeNull();
      expect(tree.sizeBytes).toBe(4300);
      expect(tree.fileCount).toBe(4);
      expect(tree.children).toHaveLength(2);
      expect(tree.children[0].name).toBe('large');
      expect(tree.children[0].sizeBytes).toBe(4000);
      expect(tree.children[0].children).toBeUndefined(); // Clamped at depth 1
      expect(tree.children[1].name).toBe('small');

      // Unsafe or missing paths return null
      expect(diskCleaner.analyzeFolderUsage('C:\\Temp\\..\\Windows')).toBeNull();
      expect(diskCleaner.analyzeFolderUsage('\\\\server\\share')).toBeNull();
      expect(diskCleaner.analyzeFolderUsage(path.join(root, 'does-not-exist'))).toBeNull();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('analyzes folders asynchronously with live progress and explicit truncation flags when a cap is reached', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-async-usage-'));
    try {
      fs.mkdirSync(path.join(root, 'alpha'));
      fs.mkdirSync(path.join(root, 'beta'));
      fs.writeFileSync(path.join(root, 'alpha', 'a1.bin'), Buffer.alloc(1200));
      fs.writeFileSync(path.join(root, 'alpha', 'a2.bin'), Buffer.alloc(800));
      fs.writeFileSync(path.join(root, 'beta', 'b1.bin'), Buffer.alloc(500));

      const progress: Array<{ type: string; message: string }> = [];
      const fullTree = await diskCleaner.analyzeFolderUsageAsync(root, {
        maxDepth: 2,
        onProgress: (ev: { type: string; message: string }) => progress.push(ev),
      });

      expect(fullTree).not.toBeNull();
      expect(fullTree.sizeBytes).toBe(2500);
      expect(fullTree.fileCount).toBe(3);
      expect(fullTree.truncated).toBeUndefined();
      expect(typeof fullTree.durationMs).toBe('number');
      expect(progress.some((p) => p.type === 'complete')).toBe(true);

      // Enforcing a tiny entry cap MUST flag truncated=true rather than silently truncating
      const cappedTree = await diskCleaner.analyzeFolderUsageAsync(root, {
        maxDepth: 2,
        maxEntries: 2,
      });
      expect(cappedTree).not.toBeNull();
      expect(cappedTree.truncated).toBe(true);
      expect(cappedTree.truncatedReason).toBe('entry_limit');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('electron/diskCleaner.cjs elevated script & end-to-end mocked workflows', () => {
  it('generates safe elevated cleanup PowerShell that NEVER uses pnputil /force and always restarts WU services', () => {
    const script = diskCleaner.buildElevatedCleanupScript({
      resultJsonPath: 'C:\\Temp\\job\\result.json',
      env: MOCK_WIN_ENV,
      windowsTempDirs: ['C:\\Windows\\Temp', 'C:\\Windows\\System32'], // System32 must be filtered out!
      windowsUpdateDirs: ['C:\\Windows\\SoftwareDistribution\\Download'],
      staleDriverItems: [
        { id: 'oem42.inf', publishedInfName: 'oem42.inf', sizeBytes: 12345 },
        { id: 'bad.inf', publishedInfName: 'bad.inf', sizeBytes: 999 },
      ],
    });

    expect(script).toContain('pnputil.exe /delete-driver $inf');
    expect(script).not.toMatch(/\/delete-driver[^\r\n]*\/force/i);
    expect(script).toContain('ReparsePoint');
    expect(script).toContain('Start-Service -Name $svcName');
    expect(script).toContain('finally');
    expect(script).toContain('oem42.inf');
    expect(script).not.toContain('bad.inf');
    expect(script).not.toContain('System32');
  });

  it(
    'executes generated PowerShell measure and cleanup scripts against nested temp folders and junctions accurately',
    () => {
      if (process.platform !== 'win32') return;

      const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-ps-nested-'));
      const targetRoot = path.join(sandbox, 'cache');
      const sharedCache = path.join(targetRoot, 'SharedFileCache');
      const deepDir = path.join(targetRoot, 'deep', 'nested');
      const emptySub = path.join(targetRoot, 'empty-sub');
      const victimDir = path.join(sandbox, 'victim');
      fs.mkdirSync(sharedCache, { recursive: true });
      fs.mkdirSync(deepDir, { recursive: true });
      fs.mkdirSync(emptySub, { recursive: true });
      fs.mkdirSync(victimDir, { recursive: true });

      const f1 = path.join(sharedCache, 'pkg1.bin');
      const f2 = path.join(deepDir, 'readonly.bin');
      const victimFile = path.join(victimDir, 'keep.txt');
      fs.writeFileSync(f1, Buffer.alloc(4096));
      fs.writeFileSync(f2, Buffer.alloc(1024));
      fs.chmodSync(f2, 0o444); // Read-only file inside nested subfolder
      fs.writeFileSync(victimFile, 'DO NOT TOUCH');

      const junctionPath = path.join(targetRoot, 'escape-junction');
      let hasJunction = false;
      try {
        fs.symlinkSync(victimDir, junctionPath, 'junction');
        hasJunction = true;
      } catch {
        hasJunction = false;
      }

      try {
        // 1. Run buildElevatedMeasureScript in real PowerShell (non-elevated on temp dir)
        const measurePs = path.join(sandbox, 'measure.ps1');
        const measureJson = path.join(sandbox, 'measure.json');
        fs.writeFileSync(
          measurePs,
          diskCleaner.buildElevatedMeasureScript({
            resultJsonPath: measureJson,
            dirs: [targetRoot],
            env: MOCK_WIN_ENV,
          }),
          'utf8'
        );
        execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', measurePs], {
          windowsHide: true,
        });
        const measured = JSON.parse(fs.readFileSync(measureJson, 'utf8'));
        const entry = measured.results[diskCleaner.normalizeComparePath(targetRoot)];
        expect(entry.bytes).toBe(5120);
        expect(entry.itemCount).toBe(2);

        // 2. Run buildElevatedCleanupScript in real PowerShell (via windowsTempDirs -> Remove-SafeDirectoryContents)
        const cleanupPs = path.join(sandbox, 'cleanup.ps1');
        const cleanupJson = path.join(sandbox, 'cleanup.json');
        fs.writeFileSync(
          cleanupPs,
          diskCleaner.buildElevatedCleanupScript({
            resultJsonPath: cleanupJson,
            windowsTempDirs: [targetRoot],
            env: MOCK_WIN_ENV,
          }),
          'utf8'
        );
        execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', cleanupPs], {
          windowsHide: true,
        });

        const cleaned = JSON.parse(fs.readFileSync(cleanupJson, 'utf8'));
        const outcome = cleaned.outcomes.windows_temp;
        expect(outcome.status).toBe('done');
        expect(outcome.itemsRemoved).toBe(2);
        expect(outcome.bytesFreed).toBe(5120);
        expect(outcome.skippedLocked).toBe(0);

        // Root preserved; nested files and empty subdirectories removed; junction target untouched
        expect(fs.existsSync(targetRoot)).toBe(true);
        expect(fs.existsSync(f1)).toBe(false);
        expect(fs.existsSync(f2)).toBe(false);
        expect(fs.existsSync(sharedCache)).toBe(false);
        expect(fs.existsSync(deepDir)).toBe(false);
        expect(fs.existsSync(emptySub)).toBe(false);
        expect(fs.existsSync(victimFile)).toBe(true);
        expect(fs.readFileSync(victimFile, 'utf8')).toBe('DO NOT TOUCH');
      } finally {
        try {
          if (hasJunction) fs.rmSync(junctionPath, { recursive: false, force: true });
        } catch {
          // Ignore junction cleanup errors
        }
        try {
          if (fs.existsSync(f2)) fs.chmodSync(f2, 0o666);
        } catch {
          // Ignore chmod cleanup errors
        }
        fs.rmSync(sandbox, { recursive: true, force: true });
      }
    },
    20_000
  );

  it('generates strictly read-only elevated measurement PowerShell and merges admin-scanned locked folders', async () => {
    const measureScript = diskCleaner.buildElevatedMeasureScript({
      resultJsonPath: 'C:\\Temp\\measure.json',
      dirs: ['C:\\Windows\\Temp', 'C:\\Windows\\System32'],
      env: MOCK_WIN_ENV,
    });
    expect(measureScript).toContain('C:\\Windows\\Temp');
    expect(measureScript).not.toContain('System32');
    expect(measureScript).toContain('ReparsePoint');
    expect(measureScript).not.toMatch(/::Delete|Remove-Item|Stop-Service|pnputil/i);

    const lockedWinTemp = 'C:\\Windows\\Temp';
    const mockPs = vi.fn().mockResolvedValue({
      volumes: [],
      activeInfs: ['oem1.inf'],
      pnputilText: '',
      repoSizes: {},
      recycleBin: { bytes: 0, itemCount: 0, warning: null },
      warnings: [],
    });
    const mockMeasureDir = vi.fn().mockImplementation((dir: string) => {
      if (dir.toLowerCase() === lockedWinTemp.toLowerCase()) {
        return {
          exists: true,
          bytes: 0,
          itemCount: 0,
          skippedCount: 1,
          accessDenied: true,
          items: [],
          warning: `Administrator permission is needed to inspect ${lockedWinTemp}.`,
        };
      }
      return {
        exists: false,
        bytes: 0,
        itemCount: 0,
        skippedCount: 0,
        accessDenied: false,
        items: [],
        warning: null,
      };
    });

    const overridePaths = {
      user_temp: [],
      windows_temp: [lockedWinTemp],
      sdio_cache: [],
      crash_dumps_wer_user: [],
      crash_dumps_wer_system: [],
      windows_update_cache: [],
      gpu_shader_cache: [],
    };

    // 1. Standard non-elevated scan flags hasLockedFolders=true
    const standard = await diskCleaner.scanDiskUsage({
      platform: 'win32',
      env: MOCK_WIN_ENV,
      overridePaths,
      execPowerShell: mockPs,
      measureDir: mockMeasureDir,
    });
    expect(standard.hasLockedFolders).toBe(true);
    expect(standard.adminScanUsed).toBeUndefined();

    // 2. On-demand admin scan merges exact bytes and clears locked state
    const elevatedMeasure = vi.fn().mockImplementation(async (scriptPath: string) => {
      const outPath = path.join(path.dirname(scriptPath), 'measure.json');
      fs.writeFileSync(
        outPath,
        JSON.stringify({
          results: {
            [diskCleaner.normalizeComparePath(lockedWinTemp)]: {
              bytes: 52428800,
              itemCount: 42,
              skippedCount: 0,
              truncated: false,
            },
          },
        }),
        'utf8'
      );
      return { error: null, stderr: '', canceled: false };
    });

    const elevated = await diskCleaner.scanDiskUsage({
      platform: 'win32',
      env: MOCK_WIN_ENV,
      overridePaths,
      includeAdminFolders: true,
      execPowerShell: mockPs,
      measureDir: mockMeasureDir,
      runElevatedScript: elevatedMeasure,
    });

    expect(elevatedMeasure).toHaveBeenCalledTimes(1);
    expect(elevated.adminScanUsed).toBe(true);
    expect(elevated.hasLockedFolders).toBe(false);
    const wt = elevated.categories.find((c: { id: string }) => c.id === 'windows_temp');
    expect(wt.reclaimableBytes).toBe(52428800);
    expect(wt.itemCount).toBe(42);
    expect(wt.warning).toBeUndefined();

    // 3. Canceled UAC keeps locked state intact and adds honest warning
    const canceledScan = await diskCleaner.scanDiskUsage({
      platform: 'win32',
      env: MOCK_WIN_ENV,
      overridePaths,
      includeAdminFolders: true,
      execPowerShell: mockPs,
      measureDir: mockMeasureDir,
      runElevatedScript: vi.fn().mockResolvedValue({
        error: new Error('canceled'),
        stderr: '1223',
        canceled: true,
      }),
    });
    expect(canceledScan.hasLockedFolders).toBe(true);
    expect(canceledScan.adminScanUsed).toBeUndefined();
    expect(canceledScan.warnings.some((w: string) => /canceled/i.test(w))).toBe(true);
  });

  it('returns unavailable on non-Windows platforms', async () => {
    const scan = await diskCleaner.scanDiskUsage({ platform: 'linux' });
    expect(scan.status).toBe('unavailable');
    expect(scan.error).toBe('UNSUPPORTED_PLATFORM');

    const clean = await diskCleaner.runDiskCleanup(
      { categoryIds: ['user_temp'], dryRun: true },
      { platform: 'linux' }
    );
    expect(clean.success).toBe(false);
    expect(clean.error).toBe('UNSUPPORTED_PLATFORM');
  });

  it('executes full mocked scanDiskUsage and dry-run / live / UAC-canceled runDiskCleanup flows', async () => {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-e2e-disk-'));
    const userTemp = path.join(sandbox, 'user-temp');
    const sdioDrivers = path.join(sandbox, 'sdio-drivers');
    const winTemp = path.join(sandbox, 'win-temp');
    fs.mkdirSync(userTemp, { recursive: true });
    fs.mkdirSync(sdioDrivers, { recursive: true });
    fs.mkdirSync(winTemp, { recursive: true });

    fs.writeFileSync(path.join(userTemp, 'scratch.tmp'), Buffer.alloc(4096));
    fs.writeFileSync(path.join(sdioDrivers, 'DP_Video_nVIDIA-NT_25010.7z'), Buffer.alloc(8192));
    fs.writeFileSync(path.join(sdioDrivers, 'DP_Audio_Realtek_25010.7z'), Buffer.alloc(2048));
    fs.writeFileSync(path.join(winTemp, 'sys.tmp'), Buffer.alloc(1024));

    const mockPs = vi.fn().mockResolvedValue({
      volumes: [
        {
          DriveLetter: 'C:',
          FileSystemLabel: 'Windows',
          FileSystem: 'NTFS',
          MediaType: 'SSD',
          BusType: 'NVMe',
          Size: 1000000,
          SizeRemaining: 400000,
        },
      ],
      activeInfs: ['oem10.inf'],
      pnputilText: [
        'Published Name:     oem10.inf',
        'Original Name:      active.inf',
        'Provider Name:      Intel',
        '',
        'Published Name:     oem42.inf',
        'Original Name:      nv_dispi.inf',
        'Provider Name:      NVIDIA',
        'Class Name:         Display adapters',
        'Driver Version:     10/15/2025 32.0.15.6636',
      ].join('\n'),
      repoSizes: { 'oem42.inf': 50000 },
      recycleBin: { bytes: 3000, itemCount: 2, warning: null },
      warnings: [],
    });

    const overridePaths = {
      user_temp: [userTemp],
      windows_temp: [winTemp],
      sdio_cache: [sdioDrivers],
      crash_dumps_wer_user: [],
      crash_dumps_wer_system: [],
      windows_update_cache: [],
      gpu_shader_cache: [],
    };

    try {
      // 1. Scan
      const scan = await diskCleaner.scanDiskUsage({
        platform: 'win32',
        env: MOCK_WIN_ENV,
        overridePaths,
        execPowerShell: mockPs,
      });

      expect(scan.status).toBe('ok');
      expect(scan.volumes).toHaveLength(1);
      expect(scan.categories).toHaveLength(8);
      expect(scan.scanStats).toBeDefined();
      expect(scan.scanStats.foldersChecked).toBeGreaterThanOrEqual(5);
      expect(scan.scanStats.filesScanned).toBeGreaterThanOrEqual(4);
      expect(typeof scan.scanStats.durationMs).toBe('number');
      const staleCat = scan.categories.find((c: { id: string }) => c.id === 'stale_driver_store');
      expect(staleCat.itemCount).toBe(1);
      expect(staleCat.reclaimableBytes).toBe(50000);
      const sdioCat = scan.categories.find((c: { id: string }) => c.id === 'sdio_cache');
      expect(sdioCat.itemCount).toBe(2);
      expect(sdioCat.reclaimableBytes).toBe(10240);

      // 2. Dry-run MUST NOT invoke UAC or Recycle Bin clear or delete any files
      const mockElevated = vi.fn();
      const mockClearRb = vi.fn();
      const progressEvents: Array<{ type: string }> = [];

      const dryResult = await diskCleaner.runDiskCleanup(
        {
          categoryIds: ['user_temp', 'sdio_cache', 'recycle_bin', 'stale_driver_store'],
          specificItemIds: {
            sdio_cache: ['DP_Audio_Realtek_25010.7z'],
            stale_driver_store: ['oem42.inf'],
          },
          dryRun: true,
        },
        {
          platform: 'win32',
          env: MOCK_WIN_ENV,
          overridePaths,
          execPowerShell: mockPs,
          runElevatedScript: mockElevated,
          clearRecycleBin: mockClearRb,
          onProgress: (ev: { type: string }) => progressEvents.push(ev),
        }
      );

      expect(dryResult.success).toBe(true);
      expect(dryResult.dryRun).toBe(true);
      expect(dryResult.totalBytesFreed).toBe(4096 + 2048 + 3000 + 50000);
      expect(mockElevated).not.toHaveBeenCalled();
      expect(mockClearRb).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(userTemp, 'scratch.tmp'))).toBe(true);
      expect(progressEvents.some((e) => e.type === 'complete')).toBe(true);

      // 3. Real cleanup with UAC canceled for elevated category only
      const canceledRes = await diskCleaner.runDiskCleanup(
        {
          categoryIds: ['windows_temp'],
          dryRun: false,
        },
        {
          platform: 'win32',
          env: MOCK_WIN_ENV,
          overridePaths,
          execPowerShell: mockPs,
          runElevatedScript: vi.fn().mockResolvedValue({
            error: new Error('The operation was canceled by the user'),
            stderr: '1223',
            canceled: true,
          }),
        }
      );

      expect(canceledRes.success).toBe(false);
      expect(canceledRes.canceledByUser).toBe(true);
      expect(canceledRes.error).toBe('UAC_CANCELED');

      // 4. Real cleanup succeeding across non-elevated + single-UAC elevated batch
      const elevatedSuccess = vi.fn().mockImplementation(async (scriptPath: string) => {
        const resultPath = path.join(path.dirname(scriptPath), 'result.json');
        fs.writeFileSync(
          resultPath,
          JSON.stringify({
            outcomes: {
              windows_temp: {
                categoryId: 'windows_temp',
                status: 'done',
                bytesFreed: 1024,
                itemsRemoved: 1,
                skippedLocked: 0,
                message: 'Removed 1 Windows temporary file(s).',
              },
              stale_driver_store: {
                categoryId: 'stale_driver_store',
                status: 'done',
                bytesFreed: 50000,
                itemsRemoved: 1,
                skippedLocked: 0,
                message: 'Removed 1 old unused driver package(s).',
              },
            },
            logs: ['Removed old driver package oem42.inf.'],
          }),
          'utf8'
        );
        return { error: null, stderr: '', canceled: false };
      });

      const liveRes = await diskCleaner.runDiskCleanup(
        {
          categoryIds: ['user_temp', 'sdio_cache', 'windows_temp', 'stale_driver_store'],
          specificItemIds: {
            sdio_cache: ['DP_Audio_Realtek_25010.7z'],
          },
          dryRun: false,
        },
        {
          platform: 'win32',
          env: MOCK_WIN_ENV,
          overridePaths,
          execPowerShell: mockPs,
          runElevatedScript: elevatedSuccess,
        }
      );

      expect(liveRes.success).toBe(true);
      expect(liveRes.dryRun).toBe(false);
      expect(elevatedSuccess).toHaveBeenCalledTimes(1); // Single batched UAC prompt
      expect(liveRes.totalBytesFreed).toBe(4096 + 2048 + 1024 + 50000);
      expect(fs.existsSync(path.join(userTemp, 'scratch.tmp'))).toBe(false);
      // Only the specifically chosen SDIO archive was removed; the other stayed intact!
      expect(fs.existsSync(path.join(sdioDrivers, 'DP_Audio_Realtek_25010.7z'))).toBe(false);
      expect(fs.existsSync(path.join(sdioDrivers, 'DP_Video_nVIDIA-NT_25010.7z'))).toBe(true);
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });
});

describe('src/services/diskCleanerService.ts renderer helpers', () => {
  it('formats byte sizes and drive usage percentages cleanly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-50)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.00 KB');
    expect(formatBytes(15 * 1024 * 1024)).toBe('15.0 MB');
    expect(formatBytes(1.5 * 1024 ** 3)).toBe('1.50 GB');

    expect(computeVolumeUsedPercent(1000, 642)).toBe(64);
    expect(computeVolumeUsedPercent(0, 100)).toBe(0);
  });

  it('computes selection summaries, item-level subsets, and browser preview safety accurately', () => {
    const preview = getPreviewDiskScanPayload();
    expect(preview.status).toBe('preview');
    expect(preview.volumes.length).toBeGreaterThanOrEqual(2);
    expect(preview.categories).toHaveLength(8);

    const defaults = getDefaultSelectedCategoryIds(preview.categories);
    expect(defaults).toEqual(['user_temp', 'windows_temp']);

    const defaultItems = getDefaultSelectedItemIds(preview.categories);
    expect(defaultItems.stale_driver_store).toEqual(['oem28.inf', 'oem19.inf']);

    // Selecting only 1 of 2 stale drivers adjusts byte/item estimates accurately
    const summary = computeCleanupSelectionSummary(
      preview.categories,
      ['user_temp', 'stale_driver_store'],
      { stale_driver_store: ['oem19.inf'] }
    );
    const userTemp = preview.categories.find((c) => c.id === 'user_temp')!;
    const oem19 = preview.categories
      .find((c) => c.id === 'stale_driver_store')!
      .items!.find((it) => it.id === 'oem19.inf')!;

    expect(summary.selectedCount).toBe(2);
    expect(summary.totalBytes).toBe(userTemp.reclaimableBytes + oem19.sizeBytes);
    expect(summary.requiresElevation).toBe(true);
    expect(summary.highestRiskTier).toBe('moderate');

    const req = buildCleanupRequest(
      preview.categories,
      ['user_temp', 'stale_driver_store'],
      { stale_driver_store: ['oem19.inf'] },
      true
    );
    expect(req.specificItemIds).toEqual({ stale_driver_store: ['oem19.inf'] });

    const dryPreview = runPreviewDiskCleanup(preview, req);
    expect(dryPreview.success).toBe(true);
    expect(dryPreview.dryRun).toBe(true);
    expect(dryPreview.totalBytesFreed).toBe(userTemp.reclaimableBytes + oem19.sizeBytes);

    const blockedReal = runPreviewDiskCleanup(preview, { ...req, dryRun: false });
    expect(blockedReal.success).toBe(false);
    expect(blockedReal.error).toBe('PREVIEW_MODE');

    const folderTree = getPreviewFolderUsage('C:\\');
    expect(folderTree.children && folderTree.children.length).toBeGreaterThan(0);
  });

  it('measureDirectorySafeAsync matches synchronous measureDirectorySafe accounting', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-async-measure-'));
    try {
      const subA = path.join(tmpRoot, 'alpha');
      const subB = path.join(tmpRoot, 'beta', 'nested');
      fs.mkdirSync(subA, { recursive: true });
      fs.mkdirSync(subB, { recursive: true });
      fs.writeFileSync(path.join(tmpRoot, 'root.tmp'), Buffer.alloc(128, 1));
      fs.writeFileSync(path.join(subA, 'a.log'), Buffer.alloc(512, 2));
      fs.writeFileSync(path.join(subB, 'b.bin'), Buffer.alloc(1024, 3));

      const syncRes = diskCleaner.measureDirectorySafe(tmpRoot);
      const asyncRes = await diskCleaner.measureDirectorySafeAsync(tmpRoot);

      expect(asyncRes.bytes).toBe(syncRes.bytes);
      expect(asyncRes.itemCount).toBe(syncRes.itemCount);
      expect(asyncRes.bytes).toBe(128 + 512 + 1024);
      expect(asyncRes.itemCount).toBe(3);
      expect(asyncRes.truncated).toBe(false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
