import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const sdio = require('../../electron/sdio.cjs');

describe('electron/sdio.cjs core helpers', () => {
  it('compares multi-part Windows driver version tuples accurately', () => {
    expect(sdio.compareVersions('32.0.15.6636', '32.0.15.6603')).toBe(1);
    expect(sdio.compareVersions('10.0.19041.1', '10.0.22621.1')).toBe(-1);
    expect(sdio.compareVersions('23.80.0.1', '23.80.0.1')).toBe(0);
    expect(sdio.compareVersions('1.2', '1.2.0.0')).toBe(0);
  });

  it('returns 0 when either version string is invalid or missing', () => {
    expect(sdio.compareVersions('', '1.0.0.0')).toBe(0);
    expect(sdio.compareVersions('invalid', '1.0.0.0')).toBe(0);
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
