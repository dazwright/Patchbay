/**
 * @fileoverview Security hardening unit & regression tests for PatchBay.
 *
 * Verifies URL allowlists, HTTPS enforcement, BitTorrent interior SHA-1 piece
 * hashing, UAC TOCTOU bootstrapper generation, SDIO opt-in discipline, local
 * agent CORS/token authentication, and Electron sandbox/CSP invariants.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  buildWindowsInstallerBat,
  sanitizeAgentOrigin,
} from '../../src/services/localAgent';

const require = createRequire(import.meta.url);
const utils = require('../../electron/utils.cjs');
const sdio = require('../../electron/sdio.cjs');
const appManager = require('../../electron/appManager.cjs');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

describe('Security hardening: URL, Catalog, and Winget allowlists', () => {
  it('enforces HTTPS-only external URLs and strict ms-settings allowlist', () => {
    expect(utils.isSafeExternalUrl('https://www.nvidia.com/Download/index.aspx')).toBe(true);
    expect(utils.isSafeExternalUrl('http://example.com')).toBe(false);
    expect(utils.isSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(utils.isSafeExternalUrl('file:///C:/Windows/System32/cmd.exe')).toBe(false);
    expect(utils.isSafeExternalUrl('https://user:pass@example.com')).toBe(false);
    expect(utils.isSafeExternalUrl('ms-settings:windowsupdate')).toBe(false);
    expect(utils.isSafeExternalUrl('ms-settings:windowsupdate', { allowMsSettings: true })).toBe(true);
    expect(utils.isSafeExternalUrl('ms-settings:foo/../../bar', { allowMsSettings: true })).toBe(false);
  });

  it('accepts only official Microsoft Update Catalog CDN domains and upgrades to HTTPS', () => {
    const okHttp = utils.normalizeTrustedMicrosoftCatalogCabUrl(
      'http://catalog.s.download.windowsupdate.com/c/msdownload/update/driver/drvs/2025/01/test_1234.cab'
    );
    expect(okHttp.valid).toBe(true);
    expect(okHttp.httpsUrl?.startsWith('https://catalog.s.download.windowsupdate.com/')).toBe(true);

    const okDelivery = utils.normalizeTrustedMicrosoftCatalogCabUrl(
      'https://catalog.sf.dl.delivery.mp.microsoft.com/filestreamingservice/files/abc.cab'
    );
    expect(okDelivery.valid).toBe(true);

    expect(
      utils.normalizeTrustedMicrosoftCatalogCabUrl('https://evil.example.com/driver.cab').valid
    ).toBe(false);
    expect(
      utils.normalizeTrustedMicrosoftCatalogCabUrl(
        'https://catalog.s.download.windowsupdate.com.evil.test/driver.cab'
      ).valid
    ).toBe(false);
    expect(
      utils.normalizeTrustedMicrosoftCatalogCabUrl(
        'https://catalog.s.download.windowsupdate.com/setup.exe'
      ).valid
    ).toBe(false);
  });

  it('parses only strict winget upgrade/install package ID commands without extra flags', () => {
    expect(utils.parseSafeWingetCommand('winget upgrade --id Nvidia.GeForceExperience')).toEqual({
      action: 'upgrade',
      packageId: 'Nvidia.GeForceExperience',
    });
    expect(utils.parseSafeWingetCommand('winget install Intel.DriverAndSupportAssistant')).toEqual({
      action: 'install',
      packageId: 'Intel.DriverAndSupportAssistant',
    });

    expect(utils.parseSafeWingetCommand('winget install Evil.Pkg --source custom')).toBeNull();
    expect(utils.parseSafeWingetCommand('winget install Evil.Pkg --manifest C:\\x.yaml')).toBeNull();
    expect(utils.parseSafeWingetCommand('winget upgrade --id Foo.Bar & calc.exe')).toBeNull();
    expect(utils.parseSafeWingetCommand('winget search anything')).toBeNull();
    expect(utils.parseSafeWingetCommand('winget install nodot')).toBeNull();
  });
});

describe('Security hardening: SDIO WebSeed HTTPS, torrent SHA-1 pieces, and opt-in', () => {
  it('filters WebSeed mirrors strictly to HTTPS on trusted SDIO domains', () => {
    const filtered = sdio.filterTrustedWebSeedBases([
      'http://www.glenn.delahoy.com/downloads/sdio/webseed/',
      'https://www.glenn.delahoy.com/downloads/sdio/webseed',
      'http://untrusted-mirror.example.org/sdio/',
      'https://evil.example.com/sdio/',
      'https://user:pass@www.glenn.delahoy.com/sdio/',
    ]);

    expect(filtered).toEqual(['https://www.glenn.delahoy.com/downloads/sdio/webseed/']);
    expect(filtered.every((u: string) => u.startsWith('https://'))).toBe(true);
  });

  it('verifies BitTorrent interior SHA-1 pieces and rejects tampered bytes', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-piece-test-'));
    try {
      const pieceLength = 1024;
      const prefixBytes = Buffer.alloc(300, 0x11);
      const fileData = Buffer.concat([
        Buffer.alloc(724, 0x22), // finishes piece 0
        Buffer.alloc(1024, 0x33), // full interior piece 1
        Buffer.alloc(1024, 0x44), // full interior piece 2
        Buffer.alloc(200, 0x55), // partial tail piece 3
      ]);
      const fullStream = Buffer.concat([prefixBytes, fileData, Buffer.alloc(824, 0x66)]);

      const pieceHashes: Buffer[] = [];
      for (let off = 0; off < fullStream.length; off += pieceLength) {
        const slice = fullStream.subarray(off, off + pieceLength);
        pieceHashes.push(crypto.createHash('sha1').update(slice).digest());
      }
      const piecesBuf = Buffer.concat(pieceHashes);

      const filePath = path.join(tmpDir, 'pack.7z');
      fs.writeFileSync(filePath, fileData);

      const okRes = utils.verifyTorrentFileInteriorPieces(
        filePath,
        prefixBytes.length,
        fileData.length,
        pieceLength,
        piecesBuf
      );
      expect(okRes.ok).toBe(true);
      expect(okRes.totalInteriorPieces).toBe(2);
      expect(okRes.verifiedPieces).toBe(2);

      // Flip a single byte inside interior piece 2 and verify rejection.
      const tampered = Buffer.from(fileData);
      tampered[724 + 1024 + 10] ^= 0xff;
      fs.writeFileSync(filePath, tampered);

      const badRes = utils.verifyTorrentFileInteriorPieces(
        filePath,
        prefixBytes.length,
        fileData.length,
        pieceLength,
        piecesBuf
      );
      expect(badRes.ok).toBe(false);
      expect(badRes.failedPieceIndex).toBe(2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not silently download SDIO during autoCheckSdioPacks when user has not opted in', async () => {
    const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-sdio-optin-'));
    try {
      const fakeApp = { getPath: () => tmpUserData };
      // Point settings to an empty directory so auto-discovery does not pick up host SDIO.
      sdio.saveSettings(fakeApp, { sdioDir: tmpUserData });
      const res = await sdio.autoCheckSdioPacks(fakeApp);
      if (!res.status.installed) {
        expect(res.success).toBe(false);
        expect(res.newPacksFound).toBe(false);
        expect(fs.readdirSync(tmpUserData).filter((f) => /\.exe$/i.test(f))).toEqual([]);
      }
    } finally {
      fs.rmSync(tmpUserData, { recursive: true, force: true });
    }
  });
});

describe('Security hardening: UAC TOCTOU bootstrapper & web-preview local agent', () => {
  it('builds a pre-elevation SHA-256 verification bootstrapper for script and companion config', () => {
    const script = utils.buildVerifiedElevatedBootstrapScript(
      'C:\\Temp\\install-drivers.ps1',
      'a'.repeat(64),
      [{ path: 'C:\\Temp\\config.json', sha256: 'b'.repeat(64) }]
    );
    expect(script).toContain("Get-FileHash -LiteralPath 'C:\\Temp\\install-drivers.ps1' -Algorithm SHA256");
    expect(script).toContain("Get-FileHash -LiteralPath 'C:\\Temp\\config.json' -Algorithm SHA256");
    expect(script).toContain('exit 87');
    expect(script).toContain("& 'C:\\Temp\\install-drivers.ps1'");
  });

  it('sanitizes local agent origins and locks CORS + token authentication in the .bat installer', () => {
    expect(sanitizeAgentOrigin('https://patchbay.example.com/app?foo=1')).toBe(
      'https://patchbay.example.com'
    );
    expect(sanitizeAgentOrigin('http://localhost:3000/test')).toBe('http://localhost:3000');
    expect(sanitizeAgentOrigin('http://evil.example.com')).toBe('http://localhost:3000');
    expect(sanitizeAgentOrigin('https://ok.com" & calc.exe')).toBe('http://localhost:3000');

    const token = 'c'.repeat(64);
    const bat = buildWindowsInstallerBat('http://localhost:3000', token);
    expect(bat).not.toContain("'Access-Control-Allow-Origin', '*'");
    expect(bat).toContain("$allowedOrigin = 'http://localhost:3000'");
    expect(bat).toContain(`$expectedToken = '${token}'`);
    expect(bat).toContain("X-PatchBay-Token");
    expect(bat).toContain("$path -eq '/devmgmt' -and $req.HttpMethod -eq 'POST'");
  });
});

describe('Security hardening: static Electron & restore-point invariants', () => {
  it('enforces Electron sandbox, navigation guard, strict Authenticode, and zero Google Fonts telemetry', () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'main.cjs'), 'utf8');
    const sdioSrc = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'sdio.cjs'), 'utf8');
    const htmlSrc = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    const rpScript = appManager.buildRestorePointPowerShellScript('C:\\Temp\\rp.json');

    expect(mainSrc).toContain('sandbox: true');
    expect(mainSrc).toContain('contextIsolation: true');
    expect(mainSrc).toContain('nodeIntegration: false');
    expect(mainSrc).toContain("mainWindow.webContents.on('will-navigate'");
    expect(mainSrc).toContain("$sig.Status -eq 'Valid'");
    expect(mainSrc).toContain("$sig.Status -eq 'NotTrusted'");
    expect(sdioSrc).not.toContain('--ssl-no-revoke');
    expect(htmlSrc).not.toContain('fonts.googleapis.com');
    expect(rpScript).toContain('Enable-ComputerRestore');
  });
});
