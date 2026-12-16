/**
 * @fileoverview Offline unit tests for Section 4 Core Engine:
 * `electron/appKnowledgeBase.cjs` and `electron/appManager.cjs`.
 *
 * Covers curated & layered classification, Win32/MSI + Store + Winget
 * deduplication, protected-app gating, uninstall execution planning, and
 * leftover path traversal / shared-vendor / overlap / symlink / isolated-tmpdir
 * cleanup verification without executing real Windows uninstallers.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const kb = require('../../electron/appKnowledgeBase.cjs');
const appManager = require('../../electron/appManager.cjs');

// Reset module-level in-memory app & leftover scan caches so tests stay isolated.
afterEach(() => {
  appManager.__setTestCaches();
});

describe('electron/appKnowledgeBase.cjs offline layered classification', () => {
  it('classifies shared runtimes, driver suites, OEM bloatware, and popular apps accurately', () => {
    const vcpp = kb.classifyAndExplainApp({
      name: 'Microsoft Visual C++ 2015-2022 Redistributable (x64) - 14.40.33810',
      publisher: 'Microsoft Corporation',
      source: 'win32',
    });
    expect(vcpp.safetyTier).toBe('shared_runtime');
    expect(vcpp.isProtectedSystemApp).toBe(false);
    expect(vcpp.explanation.confidence).toBe('curated');

    const nvidia = kb.classifyAndExplainApp({
      name: 'NVIDIA Graphics Driver 566.36',
      publisher: 'NVIDIA Corporation',
      source: 'win32',
    });
    expect(nvidia.safetyTier).toBe('driver_suite');
    expect(nvidia.matchedDriverHint).toBe('NVIDIA');
    expect(nvidia.explanation.confidence).toBe('curated');

    const mcafee = kb.classifyAndExplainApp({
      name: 'McAfee LiveSafe',
      publisher: 'McAfee, LLC',
      source: 'win32',
    });
    expect(mcafee.safetyTier).toBe('bloatware_oem');
    expect(mcafee.category).toBe('bloatware');

    const chrome = kb.classifyAndExplainApp({
      name: 'Google Chrome',
      publisher: 'Google LLC',
      source: 'winget_matched',
    });
    expect(chrome.safetyTier).toBe('safe_to_remove');
    expect(chrome.category).toBe('browser');
  });

  it('protects OS-critical Store packages and non-removable / framework packages by default', () => {
    const storeCore = kb.classifyAndExplainApp({
      name: 'Microsoft Store',
      publisher: 'Microsoft Corporation',
      source: 'store_appx',
      appxPackageFullName: 'Microsoft.WindowsStore_22408.1401.3.0_x64__8wekyb3d8bbwe',
      appxName: 'Microsoft.WindowsStore',
    });
    expect(storeCore.safetyTier).toBe('system_critical');
    expect(storeCore.isProtectedSystemApp).toBe(true);

    const frameworkFlag = kb.classifyAndExplainApp({
      name: 'Some Internal Framework',
      source: 'store_appx',
      isFramework: true,
    });
    expect(frameworkFlag.safetyTier).toBe('system_critical');
    expect(frameworkFlag.isProtectedSystemApp).toBe(true);
  });

  it('falls back cleanly to PE FileDescription metadata and then honest unknown guidance', () => {
    const metaApp = kb.classifyAndExplainApp({
      name: 'Acme CAD Plotter',
      publisher: 'Acme Instruments',
      source: 'win32',
      fileDescription: 'Vector blueprint plotting and spooling tool for USB plotters',
    });
    expect(metaApp.safetyTier).toBe('unknown');
    expect(metaApp.explanation.confidence).toBe('metadata');
    expect(metaApp.explanation.summary).toContain('Vector blueprint plotting');

    const unknownApp = kb.classifyAndExplainApp({
      name: 'Mystery Utility 1.0',
      publisher: 'Unknown Vendor',
      source: 'win32',
    });
    expect(unknownApp.safetyTier).toBe('unknown');
    expect(unknownApp.explanation.confidence).toBe('unknown');
    expect(unknownApp.explanation.removalImpact).toMatch(/double-check/i);
  });
});

describe('electron/appManager.cjs parsing, deduplication & uninstall planning', () => {
  it('parses winget list output cleanly despite spinner frames and ARP pseudo-IDs', () => {
    const raw = [
      '   - \r   \\ \rName                             Id                          Version        Source',
      '-------------------------------------------------------------------------------------',
      'Google Chrome                    Google.Chrome               131.0.6778.86  winget',
      '7-Zip 24.08 (x64)                7zip.7zip                   24.08          winget',
      'Legacy Tool                      ARP\\Machine\\X64\\Legacy     1.0.0',
      '2 upgrades available.',
    ].join('\r\n');

    const rows = appManager.parseWingetListOutput(raw);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({
      name: 'Google Chrome',
      id: 'Google.Chrome',
      version: '131.0.6778.86',
      source: 'winget',
    });
    expect(rows[1].id).toBe('7zip.7zip');
  });

  it('deduplicates Win32 + MSI + Winget entries and hides protected system apps unless requested', () => {
    const sampleInput = {
      win32Apps: [
        {
          DisplayName: 'Google Chrome',
          Publisher: 'Google LLC',
          DisplayVersion: '131.0.6778.86',
          InstallDate: '20261110',
          EstimatedSize: 450000,
          InstallLocation: 'C:\\Program Files\\Google\\Chrome\\Application',
          UninstallString: '"C:\\Program Files\\Google\\Chrome\\Application\\setup.exe" --uninstall',
          Hive: 'HKLM64',
          RegistryKeyName: 'Google Chrome',
        },
        {
          // Duplicate 32-bit key with less metadata should merge cleanly
          DisplayName: 'Google Chrome',
          Publisher: 'Google LLC',
          DisplayVersion: '131.0.6778.86',
          UninstallString: '"C:\\Program Files\\Google\\Chrome\\Application\\setup.exe" --uninstall',
          QuietUninstallString:
            '"C:\\Program Files\\Google\\Chrome\\Application\\setup.exe" --uninstall --force-uninstall',
          Hive: 'HKLM32',
          RegistryKeyName: 'Google Chrome',
        },
      ],
      storeApps: [
        {
          Name: 'Microsoft.WindowsStore',
          DisplayName: 'Microsoft Store',
          PackageFullName: 'Microsoft.WindowsStore_22408.1401.3.0_x64__8wekyb3d8bbwe',
          Publisher: 'CN=Microsoft Corporation',
          Version: '22408.1401.3.0',
          InstallLocation: 'C:\\Program Files\\WindowsApps\\Microsoft.WindowsStore',
          IsFramework: false,
          NonRemovable: true,
        },
        {
          Name: 'Microsoft.BingNews',
          DisplayName: 'Microsoft News',
          PackageFullName: 'Microsoft.BingNews_4.55.0.0_x64__8wekyb3d8bbwe',
          Publisher: 'CN=Microsoft Corporation',
          Version: '4.55.0.0',
          IsFramework: false,
          NonRemovable: false,
        },
      ],
      wingetEntries: [
        { name: 'Google Chrome', id: 'Google.Chrome', version: '131.0.6778.86', source: 'winget' },
      ],
    };

    const hiddenRes = appManager.reconcileDiscoveredApps({
      ...sampleInput,
      includeSystemApps: false,
    });
    expect(hiddenRes.publicApps).toHaveLength(2);
    expect(hiddenRes.protectedHiddenCount).toBe(1);

    const chrome = hiddenRes.publicApps.find((a: { name: string }) => a.name === 'Google Chrome');
    expect(chrome.source).toBe('winget_matched');
    expect(chrome.wingetId).toBe('Google.Chrome');
    expect(chrome.installDate).toBe('2026-11-10');
    expect(chrome.estimatedSizeBytes).toBe(450000 * 1024);
    expect(chrome.id).toMatch(/^app_[a-f0-9]{16}$/);
    // Security check: raw uninstall command strings must NEVER leak onto public items.
    expect('uninstallString' in chrome).toBe(false);
    expect('quietUninstallString' in chrome).toBe(false);

    // Even when protected apps are hidden, their InstallLocation stays tracked for overlap checks.
    expect(hiddenRes.allInstallLocations).toContain(
      'c:\\program files\\windowsapps\\microsoft.windowsstore'
    );

    const shownRes = appManager.reconcileDiscoveredApps({
      ...sampleInput,
      includeSystemApps: true,
    });
    expect(shownRes.publicApps).toHaveLength(3);
    expect(shownRes.protectedHiddenCount).toBe(0);
  });

  it('blocks uninstalling protected system_critical apps unless allowProtectedOverride is true', async () => {
    appManager.__setTestCaches({
      apps: [
        {
          id: 'app_critical00000001',
          publicItem: {
            id: 'app_critical00000001',
            name: 'Microsoft Store',
            source: 'store_appx',
            safetyTier: 'system_critical',
            isProtectedSystemApp: true,
          },
          appxPackageFullName: 'Microsoft.WindowsStore_22408.1401.3.0_x64__8wekyb3d8bbwe',
        },
      ],
    });

    const blocked = await appManager.uninstallApps({
      appIds: ['app_critical00000001'],
      silent: true,
      createRestorePoint: false,
      allowProtectedOverride: false,
    });

    expect(blocked.success).toBe(false);
    expect(blocked.error).toBe('NO_ELIGIBLE_TARGETS');
    expect(blocked.outcomes[0].status).toBe('skipped');
    expect(blocked.outcomes[0].message).toMatch(/Protected Windows system package/i);
  });

  it('rejects unknown renderer-supplied appIds and parses unquoted Win32 uninstall paths safely', async () => {
    const unknownRes = await appManager.uninstallApps({
      appIds: ['C:\\Windows\\System32\\cmd.exe /c del *'],
      silent: true,
      createRestorePoint: false,
    });
    expect(unknownRes.success).toBe(false);
    expect(unknownRes.outcomes[0].status).toBe('skipped');

    const parsedUnquoted = appManager.parseUninstallCommandLine(
      'C:\\Program Files (x86)\\Example Tool\\unins000.exe /SILENT'
    );
    expect(parsedUnquoted).toEqual({
      exePath: 'C:\\Program Files (x86)\\Example Tool\\unins000.exe',
      args: '/SILENT',
    });

    expect(
      appManager.parseUninstallCommandLine('C:\\bad.exe & calc.exe')
    ).toEqual({
      exePath: 'C:\\bad.exe',
      args: '& calc.exe',
    });
    expect(appManager.parseUninstallCommandLine('"C:\\bad&evil.exe" /S')).toBeNull();
  });

  it('plans Winget silent, MSI /x, Inno Setup quiet, and Store AppX uninstalls cleanly', () => {
    const wingetPlan = appManager.planUninstallExecution(
      {
        publicItem: { source: 'winget_matched' },
        wingetId: 'Google.Chrome',
        hive: 'HKLM64',
      },
      { silent: true }
    );
    expect(wingetPlan).toMatchObject({ method: 'winget', wingetId: 'Google.Chrome', silent: true });

    const msiPlan = appManager.planUninstallExecution(
      {
        publicItem: { source: 'msi' },
        msiProductCode: '{12345678-1234-1234-1234-1234567890AB}',
        hive: 'HKLM64',
      },
      { silent: true }
    );
    expect(msiPlan).toMatchObject({
      method: 'msiexec',
      msiProductCode: '{12345678-1234-1234-1234-1234567890AB}',
      requiresElevation: true,
    });

    const innoPlan = appManager.planUninstallExecution(
      {
        publicItem: { source: 'win32' },
        uninstallString: '"C:\\Users\\me\\AppData\\Local\\MyApp\\unins000.exe"',
        hive: 'HKCU',
      },
      { silent: true }
    );
    expect(innoPlan).toMatchObject({
      method: 'uninstaller',
      requiresElevation: false,
      args: '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART',
    });
  });
});

describe('electron/appManager.cjs leftover path safety & isolated tmpdir cleanup', () => {
  it('rejects traversal, UNC paths, drive roots, Windows dirs, shared vendor roots, and overlapping active apps', () => {
    const fakeEnv = {
      SystemRoot: 'C:\\Windows',
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      ProgramData: 'C:\\ProgramData',
      LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
      APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming',
      USERPROFILE: 'C:\\Users\\Alice',
    };

    expect(
      appManager.validateLeftoverPath('C:\\Users\\Alice\\AppData\\Local\\..\\Roaming\\Foo', {
        kind: 'appdata_local',
        env: fakeEnv,
        skipFsCheck: true,
      }).safe
    ).toBe(false);

    expect(
      appManager.validateLeftoverPath('\\\\fileserver\\share\\App', {
        kind: 'install_dir',
        env: fakeEnv,
        skipFsCheck: true,
      }).safe
    ).toBe(false);

    expect(
      appManager.validateLeftoverPath('C:\\', {
        kind: 'install_dir',
        env: fakeEnv,
        skipFsCheck: true,
      }).safe
    ).toBe(false);

    expect(
      appManager.validateLeftoverPath('C:\\Windows\\System32\\MyApp', {
        kind: 'install_dir',
        env: fakeEnv,
        skipFsCheck: true,
      }).safe
    ).toBe(false);

    // Shared vendor root (%APPDATA%\Microsoft, %LOCALAPPDATA%\Google) MUST be rejected.
    expect(
      appManager.validateLeftoverPath('C:\\Users\\Alice\\AppData\\Roaming\\Microsoft', {
        kind: 'appdata_roaming',
        env: fakeEnv,
        skipFsCheck: true,
      }).safe
    ).toBe(false);

    expect(
      appManager.validateLeftoverPath('C:\\Users\\Alice\\AppData\\Local\\Google', {
        kind: 'appdata_local',
        env: fakeEnv,
        skipFsCheck: true,
      }).safe
    ).toBe(false);

    // Overlap with another currently installed app MUST be rejected.
    expect(
      appManager.validateLeftoverPath('C:\\Program Files\\SharedSuite', {
        kind: 'install_dir',
        env: fakeEnv,
        activeInstallLocations: ['C:\\Program Files\\SharedSuite\\ComponentB'],
        skipFsCheck: true,
      }).safe
    ).toBe(false);

    // Specific standalone app folder in %LOCALAPPDATA% is allowed.
    expect(
      appManager.validateLeftoverPath('C:\\Users\\Alice\\AppData\\Local\\OldStandaloneApp', {
        kind: 'appdata_local',
        env: fakeEnv,
        activeInstallLocations: ['C:\\Program Files\\OtherApp'],
        skipFsCheck: true,
      }).safe
    ).toBe(true);
  });

  it('discovers, previews (dryRun), and removes leftovers cleanly inside an isolated tmpdir', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-apps-test-'));
    try {
      const localAppData = path.join(tmpRoot, 'AppData', 'Local');
      const roamingAppData = path.join(tmpRoot, 'AppData', 'Roaming');
      const programData = path.join(tmpRoot, 'ProgramData');
      const appLocalDir = path.join(localAppData, 'SampleNoteApp');
      const sharedMicrosoftDir = path.join(roamingAppData, 'Microsoft');

      fs.mkdirSync(appLocalDir, { recursive: true });
      fs.mkdirSync(sharedMicrosoftDir, { recursive: true });
      fs.writeFileSync(path.join(appLocalDir, 'cache.dat'), Buffer.alloc(2048, 0x41));
      fs.writeFileSync(path.join(sharedMicrosoftDir, 'keep.dat'), Buffer.alloc(512, 0x42));

      const fakeEnv = {
        SystemRoot: 'C:\\Windows',
        ProgramFiles: path.join(tmpRoot, 'Program Files'),
        'ProgramFiles(x86)': path.join(tmpRoot, 'Program Files (x86)'),
        ProgramData: programData,
        LOCALAPPDATA: localAppData,
        APPDATA: roamingAppData,
        USERPROFILE: tmpRoot,
      };

      const found = appManager.discoverAppLeftovers(
        { appId: 'app_1234567890abcdef', appName: 'SampleNoteApp' },
        { env: fakeEnv, activeInstallLocations: [] }
      );

      expect(found).toHaveLength(1);
      expect(found[0].candidate.kind).toBe('appdata_local');
      expect(found[0].candidate.sizeBytes).toBe(2048);
      expect(found[0].candidate.fileCount).toBe(1);

      // Seed server leftover cache and run dryRun first.
      appManager.__setTestCaches({ leftovers: found });
      const preview = await appManager.cleanAppLeftovers(
        { leftoverIds: [found[0].candidate.id], dryRun: true },
        { env: fakeEnv }
      );
      expect(preview.dryRun).toBe(true);
      expect(preview.totalBytesFreed).toBe(2048);
      expect(fs.existsSync(appLocalDir)).toBe(true); // Untouched by dryRun!

      // Execute live cleanup of verified leftover ID.
      const cleaned = await appManager.cleanAppLeftovers(
        { leftoverIds: [found[0].candidate.id], dryRun: false },
        { env: fakeEnv }
      );
      expect(cleaned.success).toBe(true);
      expect(cleaned.totalBytesFreed).toBe(2048);
      expect(cleaned.totalItemsRemoved).toBe(1);
      expect(fs.existsSync(appLocalDir)).toBe(false);
      // Shared Microsoft folder remained completely untouched.
      expect(fs.existsSync(path.join(sharedMicrosoftDir, 'keep.dat'))).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('clears read-only file attributes and routes Program Files / ProgramData leftovers through elevated cleanup', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-apps-elev-'));
    try {
      const progFiles = path.join(tmpRoot, 'Program Files');
      const localAppData = path.join(tmpRoot, 'AppData', 'Local');
      const appReadOnlyDir = path.join(localAppData, 'ReadOnlyApp');
      const adminAppDir = path.join(progFiles, 'AdminLeftoverApp');

      fs.mkdirSync(appReadOnlyDir, { recursive: true });
      fs.mkdirSync(adminAppDir, { recursive: true });

      const roFile = path.join(appReadOnlyDir, 'locked-attr.dat');
      fs.writeFileSync(roFile, Buffer.alloc(1024, 0x55));
      fs.chmodSync(roFile, 0o444); // Read-only file in user space

      const adminFile = path.join(adminAppDir, 'engine.dll');
      fs.writeFileSync(adminFile, Buffer.alloc(4096, 0x66));

      const fakeEnv = {
        SystemRoot: 'C:\\Windows',
        ProgramFiles: progFiles,
        'ProgramFiles(x86)': path.join(tmpRoot, 'Program Files (x86)'),
        ProgramData: path.join(tmpRoot, 'ProgramData'),
        LOCALAPPDATA: localAppData,
        APPDATA: path.join(tmpRoot, 'AppData', 'Roaming'),
        USERPROFILE: tmpRoot,
      };

      expect(appManager.isAdminLeftoverPath(adminAppDir, fakeEnv)).toBe(true);
      expect(appManager.isAdminLeftoverPath(appReadOnlyDir, fakeEnv)).toBe(false);

      // Read-only user file should delete cleanly without falsely reporting skippedLocked.
      const roStats = appManager.deleteVerifiedPathSafe(appReadOnlyDir);
      expect(roStats.itemsRemoved).toBe(1);
      expect(roStats.skippedLocked).toBe(0);
      expect(roStats.rootRemoved).toBe(true);
      expect(fs.existsSync(appReadOnlyDir)).toBe(false);

      // Program Files leftover should invoke runElevatedScript and report honest UAC cancellation if declined.
      const foundAdmin = appManager.discoverAppLeftovers(
        { appId: 'app_admin01', appName: 'AdminLeftoverApp', installLocation: adminAppDir },
        { env: fakeEnv, activeInstallLocations: [] }
      );
      expect(foundAdmin).toHaveLength(1);
      appManager.__setTestCaches({ leftovers: foundAdmin });

      let elevatedCalls = 0;
      const canceledRes = await appManager.cleanAppLeftovers(
        { leftoverIds: [foundAdmin[0].candidate.id], dryRun: false },
        {
          env: fakeEnv,
          runElevatedScript: async () => {
            elevatedCalls += 1;
            return { error: new Error('Canceled'), stderr: 'canceled by the user', canceled: true };
          },
        }
      );

      expect(elevatedCalls).toBe(1);
      expect(canceledRes.canceledByUser).toBe(true);
      expect(canceledRes.error).toBe('UAC_CANCELED');
      expect(canceledRes.totalSkippedLocked).toBe(0);
      expect(canceledRes.outcomes[0].message).toMatch(/Administrator permission was canceled/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
