/**
 * @fileoverview Regression tests validating every embedded/generated PowerShell
 * script in `electron/` against static syntax hazards (such as `$var:` colon
 * typos) and Windows PowerShell's native AST parser (`Parser::ParseFile`).
 *
 * Strictly offline and read-only — never executes any PowerShell payloads.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const driverHealth = require('../../electron/driverHealth.cjs');
const diskCleaner = require('../../electron/diskCleaner.cjs');
const appManager = require('../../electron/appManager.cjs');
const utils = require('../../electron/utils.cjs');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function extractAllPowerShellScripts(): Array<{ name: string; script: string }> {
  const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'main.cjs'), 'utf8');
  const healthSrc = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'driverHealth.cjs'), 'utf8');

  const scanMatch = /const psScript = `([\s\S]*?)\r?\n  `;/.exec(mainSrc);
  const elevMatch = /const elevatedScript = `([\s\S]*?)\r?\n`;/.exec(mainSrc);
  const infMatch = /const psInfScript = `([\s\S]*?)\r?\n`;/.exec(mainSrc);
  const restartMatch = /const psScript = `([\s\S]*?)\r?\n`;/.exec(healthSrc);

  expect(scanMatch, 'scan-pc-drivers psScript should be extractable').not.toBeNull();
  expect(elevMatch, 'install-windows-drivers elevatedScript should be extractable').not.toBeNull();
  expect(infMatch, 'install-local-inf psInfScript should be extractable').not.toBeNull();
  expect(restartMatch, 'restartPnpDevice psScript should be extractable').not.toBeNull();

  const elevatedUnescaped = elevMatch![1].replace(/\\`/g, '`').replace(/\\\\/g, '\\');
  const infSample = infMatch![1]
    .replace(/\$\{safeInf\}/g, 'C:\\temp\\drv.inf')
    .replace(/\$\{safeOut\}/g, 'C:\\temp\\out.txt')
    .replace(/\$\{expectedInfSha256\}/g, 'a'.repeat(64))
    .replace(/\$\{doRestorePs\}/g, '$true')
    .replace(/\\`/g, '`');
  const restartSample = restartMatch![1]
    .replace(/\$\{safeId\}/g, 'PCI\\VEN_8086&DEV_15F3\\0000')
    .replace(/\$\{safeOut\}/g, 'C:\\temp\\out.txt')
    .replace(/\\`/g, '`');

  return [
    { name: 'main.cjs::scan-pc-drivers', script: scanMatch![1] },
    { name: 'main.cjs::install-windows-drivers', script: elevatedUnescaped },
    { name: 'main.cjs::install-local-inf', script: infSample },
    {
      name: 'utils.cjs::buildVerifiedElevatedBootstrapScript',
      script: utils.buildVerifiedElevatedBootstrapScript('C:\\Temp\\job.ps1', 'a'.repeat(64), [
        { path: 'C:\\Temp\\config.json', sha256: 'b'.repeat(64) },
      ]),
    },
    {
      name: 'driverHealth.cjs::buildHealthScanPowerShellScript',
      script: driverHealth.buildHealthScanPowerShellScript(30),
    },
    { name: 'driverHealth.cjs::restartPnpDevice', script: restartSample },
    {
      name: 'diskCleaner.cjs::buildDiskScanPowerShellScript',
      script: diskCleaner.buildDiskScanPowerShellScript(),
    },
    {
      name: 'diskCleaner.cjs::buildElevatedMeasureScript',
      script: diskCleaner.buildElevatedMeasureScript({
        resultJsonPath: 'C:\\Temp\\measure.json',
        dirs: ['C:\\Windows\\Temp', 'C:\\Windows\\Minidump'],
      }),
    },
    {
      name: 'diskCleaner.cjs::buildElevatedCleanupScript',
      script: diskCleaner.buildElevatedCleanupScript({
        resultJsonPath: 'C:\\Temp\\result.json',
        windowsTempDirs: ['C:\\Windows\\Temp'],
        crashSystemDirs: ['C:\\Windows\\Minidump'],
        windowsUpdateDirs: ['C:\\Windows\\SoftwareDistribution\\Download'],
        staleDriverItems: [{ id: 'oem12.inf', publishedInfName: 'oem12.inf', sizeBytes: 1024 }],
      }),
    },
    {
      name: 'appManager.cjs::buildAppScanPowerShellScript',
      script: appManager.buildAppScanPowerShellScript(),
    },
    {
      name: 'appManager.cjs::buildRestorePointPowerShellScript',
      script: appManager.buildRestorePointPowerShellScript('C:\\Temp\\rp.json'),
    },
    {
      name: 'appManager.cjs::buildUninstallStepPowerShellScript(msiexec)',
      script: appManager.buildUninstallStepPowerShellScript({
        resultJsonPath: 'C:\\Temp\\step.json',
        method: 'msiexec',
        msiProductCode: '{12345678-1234-1234-1234-1234567890AB}',
        silent: true,
      }),
    },
    {
      name: 'appManager.cjs::buildUninstallStepPowerShellScript(winget)',
      script: appManager.buildUninstallStepPowerShellScript({
        resultJsonPath: 'C:\\Temp\\step.json',
        method: 'winget',
        wingetId: 'Google.Chrome',
        silent: true,
      }),
    },
    {
      name: 'appManager.cjs::buildUninstallStepPowerShellScript(appx)',
      script: appManager.buildUninstallStepPowerShellScript({
        resultJsonPath: 'C:\\Temp\\step.json',
        method: 'appx',
        appxPackageFullName: 'Microsoft.BingNews_4.55.62231.0_x64__8wekyb3d8bbwe',
      }),
    },
    {
      name: 'appManager.cjs::buildUninstallStepPowerShellScript(uninstaller)',
      script: appManager.buildUninstallStepPowerShellScript({
        resultJsonPath: 'C:\\Temp\\step.json',
        method: 'uninstaller',
        exePath: 'C:\\Program Files\\ExampleApp\\unins000.exe',
        args: '/VERYSILENT /NORESTART',
        silent: true,
      }),
    },
    {
      name: 'appManager.cjs::buildElevatedLeftoverCleanupScript',
      script: appManager.buildElevatedLeftoverCleanupScript({
        resultJsonPath: 'C:\\Temp\\leftover-result.json',
        targets: [
          { leftoverId: 'lft_001', path: 'C:\\Program Files\\OldApp', isFile: false },
          {
            leftoverId: 'lft_002',
            path: 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\OldApp.lnk',
            isFile: true,
          },
        ],
      }),
    },
  ];
}

describe('Embedded PowerShell script syntax & safety validation', () => {
  it('contains no invalid PowerShell `$var:` drive-qualifier syntax in any generated script', () => {
    const allowedScopes = new Set(['env', 'script', 'global', 'local', 'private', 'using', 'null']);
    const scripts = extractAllPowerShellScripts();

    for (const { name, script } of scripts) {
      const badMatches = [...script.matchAll(/\$([A-Za-z_][A-Za-z0-9_]*):/g)]
        .map((m) => m[1])
        .filter((v) => !allowedScopes.has(v.toLowerCase()));
      expect(badMatches, `${name} had invalid $var: references`).toEqual([]);
    }
  });

  it(
    'passes native Windows PowerShell AST Parser::ParseFile with zero errors for every script',
    () => {
      if (process.platform !== 'win32') return;

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-ps-ast-'));
      try {
        const scripts = extractAllPowerShellScripts();
        const fileEntries = scripts.map(({ name, script }, i) => {
          const psPath = path.join(tmpDir, `script-${i}.ps1`);
          fs.writeFileSync(psPath, script, 'utf8');
          return { name, psPath };
        });

        // Parse every script in a single powershell.exe process to avoid repeated
        // cold-start overhead on CI runners.
        const entriesPs = fileEntries
          .map(
            ({ name, psPath }) =>
              `@{ name = '${name.replace(/'/g, "''")}'; path = '${psPath.replace(/'/g, "''")}' }`
          )
          .join(', ');

        const checker = [
          `$items = @(${entriesPs})`,
          `$results = @()`,
          `foreach ($it in $items) {`,
          `  $tokens = $null`,
          `  $errors = $null`,
          `  [void][System.Management.Automation.Language.Parser]::ParseFile($it.path, [ref]$tokens, [ref]$errors)`,
          `  $errMsgs = @($errors | ForEach-Object { "$($_.Extent.StartLineNumber): $($_.Message)" })`,
          `  $results += [PSCustomObject]@{ name = $it.name; errors = $errMsgs }`,
          `}`,
          `$results | ConvertTo-Json -Depth 4 -Compress`,
        ].join('\n');

        const encoded = Buffer.from(checker, 'utf16le').toString('base64');
        const out = execFileSync('powershell.exe', ['-NoProfile', '-EncodedCommand', encoded], {
          encoding: 'utf8',
          windowsHide: true,
        })
          .trim()
          .replace(/^\uFEFF/, '');

        const parsed = JSON.parse(out);
        const rows = Array.isArray(parsed) ? parsed : [parsed];
        expect(rows).toHaveLength(scripts.length);
        for (const row of rows) {
          expect(row.errors ?? [], `${row.name} should parse cleanly in PowerShell`).toEqual([]);
        }
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    30_000
  );
});
