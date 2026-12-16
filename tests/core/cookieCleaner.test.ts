/**
 * @fileoverview Offline core unit & SQLite integration tests for Section 5
 * (Site & Tracking Cookie Cleaner):
 *   - `electron/cookieTrackerDb.cjs`: root-domain normalization (including
 *     multi-part TLDs), known ad/tracker domain classification, and tracking
 *     cookie-name detection.
 *   - `electron/cookieCleaner.cjs`: ID-only request sanitization, WebKit/Firefox
 *     timestamp conversion, root containment & symlink/realpath rejection, real
 *     SQLite Chromium (`cookies`) & Firefox (`moz_cookies`) reading, multi-year
 *     stale site flagging, surgical per-site deletion (preserving other sites!),
 *     `tracking_only` mode (preserving login cookies!), and running-browser skips.
 *   - `src/services/cookieCleanerService.ts`: age formatting, filtering/sorting,
 *     selection summaries, and browser preview mode safety.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildCookieCleanupRequest,
  computeCookieSelectionSummary,
  filterAndSortCookieSites,
  formatCookieAgeDays,
  getPreviewCookieScanPayload,
  getStaleSiteIds,
  getTrackerSiteIds,
  runPreviewCookieCleanup,
} from '../../src/services/cookieCleanerService';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const cookieCleaner = require('../../electron/cookieCleaner.cjs');
const trackerDb = require('../../electron/cookieTrackerDb.cjs');

const WEBKIT_OFFSET_MS = 11644473600000;
const DAY_MS = 86400000;

/** Converts Unix milliseconds to Chromium WebKit microseconds (1601 epoch). */
function unixMsToWebkitMicros(unixMs: number): bigint {
  return BigInt(unixMs + WEBKIT_OFFSET_MS) * 1000n;
}

/** Creates a realistic Chromium `Network/Cookies` SQLite DB with given rows. */
function createChromiumCookieDb(
  dbPath: string,
  rows: Array<{
    hostKey: string;
    name: string;
    createdMs: number;
    lastAccessMs: number;
    expiresMs: number;
    isPersistent?: number;
  }>
): void {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE cookies (
        creation_utc INTEGER NOT NULL,
        host_key TEXT NOT NULL,
        name TEXT NOT NULL,
        value TEXT NOT NULL DEFAULT '',
        encrypted_value BLOB DEFAULT X'',
        path TEXT NOT NULL DEFAULT '/',
        expires_utc INTEGER NOT NULL,
        is_secure INTEGER NOT NULL DEFAULT 1,
        is_httponly INTEGER NOT NULL DEFAULT 0,
        last_access_utc INTEGER NOT NULL,
        is_persistent INTEGER NOT NULL DEFAULT 1
      );
    `);
    const insert = db.prepare(`
      INSERT INTO cookies (creation_utc, host_key, name, expires_utc, last_access_utc, is_persistent)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const r of rows) {
      insert.run(
        unixMsToWebkitMicros(r.createdMs),
        r.hostKey,
        r.name,
        r.expiresMs > 0 ? unixMsToWebkitMicros(r.expiresMs) : 0,
        unixMsToWebkitMicros(r.lastAccessMs),
        r.isPersistent ?? 1
      );
    }
  } finally {
    db.close();
  }
}

/** Creates a realistic Firefox `cookies.sqlite` DB with given rows. */
function createFirefoxCookieDb(
  dbPath: string,
  rows: Array<{
    host: string;
    name: string;
    createdMs: number;
    lastAccessedMs: number;
    expirySec: number;
  }>
): void {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE moz_cookies (
        id INTEGER PRIMARY KEY,
        name TEXT,
        value TEXT DEFAULT '',
        host TEXT,
        path TEXT DEFAULT '/',
        expiry INTEGER,
        lastAccessed INTEGER,
        creationTime INTEGER
      );
    `);
    const insert = db.prepare(`
      INSERT INTO moz_cookies (name, host, expiry, lastAccessed, creationTime)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const r of rows) {
      insert.run(
        r.name,
        r.host,
        r.expirySec,
        BigInt(r.lastAccessedMs) * 1000n,
        BigInt(r.createdMs) * 1000n
      );
    }
  } finally {
    db.close();
  }
}

describe('electron/cookieTrackerDb.cjs domain & tracking cookie classification', () => {
  it('normalizes root domains including multi-part public suffixes', () => {
    expect(trackerDb.extractRootDomain('.ad.doubleclick.net')).toBe('doubleclick.net');
    expect(trackerDb.extractRootDomain('www.bbc.co.uk')).toBe('bbc.co.uk');
    expect(trackerDb.extractRootDomain('shop.example.com.au')).toBe('example.com.au');
    expect(trackerDb.extractRootDomain('localhost')).toBe('localhost');
    expect(trackerDb.extractRootDomain('127.0.0.1')).toBe('127.0.0.1');
  });

  it('classifies known ad/tracker domains, tracking subdomains, and tracking cookie names', () => {
    expect(trackerDb.classifyDomain('.doubleclick.net')).toMatchObject({
      isKnownTracker: true,
      rootDomain: 'doubleclick.net',
    });
    expect(trackerDb.classifyDomain('bat.bing.com')).toMatchObject({
      isKnownTracker: true,
      rootDomain: 'bat.bing.com',
    });
    expect(trackerDb.classifyDomain('.github.com')).toMatchObject({
      isKnownTracker: false,
      rootDomain: 'github.com',
    });

    expect(trackerDb.classifyCookieName('_ga_XYZ987').isTracker).toBe(true);
    expect(trackerDb.classifyCookieName('_fbp').isTracker).toBe(true);
    expect(trackerDb.classifyCookieName('cto_bundle').isTracker).toBe(true);
    expect(trackerDb.classifyCookieName('session_id').isTracker).toBe(false);
  });
});

describe('electron/cookieCleaner.cjs security guardrails & pure parsers', () => {
  afterEach(() => {
    cookieCleaner.clearCachedSites();
  });

  it('sanitizes cleanup requests strictly to valid opaque site IDs and allowlisted modes', () => {
    const idA = cookieCleaner.makeCookieSiteId('chrome', 'Default', 'doubleclick.net');
    const idB = cookieCleaner.makeCookieSiteId('firefox', 'abc.default', 'criteo.com');

    const sanitized = cookieCleaner.sanitizeCookieCleanupRequest({
      siteIds: [
        idA,
        idA.toUpperCase(),
        'C:\\Users\\Alice\\Cookies',
        'doubleclick.net',
        'DELETE FROM cookies',
        idB,
        null,
      ],
      mode: 'tracking_only',
      dryRun: true,
    });

    expect(sanitized.dryRun).toBe(true);
    expect(sanitized.mode).toBe('tracking_only');
    expect(sanitized.siteIds).toEqual([idA, idB]);
    expect(sanitized.rejectedCount).toBe(4);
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

    expect(
      cookieCleaner.verifySafeCookieFile(candidate, rootReal, allowSet, {
        lstatSync: (p: string) =>
          p.toLowerCase() === networkDir.toLowerCase()
            ? makeStat({ isDir: true, isLink: true })
            : makeStat({ isDir: true }),
        realpathSync: () => 'C:\\Outside\\Cookies',
      })
    ).toEqual({ safe: false, reason: 'unsafe_parent_dir' });

    expect(
      cookieCleaner.verifySafeCookieFile(candidate, rootReal, allowSet, {
        lstatSync: (p: string) =>
          p.toLowerCase() === candidate.toLowerCase()
            ? makeStat({ isFile: true, isLink: true })
            : makeStat({ isDir: true }),
        realpathSync: () => candidate,
      })
    ).toEqual({ safe: false, reason: 'not_regular_file' });

    expect(
      cookieCleaner.verifySafeCookieFile(candidate, rootReal, allowSet, {
        lstatSync: (p: string) =>
          p.toLowerCase() === candidate.toLowerCase()
            ? makeStat({ isFile: true })
            : makeStat({ isDir: true }),
        realpathSync: () => 'C:\\Users\\Alice\\Documents\\Cookies',
      })
    ).toEqual({ safe: false, reason: 'realpath_escape' });
  });

  it('parses tasklist CSV and WebKit/Unix timestamps accurately', () => {
    const procs = cookieCleaner.parseTasklistCsvOutput(
      '"Chrome.exe","4120","Console","1","180,000 K"\r\n"firefox.exe","9901","Console","1","240,000 K"'
    );
    expect(procs.has('chrome.exe')).toBe(true);
    expect(procs.has('firefox.exe')).toBe(true);

    const sampleUnixMs = Date.UTC(2024, 5, 15, 12, 0, 0);
    const webkitMs = sampleUnixMs + WEBKIT_OFFSET_MS;
    expect(cookieCleaner.webkitMsToUnixMs(webkitMs)).toBe(sampleUnixMs);
    expect(cookieCleaner.webkitMsToUnixMs(0)).toBeNull();
  });
});

describe('electron/cookieCleaner.cjs real SQLite per-site scan & surgical deletion', () => {
  afterEach(() => {
    cookieCleaner.clearCachedSites();
  });

  it('reads per-site cookies from Chromium & Firefox SQLite DBs, flags trackers & multi-year stale sites, and deletes ONLY selected sites/trackers', async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-sqlite-cookies-'));
    try {
      const nowMs = Date.UTC(2026, 11, 16, 12, 0, 0);
      const localAppData = path.join(tmpBase, 'Local');
      const roamingAppData = path.join(tmpBase, 'Roaming');

      // 1. Edge Chromium DB (closed) with:
      //    - doubleclick.net (known tracker, 3 years old)
      //    - example-shop.com (regular site with both `_ga` tracker cookie & `auth_session` login cookie)
      //    - github.com (regular login site — must remain completely untouched!)
      const edgeDbPath = path.join(
        localAppData,
        'Microsoft',
        'Edge',
        'User Data',
        'Default',
        'Network',
        'Cookies'
      );
      createChromiumCookieDb(edgeDbPath, [
        {
          hostKey: '.doubleclick.net',
          name: 'IDE',
          createdMs: nowMs - 1100 * DAY_MS,
          lastAccessMs: nowMs - 500 * DAY_MS,
          expiresMs: nowMs + 365 * DAY_MS,
        },
        {
          hostKey: 'ad.doubleclick.net',
          name: 'DSID',
          createdMs: nowMs - 900 * DAY_MS,
          lastAccessMs: nowMs - 500 * DAY_MS,
          expiresMs: nowMs + 365 * DAY_MS,
        },
        {
          hostKey: '.example-shop.com',
          name: '_ga',
          createdMs: nowMs - 200 * DAY_MS,
          lastAccessMs: nowMs - 5 * DAY_MS,
          expiresMs: nowMs + 365 * DAY_MS,
        },
        {
          hostKey: '.example-shop.com',
          name: 'auth_session',
          createdMs: nowMs - 10 * DAY_MS,
          lastAccessMs: nowMs - 1 * DAY_MS,
          expiresMs: nowMs + 30 * DAY_MS,
        },
        {
          hostKey: '.github.com',
          name: 'logged_in',
          createdMs: nowMs - 60 * DAY_MS,
          lastAccessMs: nowMs - 1 * DAY_MS,
          expiresMs: nowMs + 365 * DAY_MS,
        },
      ]);

      // 2. Firefox DB (closed) with:
      //    - criteo.com (known tracker, 2 years old)
      //    - old-blog.example (stale 4-year-old site)
      const ffDbPath = path.join(
        roamingAppData,
        'Mozilla',
        'Firefox',
        'Profiles',
        'abc123.default-release',
        'cookies.sqlite'
      );
      createFirefoxCookieDb(ffDbPath, [
        {
          host: '.criteo.com',
          name: 'cto_bundle',
          createdMs: nowMs - 750 * DAY_MS,
          lastAccessedMs: nowMs - 400 * DAY_MS,
          expirySec: Math.floor((nowMs + 365 * DAY_MS) / 1000),
        },
        {
          host: '.old-blog.example',
          name: 'reader_id',
          createdMs: nowMs - 1460 * DAY_MS,
          lastAccessedMs: nowMs - 1400 * DAY_MS,
          expirySec: Math.floor((nowMs + 365 * DAY_MS) / 1000),
        },
      ]);

      const scan = await cookieCleaner.scanBrowserCookies({
        env: { LOCALAPPDATA: localAppData, APPDATA: roamingAppData },
        nowMs,
        detectProcesses: async () => ({ ok: true, processes: new Set() }),
      });

      expect(scan.status).toBe('ok');
      expect(scan.totalSites).toBe(5);
      expect(scan.totalCookies).toBe(7);
      expect(scan.trackerSiteCount).toBe(2); // doubleclick.net + criteo.com
      expect(scan.staleSiteCount).toBe(3); // doubleclick.net + criteo.com + old-blog.example

      const doubleclick = scan.sites.find((s: { domain: string }) => s.domain === 'doubleclick.net');
      const shop = scan.sites.find((s: { domain: string }) => s.domain === 'example-shop.com');
      const github = scan.sites.find((s: { domain: string }) => s.domain === 'github.com');
      const criteo = scan.sites.find((s: { domain: string }) => s.domain === 'criteo.com');
      const oldBlog = scan.sites.find((s: { domain: string }) => s.domain === 'old-blog.example');

      expect(doubleclick.isKnownTrackerDomain).toBe(true);
      expect(doubleclick.cookieCount).toBe(2);
      expect(doubleclick.oldestCookieAgeDays).toBe(1100);
      expect(shop.category).toBe('has_tracking_cookies');
      expect(shop.trackerCookieCount).toBe(1);
      expect(oldBlog.isStale).toBe(true);
      expect(oldBlog.oldestCookieAgeDays).toBe(1460);
      expect(github.category).toBe('site');

      // 1. Dry-run preview in `tracking_only` mode on doubleclick + example-shop
      const dryRun = await cookieCleaner.cleanBrowserCookies(
        { siteIds: [doubleclick.id, shop.id], mode: 'tracking_only', dryRun: true },
        { detectProcesses: async () => ({ ok: true, processes: new Set() }) }
      );
      expect(dryRun.dryRun).toBe(true);
      expect(dryRun.success).toBe(true);
      expect(dryRun.totalCookiesRemoved).toBe(3); // 2 from doubleclick + 1 `_ga` from shop

      // 2. Live surgical cleanup in `tracking_only` mode on doubleclick + shop + criteo
      const liveRes = await cookieCleaner.cleanBrowserCookies(
        { siteIds: [doubleclick.id, shop.id, criteo.id], mode: 'tracking_only', dryRun: false },
        { detectProcesses: async () => ({ ok: true, processes: new Set() }) }
      );
      expect(liveRes.success).toBe(true);
      expect(liveRes.totalCookiesRemoved).toBe(4); // 2 doubleclick + 1 `_ga` + 1 criteo
      expect(liveRes.totalSitesCleaned).toBe(3);

      // 3. Re-scan and verify:
      //    - doubleclick.net & criteo.com are completely GONE
      //    - example-shop.com still has `auth_session` (login preserved!), `_ga` is GONE
      //    - github.com & old-blog.example were NEVER touched
      const afterScan = await cookieCleaner.scanBrowserCookies({
        env: { LOCALAPPDATA: localAppData, APPDATA: roamingAppData },
        nowMs,
        detectProcesses: async () => ({ ok: true, processes: new Set() }),
      });
      expect(afterScan.sites.find((s: { domain: string }) => s.domain === 'doubleclick.net')).toBeUndefined();
      expect(afterScan.sites.find((s: { domain: string }) => s.domain === 'criteo.com')).toBeUndefined();

      const shopAfter = afterScan.sites.find((s: { domain: string }) => s.domain === 'example-shop.com');
      expect(shopAfter.cookieCount).toBe(1);
      expect(shopAfter.trackerCookieCount).toBe(0);
      expect(shopAfter.sampleCookies[0].name).toBe('auth_session');

      const githubAfter = afterScan.sites.find((s: { domain: string }) => s.domain === 'github.com');
      expect(githubAfter.cookieCount).toBe(1);
      expect(afterScan.sites.find((s: { domain: string }) => s.domain === 'old-blog.example').cookieCount).toBe(1);

      // 4. Running browser protection: if msedge.exe is running, live cleanup skips Edge safely.
      const blockedByRunning = await cookieCleaner.cleanBrowserCookies(
        { siteIds: [githubAfter.id], mode: 'all', dryRun: false },
        { detectProcesses: async () => ({ ok: true, processes: new Set(['msedge.exe']) }) }
      );
      expect(blockedByRunning.success).toBe(false);
      expect(blockedByRunning.error).toBe('BROWSER_RUNNING');
      expect(blockedByRunning.totalSkippedRunning).toBe(1);
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});

describe('src/services/cookieCleanerService.ts renderer helpers', () => {
  it('formats cookie ages, filters/sorts sites, and computes tracking_only summaries', () => {
    expect(formatCookieAgeDays(0)).toBe('Today');
    expect(formatCookieAgeDays(14)).toBe('14 days ago');
    expect(formatCookieAgeDays(180)).toBe('6 months ago');
    expect(formatCookieAgeDays(1100)).toBe('3 years ago');

    const preview = getPreviewCookieScanPayload();
    const trackerIds = getTrackerSiteIds(preview.sites);
    const staleIds = getStaleSiteIds(preview.sites);
    expect(trackerIds).toHaveLength(3);
    expect(staleIds).toHaveLength(3);

    const onlyTrackers = filterAndSortCookieSites(preview.sites, {
      filter: 'trackers',
      browserFilter: 'all',
      searchQuery: '',
      sortBy: 'oldest_first',
    });
    expect(onlyTrackers.every((s) => s.isKnownTrackerDomain)).toBe(true);
    expect(onlyTrackers[0].domain).toBe('doubleclick.net'); // oldest (1120 days)

    const shopSite = preview.sites.find((s) => s.domain === 'example-shop.com')!;
    const summaryAll = computeCookieSelectionSummary(preview.sites, [shopSite.id], 'all');
    const summaryTracking = computeCookieSelectionSummary(
      preview.sites,
      [shopSite.id],
      'tracking_only'
    );
    expect(summaryAll.effectiveCookiesToRemove).toBe(shopSite.cookieCount);
    expect(summaryTracking.effectiveCookiesToRemove).toBe(shopSite.trackerCookieCount);

    const req = buildCookieCleanupRequest(
      preview.sites,
      [shopSite.id, 'cks_nonexistent'],
      'tracking_only',
      true
    );
    expect(req).toEqual({ siteIds: [shopSite.id], mode: 'tracking_only', dryRun: true });
  });

  it('refuses live deletion in preview mode while computing accurate dry-run previews', () => {
    const preview = getPreviewCookieScanPayload();
    const dc = preview.sites.find((s) => s.domain === 'doubleclick.net')!;

    const dryRun = runPreviewCookieCleanup(preview, {
      siteIds: [dc.id],
      mode: 'all',
      dryRun: true,
    });
    expect(dryRun.success).toBe(true);
    expect(dryRun.totalCookiesRemoved).toBe(dc.cookieCount);

    const liveBlocked = runPreviewCookieCleanup(preview, {
      siteIds: [dc.id],
      mode: 'all',
      dryRun: false,
    });
    expect(liveBlocked.success).toBe(false);
    expect(liveBlocked.error).toBe('PREVIEW_MODE');
  });
});
