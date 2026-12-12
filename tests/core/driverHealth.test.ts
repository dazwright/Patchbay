/**
 * @fileoverview Offline core unit tests for Section 2 (Driver Health & Stability):
 *   - `electron/driverHealth.cjs` (ConfigManagerErrorCode catalog, PnP fault parser,
 *     Event Log classifier & `.sys`/HWID extraction, read-only minidump inventory,
 *     deterministic 0–100 stability scoring, strict PnP device ID validation,
 *     and mocked `scanDriverHealth` / `restartPnpDevice` flows).
 *   - `src/services/driverHealthService.ts` (Section 1 driver cross-linking and
 *     browser preview payload generation).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import type { DriverItem } from '../../src/types/driver';
import type { DriverHealthScanPayload } from '../../src/types/health';
import {
  applyIgnoredHealthRules,
  buildHealthActionPlan,
  correlateHealthWithDrivers,
  extractBaseHardwareId,
  getPreviewDriverHealthPayload,
  groupCrashEvents,
} from '../../src/services/driverHealthService';

const require = createRequire(import.meta.url);
const driverHealth = require('../../electron/driverHealth.cjs');

describe('electron/driverHealth.cjs pure diagnostic helpers', () => {
  it('clamps lookbackDays safely within [1, 365] with 30-day default', () => {
    expect(driverHealth.clampLookbackDays(undefined)).toBe(30);
    expect(driverHealth.clampLookbackDays(0)).toBe(30);
    expect(driverHealth.clampLookbackDays(-5)).toBe(30);
    expect(driverHealth.clampLookbackDays(Number.NaN)).toBe(30);
    expect(driverHealth.clampLookbackDays(7)).toBe(7);
    expect(driverHealth.clampLookbackDays(90)).toBe(90);
    expect(driverHealth.clampLookbackDays(999)).toBe(365);
  });

  it('describes known and unknown Windows ConfigManagerErrorCode values accurately', () => {
    const code43 = driverHealth.describeConfigManagerError(43);
    expect(code43.severity).toBe('critical');
    expect(code43.errorSummary).toContain('Code 43');
    expect(code43.remediationHint.length).toBeGreaterThan(10);

    const code28 = driverHealth.describeConfigManagerError(28);
    expect(code28.severity).toBe('critical');
    expect(code28.errorSummary).toContain('not installed');

    const code22 = driverHealth.describeConfigManagerError(22);
    expect(code22.severity).toBe('degraded');
    expect(code22.errorSummary).toContain('disabled');

    const code0 = driverHealth.describeConfigManagerError(0);
    expect(code0.severity).toBe('healthy');

    const unknown = driverHealth.describeConfigManagerError(99);
    expect(unknown.severity).toBe('degraded');
    expect(unknown.errorSummary).toContain('99');
  });

  it('parses, enriches, deduplicates, and sorts faulting Win32_PnPEntity records', () => {
    // Handles single-object unwrapping from PowerShell ConvertTo-Json.
    const single = driverHealth.parseFaultingDevices(
      {
        PNPDeviceID: 'PCI\\VEN_10DE&DEV_2704&SUBSYS_40701458&REV_A1\\4&1A2B3C&0&0008',
        Name: 'NVIDIA GeForce RTX 4080',
        PNPClass: 'Display',
        Manufacturer: 'NVIDIA',
        Service: 'nvlddmkm',
        Status: 'Error',
        ConfigManagerErrorCode: 43,
      },
      {
        'pci\\ven_10de&dev_2704&subsys_40701458&rev_a1\\4&1a2b3c&0&0008': 'oem42.inf',
      }
    );
    expect(single).toHaveLength(1);
    expect(single[0].infName).toBe('oem42.inf');
    expect(single[0].severity).toBe('critical');
    expect(single[0].errorCode).toBe(43);

    // Sorts critical before degraded and ignores healthy (Code 0) & duplicates.
    const list = driverHealth.parseFaultingDevices([
      {
        PNPDeviceID: 'USB\\VID_046D&PID_C52B\\6&1111&0&1',
        Name: 'Logitech USB Receiver',
        PNPClass: 'USB',
        ConfigManagerErrorCode: 22,
      },
      {
        PNPDeviceID: 'PCI\\VEN_8086&DEV_15F3\\4&2222&0&00E0',
        Name: 'Intel Ethernet I225-V',
        PNPClass: 'Net',
        ConfigManagerErrorCode: 10,
      },
      {
        PNPDeviceID: 'PCI\\VEN_8086&DEV_15F3\\4&2222&0&00E0',
        Name: 'Intel Ethernet I225-V Duplicate',
        PNPClass: 'Net',
        ConfigManagerErrorCode: 10,
      },
      {
        PNPDeviceID: 'ACPI\\PNP0C02\\0',
        Name: 'Healthy Device',
        ConfigManagerErrorCode: 0,
      },
    ]);

    expect(list).toHaveLength(2);
    expect(list[0].errorCode).toBe(10);
    expect(list[0].severity).toBe('critical');
    expect(list[1].errorCode).toBe(22);
    expect(list[1].severity).toBe('degraded');
  });

  it('extracts driver hints and embedded PnP device IDs from Windows Event messages', () => {
    expect(
      driverHealth.extractDriverHint(
        'Display driver nvlddmkm stopped responding and has successfully recovered.',
        'Display',
        4101
      )
    ).toBe('nvlddmkm.sys');

    expect(
      driverHealth.extractDriverHint(
        'The driver \\Driver\\WudfRd failed to load for the device USB\\VID_046D&PID_C52B\\6&123456&0&1.',
        'Microsoft-Windows-Kernel-PnP',
        219
      )
    ).toBe('WudfRd');

    expect(
      driverHealth.extractDeviceIdFromMessage(
        'The driver \\Driver\\WudfRd failed to load for the device USB\\VID_046D&PID_C52B\\6&123456&0&1.'
      )
    ).toBe('USB\\VID_046D&PID_C52B\\6&123456&0&1');

    expect(
      driverHealth.extractDriverHint(
        'Faulting module: ntoskrnl.exe, caused by driver rt640x64.sys at offset 0x1a0.',
        'BugCheck',
        1001
      )
    ).toBe('rt640x64.sys');

    expect(
      driverHealth.extractDriverHint(
        'Device PCI\\VEN_10DE&DEV_2704\\4&1A2B had a problem starting.\nDriver Name: oem42.inf\nService: nvlddmkm',
        'Microsoft-Windows-Kernel-PnP',
        411
      )
    ).toBe('oem42.inf');
  });

  it('classifies crash events across all sources, filters SCM noise, deduplicates, and sorts newest-first', () => {
    const events = driverHealth.parseCrashEvents([
      {
        RecordId: 100,
        ProviderName: 'Display',
        Id: 4101,
        Level: 3,
        TimeCreated: '2026-12-10T10:00:00.000Z',
        Message: 'Display driver nvlddmkm stopped responding and has successfully recovered.',
      },
      {
        // Duplicate of RecordId 100
        RecordId: 100,
        ProviderName: 'Display',
        Id: 4101,
        Level: 3,
        TimeCreated: '2026-12-10T10:00:00.000Z',
        Message: 'Display driver nvlddmkm stopped responding and has successfully recovered.',
      },
      {
        RecordId: 101,
        ProviderName: 'Microsoft-Windows-WER-SystemErrorReporting',
        Id: 1001,
        Level: 2,
        TimeCreated: '2026-12-11T12:00:00.000Z',
        Message: 'The computer has rebooted from a bugcheck. The bugcheck was: 0x00000116 (nvlddmkm.sys).',
      },
      {
        RecordId: 102,
        ProviderName: 'Microsoft-Windows-Kernel-Power',
        Id: 41,
        Level: 1,
        TimeCreated: '2026-12-09T08:00:00.000Z',
        Message: 'The system has rebooted without cleanly shutting down first.',
      },
      {
        RecordId: 103,
        ProviderName: 'Microsoft-Windows-WHEA-Logger',
        Id: 17,
        Level: 3,
        TimeCreated: '2026-12-08T08:00:00.000Z',
        Message: 'A corrected hardware error has occurred on PCI Express Root Port.',
      },
      {
        RecordId: 104,
        ProviderName: 'Microsoft-Windows-DriverFrameworks-UserMode',
        Id: 10110,
        Level: 1,
        TimeCreated: '2026-12-12T01:00:00.000Z',
        Message: 'A problem has occurred with one or more user-mode drivers for HID\\VID_046D&PID_C52B\\7&1.',
      },
      {
        RecordId: 105,
        ProviderName: 'Service Control Manager',
        Id: 7026,
        Level: 2,
        TimeCreated: '2026-12-07T08:00:00.000Z',
        Message: 'The following boot-start or system-start driver(s) did not load:\n amdkmdag',
      },
      {
        // Unrelated non-driver SCM service failure should be filtered out.
        RecordId: 106,
        ProviderName: 'Service Control Manager',
        Id: 7000,
        Level: 2,
        TimeCreated: '2026-12-12T02:00:00.000Z',
        Message: 'The MyCustomBackupApp service failed to start due to timeout.',
      },
    ]);

    expect(events).toHaveLength(6);
    // Newest first (2026-12-12 -> 2026-12-07)
    expect(events[0].source).toBe('umdf_crash');
    expect(events[0].deviceId).toBe('HID\\VID_046D&PID_C52B\\7&1');
    expect(events[1].source).toBe('bugcheck');
    expect(events[1].level).toBe('critical');
    expect(events[1].summary).toContain('0x00000116');
    expect(events[2].source).toBe('display_tdr');
    expect(events[2].driverHint).toBe('nvlddmkm.sys');
    expect(events[3].source).toBe('kernel_power');
    expect(events[4].source).toBe('whea');
    expect(events[4].level).toBe('warning');
    expect(events[5].source).toBe('service_control_manager');
    expect(events[5].driverHint).toBe('amdkmdag');
  });

  it('ignores normal Kernel-PnP lifecycle events (410/441/442) and non-driver Windows services', () => {
    const events = driverHealth.parseCrashEvents([
      {
        RecordId: 201,
        ProviderName: 'Microsoft-Windows-Kernel-PnP',
        Id: 410,
        Level: 4,
        TimeCreated: '2026-12-12T10:00:00.000Z',
        Message: 'Device USB\\VID_046D&PID_C52B\\6&123456&0&1 was started.',
      },
      {
        RecordId: 202,
        ProviderName: 'Microsoft-Windows-Kernel-PnP',
        Id: 442,
        Level: 3,
        TimeCreated: '2026-12-12T09:00:00.000Z',
        Message: 'Device PCI\\VEN_8086&DEV_15F3 was not migrated due to partial or ambiguous match.',
      },
      {
        RecordId: 203,
        ProviderName: 'Service Control Manager',
        Id: 7031,
        Level: 2,
        TimeCreated: '2026-12-12T08:00:00.000Z',
        Message: 'The Bluetooth User Support Service_1a2b3c service terminated unexpectedly.',
      },
      {
        RecordId: 204,
        ProviderName: 'Service Control Manager',
        Id: 7000,
        Level: 2,
        TimeCreated: '2026-12-12T07:00:00.000Z',
        Message: 'The Network List Service failed to start due to timeout.',
      },
      {
        RecordId: 205,
        ProviderName: 'Microsoft-Windows-Kernel-PnP',
        Id: 411,
        Level: 2,
        TimeCreated: '2026-12-12T06:00:00.000Z',
        Message: 'Device PCI\\VEN_10DE&DEV_2704\\4&1A2B had a problem starting.\nDriver Name: oem42.inf',
      },
    ]);

    expect(events).toHaveLength(1);
    expect(events[0].eventId).toBe(411);
    expect(events[0].driverHint).toBe('oem42.inf');
  });

  it('inventories recent .dmp minidumps read-only and degrades cleanly when folder is missing', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-dmp-'));
    try {
      const nowMs = Date.UTC(2026, 11, 12, 12, 0, 0);
      const recentDump = path.join(tmpDir, '121126-12345-01.dmp');
      const oldDump = path.join(tmpDir, '010125-99999-01.dmp');
      const unrelated = path.join(tmpDir, 'notes.txt');

      fs.writeFileSync(recentDump, Buffer.alloc(1024));
      fs.writeFileSync(oldDump, Buffer.alloc(2048));
      fs.writeFileSync(unrelated, 'ignore me', 'utf8');

      const recentTime = new Date(nowMs - 2 * 24 * 60 * 60 * 1000);
      const oldTime = new Date(nowMs - 60 * 24 * 60 * 60 * 1000);
      fs.utimesSync(recentDump, recentTime, recentTime);
      fs.utimesSync(oldDump, oldTime, oldTime);

      const res = driverHealth.scanMinidumpDirectory(tmpDir, { lookbackDays: 30, nowMs });
      expect(res.warning).toBeNull();
      expect(res.accessDenied).toBe(false);
      expect(res.minidumps).toHaveLength(1);
      expect(res.minidumps[0].fileName).toBe('121126-12345-01.dmp');
      expect(res.minidumps[0].sizeBytes).toBe(1024);

      const missingRes = driverHealth.scanMinidumpDirectory(path.join(tmpDir, 'does-not-exist'), {
        lookbackDays: 30,
        nowMs,
      });
      expect(missingRes.minidumps).toEqual([]);
      expect(missingRes.warning).toBeNull();
      expect(missingRes.accessDenied).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('computes deterministic 0–100 stability scores with BSOD deduplication and transparent deductions', () => {
    // 1. Completely healthy host
    const healthy = driverHealth.computeStabilitySummary();
    expect(healthy.stabilityScore).toBe(100);
    expect(healthy.status).toBe('healthy');
    expect(healthy.scoreDeductions).toEqual([]);

    // 2. Single Display TDR reset -> degraded (score 94)
    const tdrOnly = driverHealth.computeStabilitySummary({
      crashEvents: [{ source: 'display_tdr', level: 'warning' }],
    });
    expect(tdrOnly.stabilityScore).toBe(94);
    expect(tdrOnly.status).toBe('degraded');
    expect(tdrOnly.tdrResetCount).toBe(1);
    expect(tdrOnly.scoreDeductions).toEqual([{ reason: '1 graphics freeze and recovery', points: 6 }]);

    // 3. BugCheck 1001 + matching 1 minidump file should NOT double-penalize the same BSOD
    const singleBsod = driverHealth.computeStabilitySummary({
      crashEvents: [{ source: 'bugcheck', level: 'critical' }],
      minidumps: [{ fileName: '121126.dmp', fullPath: 'C:\\Windows\\Minidump\\121126.dmp', timestamp: '2026-12-11T00:00:00.000Z', sizeBytes: 512 }],
    });
    expect(singleBsod.stabilityScore).toBe(85);
    expect(singleBsod.minidumpCount).toBe(1);
    expect(singleBsod.scoreDeductions).toEqual([
      { reason: '1 Blue Screen crash', points: 15 },
    ]);

    // 4. Active critical PnP fault forces critical status even if score >= 60
    const criticalFault = driverHealth.computeStabilitySummary({
      faultingDevices: [{ severity: 'critical', errorCode: 43 }],
    });
    expect(criticalFault.stabilityScore).toBe(85);
    expect(criticalFault.status).toBe('critical');

    // 5. Severe multi-failure clamps cleanly at 0
    const severe = driverHealth.computeStabilitySummary({
      faultingDevices: [
        { severity: 'critical' },
        { severity: 'critical' },
        { severity: 'critical' },
      ],
      crashEvents: [
        { source: 'bugcheck', level: 'critical' },
        { source: 'bugcheck', level: 'critical' },
        { source: 'bugcheck', level: 'critical' },
        { source: 'whea', level: 'critical' },
        { source: 'whea', level: 'critical' },
      ],
    });
    expect(severe.stabilityScore).toBe(0);
    expect(severe.status).toBe('critical');
  });

  it('strictly validates PnP device instance IDs and blocks shell injection before elevation', async () => {
    expect(
      driverHealth.validatePnpDeviceId('PCI\\VEN_10DE&DEV_2704&SUBSYS_40701458&REV_A1\\4&1A2B3C&0&0008')
    ).toBe('PCI\\VEN_10DE&DEV_2704&SUBSYS_40701458&REV_A1\\4&1A2B3C&0&0008');
    expect(driverHealth.validatePnpDeviceId('USB\\VID_046D&PID_C52B\\6&123456&0&1')).toBe(
      'USB\\VID_046D&PID_C52B\\6&123456&0&1'
    );

    const maliciousInputs = [
      '',
      '   ',
      'PCI\\VEN_10DE; calc.exe',
      "PCI\\VEN_10DE' & whoami",
      'PCI\\$(whoami)',
      'PCI\\VEN_10DE|dir',
      '-restart-device',
      '../../Windows/System32',
      'UNKNOWN\\DEV_1234',
      null,
      123,
    ];

    const runElevated = vi.fn();
    for (const bad of maliciousInputs) {
      expect(driverHealth.validatePnpDeviceId(bad)).toBeNull();
      const res = await driverHealth.restartPnpDevice(bad, {
        platform: 'win32',
        runElevatedScript: runElevated,
      });
      expect(res.success).toBe(false);
      expect(res.error).toBe('INVALID_DEVICE_ID');
    }
    expect(runElevated).not.toHaveBeenCalled();
  });

  it('handles UAC cancellation, success, reboot-required (3010), and errors in restartPnpDevice', async () => {
    const validId = 'PCI\\VEN_8086&DEV_15F3\\4&1A2B3C&0&00E0';

    const canceledRes = await driverHealth.restartPnpDevice(validId, {
      platform: 'win32',
      runElevatedScript: async () => ({ error: new Error('1223'), stderr: 'canceled by the user', canceled: true }),
    });
    expect(canceledRes.success).toBe(false);
    expect(canceledRes.canceledByUser).toBe(true);

    const okRes = await driverHealth.restartPnpDevice(validId, {
      platform: 'win32',
      runElevatedScript: async (scriptPath: string) => {
        const outPath = path.join(path.dirname(scriptPath), 'output.txt');
        fs.writeFileSync(outPath, '0\nDevice restarted successfully.', 'utf8');
        return { error: null, stderr: '', canceled: false };
      },
    });
    expect(okRes.success).toBe(true);
    expect(okRes.message).toContain('restarted successfully');

    const rebootRes = await driverHealth.restartPnpDevice(validId, {
      platform: 'win32',
      runElevatedScript: async (scriptPath: string) => {
        const outPath = path.join(path.dirname(scriptPath), 'output.txt');
        fs.writeFileSync(outPath, '3010\nRestart queued, reboot required.', 'utf8');
        return { error: null, stderr: '', canceled: false };
      },
    });
    expect(rebootRes.success).toBe(true);
    expect(rebootRes.message).toContain('reboot required');

    const nonWinRes = await driverHealth.restartPnpDevice(validId, { platform: 'linux' });
    expect(nonWinRes.success).toBe(false);
    expect(nonWinRes.error).toBe('UNSUPPORTED_PLATFORM');
  });

  it('orchestrates scanDriverHealth cleanly across ok, partial, and non-Windows modes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-scan-'));
    try {
      const okPayload = await driverHealth.scanDriverHealth({
        platform: 'win32',
        lookbackDays: 30,
        minidumpDir: tmpDir,
        execPowerShell: async () => ({
          faultingDevices: [
            {
              PNPDeviceID: 'PCI\\VEN_10DE&DEV_2704\\4&1A2B',
              Name: 'NVIDIA GeForce RTX 4080',
              PNPClass: 'Display',
              ConfigManagerErrorCode: 43,
            },
          ],
          infByDeviceId: {
            'PCI\\VEN_10DE&DEV_2704\\4&1A2B': 'oem42.inf',
          },
          crashEvents: [
            {
              RecordId: 500,
              ProviderName: 'Display',
              Id: 4101,
              Level: 3,
              TimeCreated: '2026-12-11T10:00:00.000Z',
              Message: 'Display driver nvlddmkm stopped responding and has successfully recovered.',
            },
          ],
          warnings: [],
        }),
      });

      expect(okPayload.status).toBe('ok');
      expect(okPayload.warnings).toEqual([]);
      expect(okPayload.faultingDevices).toHaveLength(1);
      expect(okPayload.faultingDevices[0].infName).toBe('oem42.inf');
      expect(okPayload.crashEvents).toHaveLength(1);
      expect(okPayload.summary.stabilityScore).toBe(79);
      expect(okPayload.summary.status).toBe('critical');

      const partialPayload = await driverHealth.scanDriverHealth({
        platform: 'win32',
        lookbackDays: 7,
        minidumpDir: tmpDir,
        execPowerShell: async () => ({
          faultingDevices: [],
          infByDeviceId: {},
          crashEvents: [],
          warnings: ['Access denied reading Kernel-PnP/Configuration Event Log (non-elevated scan).'],
          checksSucceeded: 3,
        }),
      });
      expect(partialPayload.status).toBe('partial');
      expect(partialPayload.warnings).toHaveLength(1);
      expect(partialPayload.summary.stabilityScore).toBe(100);

      // When every PowerShell check fails AND minidump access fails, report 'unavailable' honestly.
      const blockedPayload = await driverHealth.scanDriverHealth({
        platform: 'win32',
        lookbackDays: 30,
        // Passing a file path instead of a directory triggers a non-ENOENT minidump warning.
        minidumpDir: path.join(tmpDir, 'not-a-dir-file'),
        execPowerShell: async () => ({
          faultingDevices: [],
          infByDeviceId: {},
          crashEvents: [],
          warnings: [
            "Couldn't check hardware errors: Access denied",
            "Couldn't read the System log without administrator access.",
          ],
          checksSucceeded: 0,
        }),
      });
      // When minidumpDir doesn't exist (ENOENT), minidumpResult has no warning, so create a file there to simulate unreadable dir.
      expect(blockedPayload.status).toBe('partial');

      const dummyFile = path.join(tmpDir, 'minidump-blocker-file');
      fs.writeFileSync(dummyFile, 'x', 'utf8');
      const allBlockedPayload = await driverHealth.scanDriverHealth({
        platform: 'win32',
        lookbackDays: 30,
        minidumpDir: dummyFile,
        execPowerShell: async () => ({
          faultingDevices: [],
          infByDeviceId: {},
          crashEvents: [],
          warnings: ["Couldn't check hardware errors: Access denied"],
          checksSucceeded: 0,
        }),
      });
      expect(allBlockedPayload.status).toBe('unavailable');
      expect(allBlockedPayload.error).toMatch(/blocked access/i);

      const linuxPayload = await driverHealth.scanDriverHealth({ platform: 'linux' });
      expect(linuxPayload.status).toBe('unavailable');
      expect(linuxPayload.error).toBe('UNSUPPORTED_PLATFORM');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('src/services/driverHealthService.ts cross-linking & preview', () => {
  const sampleDrivers: DriverItem[] = [
    {
      id: 'drv-gpu-1',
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
    {
      id: 'drv-net-1',
      name: 'Intel(R) Ethernet Controller (3) I225-V',
      busLane: 'PCIe x1',
      category: 'network',
      manufacturer: 'Intel',
      hardwareId: 'PCI\\VEN_8086&DEV_15F3&SUBSYS_00008086&REV_03',
      infFile: 'oem14.inf',
      sha256: 'WUA:demo',
      installedVersion: '2.1.3.3',
      shortInstalledVersion: '2.1.3.3',
      installedDate: '2026-06-01',
      latestVersion: '2.1.4.3',
      shortLatestVersion: '2.1.4.3',
      latestDate: '2026-11-01',
      severity: 'recommended',
      staged: false,
      whqlCertified: true,
      fileSize: '4.2 MB',
      releaseType: 'WHQL Certified',
      releaseNotes: [],
      downloadUrl: '',
      microsoftCatalogUrl: '',
    },
  ];

  it('extracts canonical base HWID prefixes consistently', () => {
    expect(extractBaseHardwareId('pci\\ven_10de&dev_2704&subsys_40701458\\4&1a2b')).toBe(
      'PCI\\VEN_10DE&DEV_2704'
    );
    expect(extractBaseHardwareId('USB\\VID_046D&PID_C52B\\6&123456')).toBe(
      'USB\\VID_046D&PID_C52B'
    );
  });

  it('correlates faulting devices and crash events back to Section 1 DriverItem IDs', () => {
    const raw: DriverHealthScanPayload = {
      scannedAt: '2026-12-12T10:00:00.000Z',
      lookbackDays: 30,
      status: 'ok',
      warnings: [],
      summary: {
        stabilityScore: 79,
        status: 'critical',
        faultingDeviceCount: 1,
        crashEventCount: 2,
        tdrResetCount: 1,
        minidumpCount: 0,
        scoreDeductions: [],
      },
      faultingDevices: [
        {
          deviceId: 'PCI\\VEN_8086&DEV_15F3&SUBSYS_99998086\\4&12345',
          name: 'Ethernet Adapter',
          pnpClass: 'Net',
          status: 'Error',
          errorCode: 10,
          errorSummary: 'Code 10',
          remediationHint: 'Restart',
          severity: 'critical',
        },
      ],
      crashEvents: [
        {
          id: 'tdr-1',
          timestamp: '2026-12-11T10:00:00.000Z',
          source: 'display_tdr',
          provider: 'Display',
          eventId: 4101,
          level: 'warning',
          driverHint: 'nvlddmkm.sys',
          summary: 'Display TDR reset',
          rawMessage: 'Display driver nvlddmkm stopped responding.',
        },
        {
          id: 'pnp-1',
          timestamp: '2026-12-10T10:00:00.000Z',
          source: 'kernel_pnp',
          provider: 'Microsoft-Windows-Kernel-PnP',
          eventId: 411,
          level: 'error',
          driverHint: 'oem14.inf',
          summary: 'Kernel-PnP 411',
          rawMessage: 'Driver Name: oem14.inf',
        },
      ],
      minidumps: [],
    };

    const correlated = correlateHealthWithDrivers(raw, sampleDrivers);
    expect(correlated.faultingDevices[0].matchedDriverId).toBe('drv-net-1');
    expect(correlated.crashEvents[0].matchedDriverId).toBe('drv-gpu-1');
    expect(correlated.crashEvents[1].matchedDriverId).toBe('drv-net-1');
    // Does not mutate input payload
    expect(raw.faultingDevices[0].matchedDriverId).toBeUndefined();
  });

  it('produces a cross-linked browser preview payload', () => {
    const preview = getPreviewDriverHealthPayload(sampleDrivers, 30);
    expect(preview.status).toBe('preview');
    expect(preview.faultingDevices[0].matchedDriverId).toBe('drv-net-1');
    expect(preview.crashEvents[0].matchedDriverId).toBe('drv-gpu-1');
  });

  it('groups repeating crash events by culprit and builds a prioritized plain-English action plan', () => {
    const repeatedPayload: DriverHealthScanPayload = {
      scannedAt: '2026-12-12T12:00:00.000Z',
      lookbackDays: 30,
      status: 'ok',
      warnings: [],
      summary: {
        stabilityScore: 76,
        status: 'degraded',
        faultingDeviceCount: 0,
        crashEventCount: 4,
        tdrResetCount: 3,
        minidumpCount: 0,
        scoreDeductions: [],
      },
      faultingDevices: [],
      crashEvents: [
        {
          id: 'tdr-1',
          timestamp: '2026-12-12T10:00:00.000Z',
          source: 'display_tdr',
          provider: 'Display',
          eventId: 4101,
          level: 'warning',
          driverHint: 'nvlddmkm.sys',
          matchedDriverId: 'drv-gpu-1',
          summary: 'Graphics driver nvlddmkm.sys froze briefly and recovered.',
          rawMessage: 'Display driver nvlddmkm stopped responding.',
        },
        {
          id: 'tdr-2',
          timestamp: '2026-12-11T10:00:00.000Z',
          source: 'display_tdr',
          provider: 'Display',
          eventId: 4101,
          level: 'warning',
          driverHint: 'nvlddmkm.sys',
          matchedDriverId: 'drv-gpu-1',
          summary: 'Graphics driver nvlddmkm.sys froze briefly and recovered.',
          rawMessage: 'Display driver nvlddmkm stopped responding.',
        },
        {
          id: 'tdr-3',
          timestamp: '2026-12-10T10:00:00.000Z',
          source: 'display_tdr',
          provider: 'Display',
          eventId: 4101,
          level: 'warning',
          driverHint: 'nvlddmkm.sys',
          matchedDriverId: 'drv-gpu-1',
          summary: 'Graphics driver nvlddmkm.sys froze briefly and recovered.',
          rawMessage: 'Display driver nvlddmkm stopped responding.',
        },
        {
          id: 'pnp-1',
          timestamp: '2026-12-09T10:00:00.000Z',
          source: 'kernel_pnp',
          provider: 'Microsoft-Windows-Kernel-PnP',
          eventId: 219,
          level: 'warning',
          driverHint: 'WudfRd',
          summary: 'Windows had trouble starting a driver (WudfRd).',
          rawMessage: 'The driver \\Driver\\WudfRd failed to load.',
        },
      ],
      minidumps: [],
    };

    const groups = groupCrashEvents(repeatedPayload.crashEvents);
    expect(groups).toHaveLength(2);
    expect(groups[0].culpritLabel).toBe('nvlddmkm.sys');
    expect(groups[0].count).toBe(3);

    const actions = buildHealthActionPlan(repeatedPayload, sampleDrivers);
    expect(actions).toHaveLength(2);
    // 3× Display TDR is critical priority and detects available update for drv-gpu-1
    expect(actions[0].priority).toBe('critical');
    expect(actions[0].occurrences).toBe(3);
    expect(actions[0].matchedDriverId).toBe('drv-gpu-1');
    expect(actions[0].hasAvailableUpdate).toBe(true);
    expect(actions[0].steps.length).toBeGreaterThanOrEqual(2);
    // Single WudfRd 219 load warning is low-impact monitor
    expect(actions[1].priority).toBe('monitor');
    expect(actions[1].isKnownBenign).toBe(true);
    expect(actions[1].whatItMeans).toContain('harmless');
  });

  it('recognizes benign Windows drivers (dam & WudfRd), ignores them, and restores score to 100', () => {
    const benignPayload: DriverHealthScanPayload = {
      scannedAt: '2026-12-12T12:00:00.000Z',
      lookbackDays: 30,
      status: 'ok',
      warnings: [],
      summary: {
        stabilityScore: 92,
        status: 'degraded',
        faultingDeviceCount: 0,
        crashEventCount: 2,
        tdrResetCount: 0,
        minidumpCount: 0,
        scoreDeductions: [{ reason: '2 drivers failed to start', points: 8 }],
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
        {
          id: 'pnp-219-wudfrd',
          timestamp: '2026-12-12T08:01:00.000Z',
          source: 'kernel_pnp',
          provider: 'Microsoft-Windows-Kernel-PnP',
          eventId: 219,
          level: 'warning',
          driverHint: 'WudfRd',
          summary: 'Windows had trouble starting a driver (WudfRd).',
          rawMessage: 'The driver \\Driver\\WudfRd failed to load.',
        },
      ],
      minidumps: [],
    };

    const actions = buildHealthActionPlan(benignPayload, sampleDrivers);
    expect(actions).toHaveLength(2);
    expect(actions.every((a) => a.isKnownBenign)).toBe(true);
    expect(actions.every((a) => a.priority === 'monitor')).toBe(true);
    expect(actions.some((a) => a.whatItMeans.includes('Desktop Activity Moderator'))).toBe(true);

    const rules = actions.map((a) => ({
      ...a.ignoreRule!,
      ignoredAt: '2026-12-12T12:05:00.000Z',
    }));

    const effective = applyIgnoredHealthRules(benignPayload, rules);
    expect(effective.hiddenEventCount).toBe(2);
    expect(effective.payload.crashEvents).toHaveLength(0);
    expect(effective.payload.summary.stabilityScore).toBe(100);
    expect(effective.payload.summary.status).toBe('healthy');
    expect(effective.payload.summary.scoreDeductions).toEqual([]);
  });

  it('launches Device Manager and System Protection via safe ShellExecute helper instead of raw spawn(mmc.exe)', () => {
    const mainSrc = fs.readFileSync(
      path.resolve(__dirname, '..', '..', 'electron', 'main.cjs'),
      'utf8'
    );
    const codeOnly = mainSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(codeOnly).not.toMatch(/spawn\(\s*['"]mmc\.exe['"]/);
    expect(codeOnly).not.toMatch(/spawn\(\s*['"]SystemPropertiesProtection\.exe['"]/);
    expect(codeOnly).toContain('launchWindowsSystemTool');
    expect(codeOnly).toContain('shell.openPath');
  });
});
