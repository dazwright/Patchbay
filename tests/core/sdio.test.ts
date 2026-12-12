/**
 * @fileoverview Core backend unit tests for `electron/utils.cjs`,
 * `electron/sdio.cjs`, and the `electron/preload.cjs` <-> `src/types/electron.d.ts`
 * IPC contract. Runs completely offline without booting Electron.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const sdio = require('../../electron/sdio.cjs');
const utils = require('../../electron/utils.cjs');

describe('electron/utils.cjs & electron/sdio.cjs core helpers', () => {
  it('compares multi-part Windows driver version tuples accurately', () => {
    expect(sdio.compareVersions('32.0.15.6636', '32.0.15.6603')).toBe(1);
    expect(sdio.compareVersions('10.0.19041.1', '10.0.22621.1')).toBe(-1);
    expect(sdio.compareVersions('23.80.0.1', '23.80.0.1')).toBe(0);
    expect(sdio.compareVersions('1.2', '1.2.0.0')).toBe(0);
    expect(utils.compareVersions('1.2', '1.1', 3)).toBe(0);
    expect(utils.compareVersions('1.2.3', '1.2.2', 3)).toBe(1);
  });

  it('returns 0 when either version string is invalid or missing', () => {
    expect(sdio.compareVersions('', '1.0.0.0')).toBe(0);
    expect(sdio.compareVersions('invalid', '1.0.0.0')).toBe(0);
  });

  it('normalizes PCI, HDAudio, USB, and Bluetooth Hardware IDs cleanly', () => {
    expect(utils.baseHwKey('pci\\ven_10de&dev_2704&subsys_40701458&rev_a1')).toBe(
      'PCI\\VEN_10DE&DEV_2704'
    );
    expect(utils.extractCatalogQueryKey('HDAUDIO\\FUNC_01&VEN_10EC&DEV_1220&SUBSYS_1043')).toBe(
      'HDAUDIO\\FUNC_01&VEN_10EC&DEV_1220'
    );
    expect(utils.extractCatalogQueryKey('USB\\VID_8087&PID_0032&REV_0000')).toBe(
      'USB\\VID_8087&PID_0032'
    );
    expect(utils.extractCatalogQueryKey('ACPI\\MSFT0101')).toBeNull();
  });

  it('parses WMI, CIM, US slash, and ISO driver dates consistently', () => {
    expect(utils.formatDriverDateIso('09/20/2024')).toBe('2024-09-20');
    expect(utils.formatDriverDateIso('2024-11-12T00:00:00Z')).toBe('2024-11-12');
    expect(utils.parseDriverDateMs('/Date(1704067200000)/')).toBe(1704067200000);
    expect(utils.parseDriverDateMs('20240101000000.000000+000')).toBe(Date.parse('2024-01-01'));
  });

  it('validates CAB/ZIP/7z magic headers and deterministic directory SHA-256 manifests', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-test-'));
    try {
      const cabPath = path.join(tmpDir, 'driver.cab');
      const zipPath = path.join(tmpDir, 'sdio.zip');
      const sevenZPath = path.join(tmpDir, 'pack.7z');

      fs.writeFileSync(cabPath, Buffer.concat([Buffer.from('MSCF'), Buffer.alloc(16)]));
      fs.writeFileSync(zipPath, Buffer.concat([Buffer.from('PK'), Buffer.alloc(64)]));
      fs.writeFileSync(
        sevenZPath,
        Buffer.concat([Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]), Buffer.alloc(40)])
      );

      expect(utils.verifyCabMagicHeader(cabPath)).toBe(true);
      expect(utils.verifyZipFileHeader(zipPath, 32)).toBe(true);
      expect(utils.verify7zFileHeader(sevenZPath, 46)).toBe(true);
      expect(utils.verify7zFileHeader(sevenZPath, 999)).toBe(false);

      const m1 = await utils.computeDirectoryManifestSha256(tmpDir);
      const m2 = await utils.computeDirectoryManifestSha256(tmpDir);
      expect(m1.fileCount).toBe(3);
      expect(m1.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(m1.sha256).toBe(m2.sha256);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('decodes bencoded torrent manifests for HTTPS WebSeed resolution', () => {
    const webseedUrl = 'https://example.com/sdio/webseed/';
    const sample = Buffer.from(
      `d4:infod5:filesld6:lengthi1234e4:pathl7:indexes4:SDIO8:test.bineee4:name11:SDIO_Updatee8:url-listl${webseedUrl.length}:${webseedUrl}ee`
    );
    const decoded = sdio.decodeBencode(sample);
    expect(decoded.info.name.toString('utf8')).toBe('SDIO_Update');
    expect(decoded.info.files[0].length).toBe(1234);
    expect(decoded['url-list'][0].toString('utf8')).toBe(webseedUrl);
  });

  it('filters human-readable SDIO indexes strictly to host HWIDs when filter is supplied', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-hr-'));
    try {
      const hrFile = path.join(tmpDir, 'DP_Video_nVIDIA-NT_25010.txt');
      fs.writeFileSync(
        hrFile,
        [
          '**Display\\nv_dispi.inf',
          'DriverVer = 10/15/2025, 32.0.15.6636',
          'Provider = NVIDIA',
          'CatalogFile.NTAMD64 = nv_dispig.cat',
          'PCI\\VEN_10DE&DEV_2704&SUBSYS_40701458',
          'PCI\\VEN_10DE&DEV_9999&SUBSYS_00000000',
        ].join('\n'),
        'utf8'
      );

      const unfiltered = sdio.parseHumanReadableIndexFile(hrFile, new Set());
      expect(unfiltered).toHaveLength(1);
      expect(unfiltered[0].hwids).toHaveLength(2);

      const filtered = sdio.parseHumanReadableIndexFile(hrFile, new Set(), {
        exactSet: new Set(['PCI\\VEN_10DE&DEV_2704&SUBSYS_40701458']),
        baseSet: new Set(['PCI\\VEN_10DE&DEV_2704']),
      });
      expect(filtered).toHaveLength(1);
      expect(filtered[0].hwids).toEqual(['PCI\\VEN_10DE&DEV_2704&SUBSYS_40701458']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Electron IPC preload/type contract alignment', () => {
  it('exposes the exact same API keys in electron/preload.cjs and src/types/electron.d.ts', () => {
    const root = path.resolve(__dirname, '..', '..');
    const preloadSrc = fs.readFileSync(path.join(root, 'electron', 'preload.cjs'), 'utf8');
    const typesSrc = fs.readFileSync(path.join(root, 'src', 'types', 'electron.d.ts'), 'utf8');

    const preloadBlock = /exposeInMainWorld\('electronAPI',\s*\{([\s\S]*?)\n\}\);/.exec(preloadSrc)?.[1] ?? '';
    const preloadKeys = Array.from(preloadBlock.matchAll(/^\s{2}([a-zA-Z0-9_]+):/gm)).map((m) => m[1]).sort();

    const interfaceBlock = /export interface ElectronAPI \{([\s\S]*?)\n\}/.exec(typesSrc)?.[1] ?? '';
    const typeKeys = Array.from(interfaceBlock.matchAll(/^\s{2}([a-zA-Z0-9_]+):/gm)).map((m) => m[1]).sort();

    expect(preloadKeys.length).toBeGreaterThan(0);
    expect(preloadKeys).toEqual(typeKeys);
  });
});
