/**
 * @fileoverview Unit tests for `src/services/hardwareScanner.ts`.
 * Covers WMI/WUA/Catalog/SDIO reconciliation, install target prioritization,
 * device category classification, and version comparison edge cases.
 */

import { describe, expect, it } from 'vitest';
import {
  compareDottedVersionStrings,
  parsePowerShellDriverExport,
  resolveDriverInstallTarget,
} from '../../src/services/hardwareScanner';
import type { CatalogDriverMatch, SdioDriverCandidate, WuaPendingDriverUpdate } from '../../src/types/electron';

describe('src/services/hardwareScanner.ts', () => {
  it('accepts both parsed arrays and raw JSON strings identically', () => {
    const rawRows = [
      {
        DeviceName: 'Realtek Bluetooth 5.3 Adapter',
        DriverVersion: '1.9.1051.3012',
        DriverDate: '20240501000000.000000+000',
        Manufacturer: 'Realtek Semiconductor Corp.',
        HardWareID: 'USB\\VID_0BDA&PID_B85B&REV_0000',
        DeviceClass: 'Bluetooth',
        InfName: 'rtkfilter.inf',
      },
      {
        DeviceName: 'Realtek PCIe CardReader',
        DriverVersion: '10.0.22621.21365',
        DriverDate: '2024-04-10',
        Manufacturer: 'Realtek Semiconductor Corp.',
        HardWareID: 'PCI\\VEN_10EC&DEV_522A&SUBSYS_000010EC',
        DeviceClass: 'MTD',
        InfName: 'rtsper.inf',
      },
    ];

    const fromArray = parsePowerShellDriverExport(rawRows);
    const fromJson = parsePowerShellDriverExport(JSON.stringify(rawRows));

    expect(fromArray).toHaveLength(2);
    expect(fromJson).toEqual(fromArray);

    const bt = fromArray.find((d) => d.name.includes('Bluetooth'));
    const reader = fromArray.find((d) => d.name.includes('CardReader'));
    expect(bt?.category).toBe('bluetooth');
    expect(reader?.category).toBe('storage');
  });

  it('resolves the strictly newest installSource target when WUA, Catalog, and SDIO all match', () => {
    const wmiRows = [
      {
        DeviceName: 'NVIDIA GeForce RTX 4080',
        DriverVersion: '31.0.15.5123',
        DriverDate: '2024-01-20',
        Manufacturer: 'NVIDIA',
        HardWareID: 'PCI\\VEN_10DE&DEV_2704&SUBSYS_40701458',
        DeviceClass: 'Display',
        InfName: 'nv_dispi.inf',
      },
    ];

    const wua: WuaPendingDriverUpdate[] = [
      {
        UpdateID: 'wua-guid-1111',
        Title: 'NVIDIA - Display - 31.0.15.5599',
        DriverHardwareID: 'PCI\\VEN_10DE&DEV_2704',
        DriverVerDate: '2024-06-01',
      },
    ];

    const catalog: CatalogDriverMatch[] = [
      {
        queryKey: 'PCI\\VEN_10DE&DEV_2704',
        updateId: 'cat-guid-2222',
        title: 'NVIDIA - Display - 32.0.15.6000',
        products: 'Windows 11',
        classification: 'Drivers (Display)',
        lastUpdated: '2024-09-01',
        version: '32.0.15.6000',
        size: '610 MB',
      },
    ];

    const sdioCandidate: SdioDriverCandidate = {
      packName: 'DP_Video_nVIDIA-NT_25010.7z',
      packCached: false,
      infPath: 'Display\\nv_dispi.inf',
      infName: 'nv_dispi.inf',
      version: '32.0.15.6636',
      date: '2025-01-10',
      provider: 'NVIDIA',
      catalogFile: 'nv_dispig.cat',
      matchedHwid: 'PCI\\VEN_10DE&DEV_2704',
      matchTier: 'base_hwid',
      verCmp: 1,
    };

    const [driver] = parsePowerShellDriverExport(wmiRows, wua, catalog, {
      'nvidia geforce rtx 4080::31.0.15.5123': sdioCandidate,
    });

    // SDIO is newest -> installSource and resolveDriverInstallTarget must both pick SDIO.
    expect(driver.installSource).toBe('sdio_pack');
    expect(driver.fileSize).toBe('Online download');
    const target = resolveDriverInstallTarget(driver);
    expect(target).toEqual({
      id: driver.id,
      name: driver.name,
      source: 'sdio_pack',
      updateId: driver.id,
      packName: 'DP_Video_nVIDIA-NT_25010.7z',
      infPath: 'Display\\nv_dispi.inf',
    });

    // Without SDIO, Catalog (32.0.15.6000) beats WUA (31.0.15.5599) and must resolve to ms_catalog.
    const [catDriver] = parsePowerShellDriverExport(wmiRows, wua, catalog);
    expect(catDriver.installSource).toBe('ms_catalog');
    expect(resolveDriverInstallTarget(catDriver)).toEqual({
      id: catDriver.id,
      name: catDriver.name,
      source: 'ms_catalog',
      updateId: 'cat-guid-2222',
    });
  });

  it('compares dotted version strings strictly and rejects malformed suffixes', () => {
    expect(compareDottedVersionStrings('32.0.15.6636', '32.0.15.6600')).toBe(1);
    expect(compareDottedVersionStrings('1.2', '1.2.0.0')).toBe(0);
    expect(compareDottedVersionStrings('1.2abc', '1.2.0.0')).toBe(0);
  });
});
