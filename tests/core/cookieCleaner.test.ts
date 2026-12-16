/**
 * @fileoverview Offline core unit & security-invariant tests for Section 5
 * (Browser Cookie Cleaner):
 *   - `electron/cookieCleaner.cjs`: ID-only request sanitization, allowlisted
 *     cookie filenames (never touching passwords/bookmarks/history), root
 *     containment & NTFS junction/symlink rejection, `tasklist.exe` CSV &
 *     `Local State` / `profiles.ini` parsers, dry-run safety, running-browser
 *     protection, and honest `EBUSY` locked-file reporting.
 *   - `src/services/cookieCleanerService.ts`: selection summary calculation,
 *     ID-only request building, and browser preview mode behavior.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCookieCleanupRequest,
  computeCookieSelectionSummary,
  getClosedBrowserTargetIds,
  getPreviewCookieScanPayload,
  runPreviewCookieCleanup,
} from '../../src/services/cookieCleanerService';

const require = createRequire(import.meta.url);
const cookieCleaner = require('../../electron/cookieCleaner.cjs');

/** Creates a nested file and any missing parent directories inside a test temp dir. */
function writeTestFile(filePath: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

describe('electron/cookieCleaner.cjs security guardrails & pure parsers', () => {
  afterEach(() => {
    cookieCleaner.clearCachedTargets();
  });

  it('sanitizes cleanup requests strictly to valid opaque target IDs', () => {
    const validIdA = cookieCleaner.makeCookieTargetId('chrome', 'Default');
    const validIdB = cookieCleaner.makeCookieTargetId('firefox', 'abc.default-release');

    const sanitized = cookieCleaner.sanitizeCookieCleanupRequest({
      targetIds: [
        validIdA,
        validIdA.toUpperCase(),
        'C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Network\\Cookies',
        '..\\..\\Windows\\System32',
        'ck_short',
        'ck_zzzzzzzzzzzz',
        validIdB,
        42,
        null,
      ],
      dryRun: true,
    });

    expect(sanitized.dryRun).toBe(true);
    expect(sanitized.targetIds).toEqual([validIdA, validIdB]);
    expect(sanitized.rejectedCount).toBe(6);
  });

  it('enforces strict root containment and blocks prefix-collision escapes', () => {
    expect(
      cookieCleaner.isPathStrictlyInsideRoot(
        'C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data',
        'C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Network\\Cookies'
      )
    ).toBe(true);
    expect(
      cookieCleaner.isPathStrictlyInsideRoot(
        'C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data',
        'C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data'
      )
    ).toBe(false);
    expect(
      cookieCleaner.isPathStrictlyInsideRoot(
        'C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data',
        'C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data2\\Default\\Network\\Cookies'
      )
    ).toBe(false);
  });

  it('allows only exact allowlisted cookie filenames and rejects non-cookie browser files', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-cookie-guard-'));
    try {
      const rootReal = fs.realpathSync(tmpRoot);
      const cookiesPath = path.join(rootReal, 'Default', 'Network', 'Cookies');
      const loginDataPath = path.join(rootReal, 'Default', 'Login Data');
      const bookmarksPath = path.join(rootReal, 'Default', 'Bookmarks');

      writeTestFile(cookiesPath, 'sqlite-cookie-bytes');
      writeTestFile(loginDataPath, 'saved-passwords');
      writeTestFile(bookmarksPath, 'saved-bookmarks');

      const allowSet = new Set(['cookies', 'cookies-journal']);
      expect(cookieCleaner.verifySafeCookieFile(cookiesPath, rootReal, allowSet).safe).toBe(true);
      expect(cookieCleaner.verifySafeCookieFile(loginDataPath, rootReal, allowSet)).toEqual({
        safe: false,
        reason: 'filename_not_allowlisted',
      });
      expect(cookieCleaner.verifySafeCookieFile(bookmarksPath, rootReal, allowSet)).toEqual({
        safe: false,
        reason: 'filename_not_allowlisted',
      });
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('rejects NTFS junctions, symlinked cookie files, and realpath escapes', () => {
    const rootReal = path.resolve('C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\User Data');
    const networkDir = path.join(rootReal, 'Default', 'Network');
    const candidate = path.join(networkDir, 'Cookies');
    const allowSet = new Set(['cookies']);

    const makeStat = (opts: { isDir?: boolean; isFile?: boolean; isLink?: boolean }) => ({
      isDirectory: () => Boolean(opts.isDir),
      isFile: () => Boolean(opts.isFile),
      isSymbolicLink: () => Boolean(opts.isLink),
      size: 512,
      mtimeMs: Date.now(),
    });

    // 1. Symlinked / junctioned `Network` parent directory
    const junctionRes = cookieCleaner.verifySafeCookieFile(candidate, rootReal, allowSet, {
      lstatSync: (p: string) =>
        p.toLowerCase() === networkDir.toLowerCase()
          ? makeStat({ isDir: true, isLink: true })
          : makeStat({ isDir: true }),
      realpathSync: () => 'C:\\Outside\\Cookies',
    });
    expect(junctionRes).toEqual({ safe: false, reason: 'unsafe_parent_dir' });

    // 2. Symlinked `Cookies` file itself
    const fileLinkRes = cookieCleaner.verifySafeCookieFile(candidate, rootReal, allowSet, {
      lstatSync: (p: string) =>
        p.toLowerCase() === candidate.toLowerCase()
          ? makeStat({ isFile: true, isLink: true })
          : makeStat({ isDir: true }),
      realpathSync: () => candidate,
    });
    expect(fileLinkRes).toEqual({ safe: false, reason: 'not_regular_file' });

    // 3. Canonical realpath escaping outside the allowlisted browser root
    const escapeRes = cookieCleaner.verifySafeCookieFile(candidate, rootReal, allowSet, {
      lstatSync: (p: string) =>
        p.toLowerCase() === candidate.toLowerCase()
          ? makeStat({ isFile: true })
          : makeStat({ isDir: true }),
      realpathSync: () => 'C:\\Users\\Alice\\Documents\\Cookies',
    });
    expect(escapeRes).toEqual({ safe: false, reason: 'realpath_escape' });
  });

  it('parses tasklist.exe CSV output into lowercase running executable names', () => {
    const sampleCsv = [
      '"System Idle Process","0","Services","0","8 K"',
      '"Chrome.exe","4120","Console","1","180,224 K"',
      '"msedge.exe","8812","Console","1","92,100 K"',
      '"firefox.exe","9901","Console","1","240,000 K"',
      'INFO: No tasks are running which match the specified criteria.',
    ].join('\r\n');

    const procs = cookieCleaner.parseTasklistCsvOutput(sampleCsv);
    expect(procs.has('chrome.exe')).toBe(true);
    expect(procs.has('msedge.exe')).toBe(true);
    expect(procs.has('firefox.exe')).toBe(true);
    expect(procs.has('brave.exe')).toBe(false);
  });

  it('parses Firefox profiles.ini and Chromium Local State friendly profile names', () => {
    const ini = [
      '[Profile0]',
      'Name=default-release',
      'IsRelative=1',
      'Path=Profiles/abcd1234.default-release',
      '',
      '[Profile1]',
      'Name=Work Profile',
      'IsRelative=1',
      'Path=Profiles/efgh5678.work',
    ].join('\n');

    expect(cookieCleaner.parseFirefoxProfilesIni(ini)).toEqual({
      'abcd1234.default-release': 'default-release',
      'efgh5678.work': 'Work Profile',
    });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-local-state-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'Local State'),
        JSON.stringify({
          profile: {
            info_cache: {
              Default: { name: 'Personal' },
              'Profile 1': { shortcut_name: 'Client Work' },
            },
          },
        }),
        'utf8'
      );

      expect(cookieCleaner.readChromiumProfileNames(tmpDir)).toEqual({
        default: 'Personal',
        'profile 1': 'Client Work',
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('electron/cookieCleaner.cjs end-to-end scan & safe cleanup flows', () => {
  afterEach(() => {
    cookieCleaner.clearCachedTargets();
  });

  it('discovers Chrome, Opera, and Firefox profiles while ignoring non-cookie data and non-profile folders', async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-cookie-e2e-'));
    try {
      const localAppData = path.join(tmpBase, 'Local');
      const roamingAppData = path.join(tmpBase, 'Roaming');

      // Chrome multi-profile + Local State + non-profile Crashpad + non-cookie Login Data
      const chromeUserData = path.join(localAppData, 'Google', 'Chrome', 'User Data');
      writeTestFile(
        path.join(chromeUserData, 'Local State'),
        JSON.stringify({ profile: { info_cache: { Default: { name: 'Personal' }, 'Profile 1': { name: 'Work' } } } })
      );
      writeTestFile(path.join(chromeUserData, 'Default', 'Network', 'Cookies'), Buffer.alloc(1200, 1));
      writeTestFile(path.join(chromeUserData, 'Default', 'Network', 'Cookies-journal'), Buffer.alloc(300, 2));
      writeTestFile(path.join(chromeUserData, 'Default', 'Login Data'), Buffer.alloc(5000, 9));
      writeTestFile(path.join(chromeUserData, 'Profile 1', 'Cookies'), Buffer.alloc(800, 3));
      writeTestFile(path.join(chromeUserData, 'Crashpad', 'Cookies'), Buffer.alloc(999, 4));

      // Opera flat profile
      const operaRoot = path.join(roamingAppData, 'Opera Software', 'Opera Stable');
      writeTestFile(path.join(operaRoot, 'Network', 'Cookies'), Buffer.alloc(600, 5));

      // Firefox profile + profiles.ini + non-cookie places.sqlite
      const ffRoot = path.join(roamingAppData, 'Mozilla', 'Firefox');
      writeTestFile(
        path.join(ffRoot, 'profiles.ini'),
        '[Profile0]\nName=Main Firefox\nPath=Profiles/xyz999.default-release\n'
      );
      writeTestFile(
        path.join(ffRoot, 'Profiles', 'xyz999.default-release', 'cookies.sqlite'),
        Buffer.alloc(2000, 6)
      );
      writeTestFile(
        path.join(ffRoot, 'Profiles', 'xyz999.default-release', 'cookies.sqlite-wal'),
        Buffer.alloc(500, 7)
      );
      writeTestFile(
        path.join(ffRoot, 'Profiles', 'xyz999.default-release', 'places.sqlite'),
        Buffer.alloc(9000, 8)
      );

      const scan = await cookieCleaner.scanBrowserCookies({
        env: { LOCALAPPDATA: localAppData, APPDATA: roamingAppData },
        detectProcesses: async () => ({ ok: true, processes: new Set(['chrome.exe']) }),
      });

      expect(scan.status).toBe('ok');
      expect(scan.browsers.map((b: { browserId: string }) => b.browserId).sort()).toEqual([
        'chrome',
        'firefox',
        'opera',
      ]);
      expect(scan.targets).toHaveLength(4);
      expect(scan.runningBrowsers).toEqual(['chrome']);
      expect(scan.totalFiles).toBe(6);
      expect(scan.totalReclaimableBytes).toBe(1200 + 300 + 800 + 600 + 2000 + 500);
      expect(cookieCleaner.getCachedTargetCount()).toBe(4);

      const chromePersonal = scan.targets.find(
        (t: { browserId: string; profileFolder: string }) =>
          t.browserId === 'chrome' && t.profileFolder === 'Default'
      );
      const firefoxMain = scan.targets.find(
        (t: { browserId: string }) => t.browserId === 'firefox'
      );
      expect(chromePersonal.profileName).toBe('Personal');
      expect(chromePersonal.isBrowserRunning).toBe(true);
      expect(firefoxMain.profileName).toBe('Main Firefox');
      expect(firefoxMain.isBrowserRunning).toBe(false);

      // 1. Dry-run preview must not delete any files and must warn about running Chrome.
      const dryRun = await cookieCleaner.cleanBrowserCookies(
        { targetIds: [chromePersonal.id, firefoxMain.id], dryRun: true },
        { detectProcesses: async () => ({ ok: true, processes: new Set(['chrome.exe']) }) }
      );
      expect(dryRun.dryRun).toBe(true);
      expect(dryRun.success).toBe(true);
      expect(dryRun.totalFilesRemoved).toBe(2); // Firefox only; Chrome is running
      expect(dryRun.totalBytesFreed).toBe(2500);
      expect(dryRun.totalSkippedRunning).toBe(1);
      expect(
        fs.existsSync(path.join(ffRoot, 'Profiles', 'xyz999.default-release', 'cookies.sqlite'))
      ).toBe(true);

      // 2. Live cleanup skips running Chrome, deletes closed Firefox cookies, and preserves places.sqlite + Login Data.
      const progressEvents: Array<{ type: string }> = [];
      const liveRes = await cookieCleaner.cleanBrowserCookies(
        { targetIds: [chromePersonal.id, firefoxMain.id], dryRun: false },
        {
          detectProcesses: async () => ({ ok: true, processes: new Set(['chrome.exe']) }),
          onProgress: (ev: { type: string }) => progressEvents.push(ev),
        }
      );

      expect(liveRes.dryRun).toBe(false);
      expect(liveRes.success).toBe(true);
      expect(liveRes.totalFilesRemoved).toBe(2);
      expect(liveRes.totalBytesFreed).toBe(2500);
      expect(liveRes.totalSkippedRunning).toBe(1);
      expect(progressEvents.some((e) => e.type === 'complete')).toBe(true);

      // Chrome cookies remain intact because Chrome was running.
      expect(fs.existsSync(path.join(chromeUserData, 'Default', 'Network', 'Cookies'))).toBe(true);
      expect(fs.existsSync(path.join(chromeUserData, 'Default', 'Login Data'))).toBe(true);

      // Firefox cookies were removed, while bookmarks/history DB (places.sqlite) remains intact.
      expect(
        fs.existsSync(path.join(ffRoot, 'Profiles', 'xyz999.default-release', 'cookies.sqlite'))
      ).toBe(false);
      expect(
        fs.existsSync(path.join(ffRoot, 'Profiles', 'xyz999.default-release', 'cookies.sqlite-wal'))
      ).toBe(false);
      expect(
        fs.existsSync(path.join(ffRoot, 'Profiles', 'xyz999.default-release', 'places.sqlite'))
      ).toBe(true);
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it('reports EBUSY locked files honestly under skippedLocked without throwing', async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-cookie-locked-'));
    try {
      const localAppData = path.join(tmpBase, 'Local');
      const edgeProfile = path.join(localAppData, 'Microsoft', 'Edge', 'User Data', 'Default');
      const cookieMain = path.join(edgeProfile, 'Network', 'Cookies');
      const cookieJournal = path.join(edgeProfile, 'Network', 'Cookies-journal');
      writeTestFile(cookieMain, Buffer.alloc(1024, 1));
      writeTestFile(cookieJournal, Buffer.alloc(256, 2));

      const scan = await cookieCleaner.scanBrowserCookies({
        env: { LOCALAPPDATA: localAppData, APPDATA: path.join(tmpBase, 'Roaming') },
        detectProcesses: async () => ({ ok: true, processes: new Set() }),
      });

      const edgeTarget = scan.targets[0];
      const unlinkSpy = vi.fn((filePath: string) => {
        if (filePath.endsWith('Cookies')) {
          const err = new Error('Resource busy') as NodeJS.ErrnoException;
          err.code = 'EBUSY';
          throw err;
        }
        fs.unlinkSync(filePath);
      });

      const res = await cookieCleaner.cleanBrowserCookies(
        { targetIds: [edgeTarget.id], dryRun: false },
        {
          detectProcesses: async () => ({ ok: true, processes: new Set() }),
          unlinkFile: unlinkSpy,
        }
      );

      expect(res.success).toBe(true);
      expect(res.totalFilesRemoved).toBe(1);
      expect(res.totalBytesFreed).toBe(256);
      expect(res.totalSkippedLocked).toBe(1);
      expect(res.outcomes[0].status).toBe('partial');
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it('rejects unknown/stale target IDs and empty requests cleanly', async () => {
    const emptyRes = await cookieCleaner.cleanBrowserCookies({ targetIds: [] });
    expect(emptyRes.success).toBe(false);
    expect(emptyRes.error).toBe('NO_VALID_TARGETS');

    const staleRes = await cookieCleaner.cleanBrowserCookies(
      { targetIds: ['ck_aaaaaaaaaaaa'], dryRun: false },
      { detectProcesses: async () => ({ ok: true, processes: new Set() }) }
    );
    expect(staleRes.success).toBe(false);
    expect(staleRes.outcomes[0].status).toBe('skipped');
  });
});

describe('src/services/cookieCleanerService.ts renderer helpers', () => {
  it('computes accurate selection summaries and closed-browser target IDs', () => {
    const preview = getPreviewCookieScanPayload();
    const closedIds = getClosedBrowserTargetIds(preview.targets);
    expect(closedIds).toHaveLength(2); // Edge & Firefox (Chrome is running)

    const summary = computeCookieSelectionSummary(preview.targets, [
      preview.targets[0].id,
      preview.targets[1].id,
    ]);
    expect(summary.selectedProfileCount).toBe(2);
    expect(summary.selectedBrowserCount).toBe(2);
    expect(summary.hasRunningSelected).toBe(true);
    expect(summary.runningBrowserNames).toEqual(['Google Chrome']);

    const req = buildCookieCleanupRequest(
      preview.targets,
      [preview.targets[1].id, preview.targets[1].id, 'ck_nonexistent'],
      true
    );
    expect(req).toEqual({
      targetIds: [preview.targets[1].id],
      dryRun: true,
    });
  });

  it('computes preview dry runs honestly and refuses live deletions in browser preview mode', () => {
    const preview = getPreviewCookieScanPayload();

    const dryRun = runPreviewCookieCleanup(preview, {
      targetIds: [preview.targets[0].id, preview.targets[1].id],
      dryRun: true,
    });
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.success).toBe(true);
    expect(dryRun.totalSkippedRunning).toBe(1);
    expect(dryRun.totalFilesRemoved).toBe(preview.targets[1].fileCount);

    const liveBlocked = runPreviewCookieCleanup(preview, {
      targetIds: [preview.targets[1].id],
      dryRun: false,
    });
    expect(liveBlocked.success).toBe(false);
    expect(liveBlocked.error).toBe('PREVIEW_MODE');
  });
});
