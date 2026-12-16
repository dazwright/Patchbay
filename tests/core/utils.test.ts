/**
 * @fileoverview Unit tests for shared Electron (`electron/utils.cjs`) and
 * renderer (`src/services/hwidUtils.ts`) utility helpers.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  extractBaseHardwareId,
  extractCatalogQueryPrefix,
  normalizeHwPrefix,
} from '../../src/services/hwidUtils';

const require = createRequire(import.meta.url);
const utils = require('../../electron/utils.cjs');

describe('electron/utils.cjs shared helpers', () => {
  it('incrementally reads appended UTF-8 log deltas without re-reading earlier bytes', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-delta-'));
    const logPath = path.join(tmpDir, 'install.log');
    try {
      expect(utils.readFileDeltaUtf8(logPath, 0)).toEqual({ chunk: '', nextOffset: 0 });

      fs.writeFileSync(logPath, 'LINE 1\nPARTIAL', 'utf8');
      const first = utils.readFileDeltaUtf8(logPath, 0);
      expect(first.chunk).toBe('LINE 1\nPARTIAL');
      expect(first.nextOffset).toBe(Buffer.byteLength('LINE 1\nPARTIAL', 'utf8'));

      // No new bytes -> empty chunk and unchanged offset
      const idle = utils.readFileDeltaUtf8(logPath, first.nextOffset);
      expect(idle).toEqual({ chunk: '', nextOffset: first.nextOffset });

      // Append more bytes -> returns only the newly appended slice
      fs.appendFileSync(logPath, '_END\nLINE 3\n', 'utf8');
      const second = utils.readFileDeltaUtf8(logPath, first.nextOffset);
      expect(second.chunk).toBe('_END\nLINE 3\n');
      expect(second.nextOffset).toBe(Buffer.byteLength('LINE 1\nPARTIAL_END\nLINE 3\n', 'utf8'));

      // Truncation resets offset safely
      fs.writeFileSync(logPath, 'OK', 'utf8');
      const afterTrunc = utils.readFileDeltaUtf8(logPath, second.nextOffset);
      expect(afterTrunc).toEqual({ chunk: '', nextOffset: 2 });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('normalizes PowerShell scalar-or-array outputs via toArray()', () => {
    expect(utils.toArray(null)).toEqual([]);
    expect(utils.toArray(undefined)).toEqual([]);
    expect(utils.toArray('plain-string')).toEqual([]);
    expect(utils.toArray({ id: 1 })).toEqual([{ id: 1 }]);
    expect(utils.toArray([{ id: 1 }, { id: 2 }])).toEqual([{ id: 1 }, { id: 2 }]);
  });
});

describe('src/services/hwidUtils.ts shared renderer HWID helpers', () => {
  it('extracts canonical PCI, HDAUDIO, USB, and Bluetooth base hardware IDs', () => {
    expect(extractBaseHardwareId('pci\\ven_10de&dev_2504&subsys_12345678&rev_a1')).toBe(
      'PCI\\VEN_10DE&DEV_2504'
    );
    expect(extractBaseHardwareId('HDAUDIO\\FUNC_01&VEN_10EC&DEV_0897&SUBSYS_1462EC94')).toBe(
      'HDAUDIO\\FUNC_01&VEN_10EC&DEV_0897'
    );
    expect(extractBaseHardwareId('USB\\VID_046D&PID_C539&MI_00')).toBe('USB\\VID_046D&PID_C539');
    expect(extractBaseHardwareId('BTHENUM\\DEV_AABBCCDDEEFF')).toBe('BTHENUM\\DEV_AABBCCDDEEFF');

    expect(normalizeHwPrefix('PCI\\VEN_10DE&DEV_2504&REV_A1')).toBe('VEN_10DE&DEV_2504');
    expect(extractCatalogQueryPrefix('USB\\VID_046D&PID_C539&REV_0100')).toBe(
      'USB\\VID_046D&PID_C539'
    );
  });
});
