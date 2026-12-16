/**
 * @fileoverview Renderer-side Site & Tracking Cookie Cleaner helper service.
 *
 * Provides pure age formatting, filtering, sorting, selection summaries,
 * ID-only request building, and realistic per-site web-preview payloads when
 * running outside the Windows Electron desktop app (`npm run dev`).
 */

import type {
  BrowserId,
  CookieCleanupMode,
  CookieCleanupProfileOutcome,
  CookieCleanupRequest,
  CookieCleanupResult,
  CookieScanPayload,
  CookieSiteId,
  CookieSiteRecord,
  DetectedBrowserProfile,
} from '../types/cookies';

export type CookieSiteFilter = 'all' | 'trackers' | 'stale' | 'has_tracking';
export type CookieSiteSort =
  | 'trackers_first'
  | 'oldest_first'
  | 'least_recent'
  | 'most_cookies'
  | 'domain_asc';

export interface CookieSelectionSummary {
  selectedSiteCount: number;
  selectedTrackerSiteCount: number;
  selectedRegularSiteCount: number;
  totalCookiesSelected: number;
  trackerCookiesSelected: number;
  /** Exact cookies that will be removed under the active `cleanupMode`. */
  effectiveCookiesToRemove: number;
  runningBrowserNames: string[];
  hasRunningSelected: boolean;
}

/**
 * Formats an age in days into a concise human-readable duration
 * (e.g., `"Today"`, `"14 days ago"`, `"5 months ago"`, `"3.2 years ago"`).
 */
export function formatCookieAgeDays(days: number | null | undefined): string {
  if (days === null || days === undefined || !Number.isFinite(days) || days < 0) {
    return 'Unknown';
  }
  if (days === 0) return 'Today';
  if (days === 1) return '1 day ago';
  if (days < 30) return `${Math.round(days)} days ago`;
  if (days < 365) {
    const months = Math.max(1, Math.floor(days / 30));
    return months === 1 ? '1 month ago' : `${months} months ago`;
  }
  const years = days / 365;
  if (years >= 2) {
    return `${years.toFixed(1).replace(/\.0$/, '')} years ago`;
  }
  return '1+ year ago';
}

/**
 * Filters and sorts site cookie records by category tab, browser, search query,
 * and chosen sort order.
 */
export function filterAndSortCookieSites(
  sites: CookieSiteRecord[],
  opts: {
    filter: CookieSiteFilter;
    browserFilter: BrowserId | 'all';
    searchQuery: string;
    sortBy: CookieSiteSort;
  }
): CookieSiteRecord[] {
  const query = opts.searchQuery.trim().toLowerCase();

  const filtered = sites.filter((site) => {
    if (opts.browserFilter !== 'all' && site.browserId !== opts.browserFilter) {
      return false;
    }

    if (opts.filter === 'trackers' && !site.isKnownTrackerDomain) {
      return false;
    }
    if (opts.filter === 'stale' && !site.isStale) {
      return false;
    }
    if (opts.filter === 'has_tracking' && site.trackerCookieCount === 0) {
      return false;
    }

    if (query) {
      const domainMatch = site.domain.toLowerCase().includes(query);
      const labelMatch = (site.trackerLabel ?? '').toLowerCase().includes(query);
      const browserMatch = site.browserName.toLowerCase().includes(query);
      const cookieNameMatch = site.sampleCookies.some((c) =>
        c.name.toLowerCase().includes(query)
      );
      if (!domainMatch && !labelMatch && !browserMatch && !cookieNameMatch) {
        return false;
      }
    }

    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    switch (opts.sortBy) {
      case 'oldest_first': {
        if (b.oldestCookieAgeDays !== a.oldestCookieAgeDays) {
          return b.oldestCookieAgeDays - a.oldestCookieAgeDays;
        }
        return a.domain.localeCompare(b.domain);
      }
      case 'least_recent': {
        const aDays = a.daysSinceLastAccess ?? a.oldestCookieAgeDays;
        const bDays = b.daysSinceLastAccess ?? b.oldestCookieAgeDays;
        if (bDays !== aDays) return bDays - aDays;
        return a.domain.localeCompare(b.domain);
      }
      case 'most_cookies': {
        if (b.cookieCount !== a.cookieCount) return b.cookieCount - a.cookieCount;
        return a.domain.localeCompare(b.domain);
      }
      case 'domain_asc':
        return a.domain.localeCompare(b.domain);
      case 'trackers_first':
      default: {
        if (a.isKnownTrackerDomain !== b.isKnownTrackerDomain) {
          return a.isKnownTrackerDomain ? -1 : 1;
        }
        if (a.isStale !== b.isStale) {
          return a.isStale ? -1 : 1;
        }
        if (b.oldestCookieAgeDays !== a.oldestCookieAgeDays) {
          return b.oldestCookieAgeDays - a.oldestCookieAgeDays;
        }
        return a.domain.localeCompare(b.domain);
      }
    }
  });

  return sorted;
}

/**
 * Computes exact selected site counts, cookie counts, and running-browser
 * warnings for the user's current selection and cleanup mode.
 */
export function computeCookieSelectionSummary(
  sites: CookieSiteRecord[],
  selectedSiteIds: CookieSiteId[],
  cleanupMode: CookieCleanupMode = 'all'
): CookieSelectionSummary {
  const selectedSet = new Set(selectedSiteIds);
  const runningNames = new Set<string>();
  let selectedSiteCount = 0;
  let selectedTrackerSiteCount = 0;
  let selectedRegularSiteCount = 0;
  let totalCookiesSelected = 0;
  let trackerCookiesSelected = 0;
  let effectiveCookiesToRemove = 0;

  for (const site of sites) {
    if (!selectedSet.has(site.id)) continue;
    selectedSiteCount++;
    totalCookiesSelected += site.cookieCount;
    trackerCookiesSelected += site.trackerCookieCount;

    if (site.isKnownTrackerDomain) {
      selectedTrackerSiteCount++;
      effectiveCookiesToRemove += site.cookieCount;
    } else {
      selectedRegularSiteCount++;
      effectiveCookiesToRemove +=
        cleanupMode === 'tracking_only' ? site.trackerCookieCount : site.cookieCount;
    }

    if (site.isBrowserRunning) {
      runningNames.add(site.browserName);
    }
  }

  const runningBrowserNames = Array.from(runningNames).sort((a, b) => a.localeCompare(b));
  return {
    selectedSiteCount,
    selectedTrackerSiteCount,
    selectedRegularSiteCount,
    totalCookiesSelected,
    trackerCookiesSelected,
    effectiveCookiesToRemove,
    runningBrowserNames,
    hasRunningSelected: runningBrowserNames.length > 0,
  };
}

/** Returns IDs of all known ad/tracking domains in closed browsers. */
export function getTrackerSiteIds(sites: CookieSiteRecord[]): CookieSiteId[] {
  return sites.filter((s) => s.isKnownTrackerDomain && !s.isBrowserRunning).map((s) => s.id);
}

/** Returns IDs of all stale (1+ year old / unused) sites in closed browsers. */
export function getStaleSiteIds(sites: CookieSiteRecord[]): CookieSiteId[] {
  return sites.filter((s) => s.isStale && !s.isBrowserRunning).map((s) => s.id);
}

/**
 * Constructs an ID-only {@link CookieCleanupRequest} containing only valid
 * site IDs present in the current scan payload.
 */
export function buildCookieCleanupRequest(
  sites: CookieSiteRecord[],
  selectedSiteIds: CookieSiteId[],
  mode: CookieCleanupMode,
  dryRun: boolean
): CookieCleanupRequest {
  const validIds = new Set(sites.map((s) => s.id));
  const seen = new Set<CookieSiteId>();
  const siteIds: CookieSiteId[] = [];

  for (const id of selectedSiteIds) {
    if (!validIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    siteIds.push(id);
  }

  return {
    siteIds,
    mode,
    dryRun,
  };
}

/**
 * Generates a realistic browser-preview {@link CookieScanPayload} when running
 * outside the Windows Electron desktop app (`npm run dev`).
 */
export function getPreviewCookieScanPayload(): CookieScanPayload {
  const now = Date.now();
  const DAY = 86400000;
  const agoIso = (days: number) => new Date(now - days * DAY).toISOString();

  const sites: CookieSiteRecord[] = [
    {
      id: 'cks_111111111111',
      domain: 'doubleclick.net',
      hostKeys: ['.doubleclick.net'],
      browserId: 'edge',
      browserName: 'Microsoft Edge',
      engine: 'chromium',
      profileFolder: 'Default',
      profileName: 'Profile 1',
      cookieCount: 6,
      trackerCookieCount: 6,
      persistentCount: 6,
      category: 'tracker',
      isKnownTrackerDomain: true,
      trackerLabel: 'Google DoubleClick ad network',
      isStale: true,
      oldestCookieAgeDays: 1120,
      daysSinceLastAccess: 410,
      oldestCreatedAt: agoIso(1120),
      lastAccessedAt: agoIso(410),
      isBrowserRunning: false,
      sampleCookies: [
        {
          name: 'IDE',
          hostKey: '.doubleclick.net',
          createdAt: agoIso(1120),
          lastAccessedAt: agoIso(410),
          isPersistent: true,
          isTracker: true,
          trackerReason: 'DoubleClick advertising ID',
        },
        {
          name: 'DSID',
          hostKey: '.doubleclick.net',
          createdAt: agoIso(820),
          lastAccessedAt: agoIso(410),
          isPersistent: true,
          isTracker: true,
          trackerReason: 'DoubleClick cross-device ad ID',
        },
      ],
    },
    {
      id: 'cks_222222222222',
      domain: 'criteo.com',
      hostKeys: ['.criteo.com'],
      browserId: 'firefox',
      browserName: 'Mozilla Firefox',
      engine: 'firefox',
      profileFolder: 'demo1234.default-release',
      profileName: 'default-release',
      cookieCount: 4,
      trackerCookieCount: 4,
      persistentCount: 4,
      category: 'tracker',
      isKnownTrackerDomain: true,
      trackerLabel: 'Criteo retargeting ad tracker',
      isStale: true,
      oldestCookieAgeDays: 890,
      daysSinceLastAccess: 520,
      oldestCreatedAt: agoIso(890),
      lastAccessedAt: agoIso(520),
      isBrowserRunning: false,
      sampleCookies: [
        {
          name: 'cto_bundle',
          hostKey: '.criteo.com',
          createdAt: agoIso(890),
          lastAccessedAt: agoIso(520),
          isPersistent: true,
          isTracker: true,
          trackerReason: 'Criteo retargeting bundle',
        },
      ],
    },
    {
      id: 'cks_333333333333',
      domain: 'bluekai.com',
      hostKeys: ['.bluekai.com'],
      browserId: 'edge',
      browserName: 'Microsoft Edge',
      engine: 'chromium',
      profileFolder: 'Default',
      profileName: 'Profile 1',
      cookieCount: 3,
      trackerCookieCount: 3,
      persistentCount: 3,
      category: 'tracker',
      isKnownTrackerDomain: true,
      trackerLabel: 'Oracle BlueKai data broker',
      isStale: false,
      oldestCookieAgeDays: 260,
      daysSinceLastAccess: 42,
      oldestCreatedAt: agoIso(260),
      lastAccessedAt: agoIso(42),
      isBrowserRunning: false,
      sampleCookies: [
        {
          name: 'bku',
          hostKey: '.bluekai.com',
          createdAt: agoIso(260),
          lastAccessedAt: agoIso(42),
          isPersistent: true,
          isTracker: true,
          trackerReason: 'Oracle BlueKai user ID',
        },
      ],
    },
    {
      id: 'cks_444444444444',
      domain: 'old-forum-archive.example',
      hostKeys: ['.old-forum-archive.example'],
      browserId: 'firefox',
      browserName: 'Mozilla Firefox',
      engine: 'firefox',
      profileFolder: 'demo1234.default-release',
      profileName: 'default-release',
      cookieCount: 5,
      trackerCookieCount: 2,
      persistentCount: 5,
      category: 'stale',
      isKnownTrackerDomain: false,
      isStale: true,
      oldestCookieAgeDays: 1460,
      daysSinceLastAccess: 1200,
      oldestCreatedAt: agoIso(1460),
      lastAccessedAt: agoIso(1200),
      isBrowserRunning: false,
      sampleCookies: [
        {
          name: '_ga',
          hostKey: '.old-forum-archive.example',
          createdAt: agoIso(1460),
          lastAccessedAt: agoIso(1200),
          isPersistent: true,
          isTracker: true,
          trackerReason: 'Google Analytics visitor ID',
        },
        {
          name: 'forum_prefs',
          hostKey: '.old-forum-archive.example',
          createdAt: agoIso(1460),
          lastAccessedAt: agoIso(1200),
          isPersistent: true,
          isTracker: false,
        },
      ],
    },
    {
      id: 'cks_555555555555',
      domain: 'example-shop.com',
      hostKeys: ['.example-shop.com'],
      browserId: 'edge',
      browserName: 'Microsoft Edge',
      engine: 'chromium',
      profileFolder: 'Default',
      profileName: 'Profile 1',
      cookieCount: 8,
      trackerCookieCount: 3,
      persistentCount: 6,
      category: 'has_tracking_cookies',
      isKnownTrackerDomain: false,
      isStale: false,
      oldestCookieAgeDays: 185,
      daysSinceLastAccess: 12,
      oldestCreatedAt: agoIso(185),
      lastAccessedAt: agoIso(12),
      isBrowserRunning: false,
      sampleCookies: [
        {
          name: '_fbp',
          hostKey: '.example-shop.com',
          createdAt: agoIso(185),
          lastAccessedAt: agoIso(12),
          isPersistent: true,
          isTracker: true,
          trackerReason: 'Meta / Facebook Pixel browser ID',
        },
        {
          name: 'cart_session',
          hostKey: '.example-shop.com',
          createdAt: agoIso(12),
          lastAccessedAt: agoIso(12),
          isPersistent: false,
          isTracker: false,
        },
      ],
    },
    {
      id: 'cks_666666666666',
      domain: 'github.com',
      hostKeys: ['.github.com'],
      browserId: 'chrome',
      browserName: 'Google Chrome',
      engine: 'chromium',
      profileFolder: 'Default',
      profileName: 'Personal',
      cookieCount: 5,
      trackerCookieCount: 0,
      persistentCount: 4,
      category: 'site',
      isKnownTrackerDomain: false,
      isStale: false,
      oldestCookieAgeDays: 90,
      daysSinceLastAccess: 1,
      oldestCreatedAt: agoIso(90),
      lastAccessedAt: agoIso(1),
      isBrowserRunning: true,
      sampleCookies: [
        {
          name: 'logged_in',
          hostKey: '.github.com',
          createdAt: agoIso(90),
          lastAccessedAt: agoIso(1),
          isPersistent: true,
          isTracker: false,
        },
      ],
    },
  ];

  const profiles: DetectedBrowserProfile[] = [
    {
      browserId: 'edge',
      browserName: 'Microsoft Edge',
      engine: 'chromium',
      profileFolder: 'Default',
      profileName: 'Profile 1',
      siteCount: 3,
      cookieCount: 17,
      trackerSiteCount: 2,
      staleSiteCount: 1,
      dbSizeBytes: 420 * 1024,
      isRunning: false,
      runningProcesses: [],
      isLockedForRead: false,
      displayDbPath:
        'C:\\Users\\Demo\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Network\\Cookies',
    },
    {
      browserId: 'firefox',
      browserName: 'Mozilla Firefox',
      engine: 'firefox',
      profileFolder: 'demo1234.default-release',
      profileName: 'default-release',
      siteCount: 2,
      cookieCount: 9,
      trackerSiteCount: 1,
      staleSiteCount: 2,
      dbSizeBytes: 512 * 1024,
      isRunning: false,
      runningProcesses: [],
      isLockedForRead: false,
      displayDbPath:
        'C:\\Users\\Demo\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\demo1234.default-release\\cookies.sqlite',
    },
    {
      browserId: 'chrome',
      browserName: 'Google Chrome',
      engine: 'chromium',
      profileFolder: 'Default',
      profileName: 'Personal',
      siteCount: 1,
      cookieCount: 5,
      trackerSiteCount: 0,
      staleSiteCount: 0,
      dbSizeBytes: 640 * 1024,
      isRunning: true,
      runningProcesses: ['chrome.exe'],
      isLockedForRead: false,
      displayDbPath:
        'C:\\Users\\Demo\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Network\\Cookies',
    },
  ];

  return {
    scannedAt: new Date(now).toISOString(),
    status: 'preview',
    profiles,
    sites,
    totalSites: sites.length,
    totalCookies: sites.reduce((s, r) => s + r.cookieCount, 0),
    trackerSiteCount: sites.filter((s) => s.isKnownTrackerDomain).length,
    staleSiteCount: sites.filter((s) => s.isStale).length,
    runningBrowsers: ['chrome'],
    warnings: [
      'Preview mode: showing sample site & tracking cookies. Open the PatchBay Windows app to inspect your actual browser cookie databases.',
      'Google Chrome is currently running. Close it before removing cookies from Chrome.',
    ],
    scanStats: {
      durationMs: 48,
      browsersChecked: 7,
      profilesDetected: 3,
      profilesRead: 3,
      profilesLocked: 0,
      totalSites: sites.length,
      totalCookies: 31,
      trackerSites: 3,
      staleSites: 3,
    },
  };
}

/**
 * Handles cleanup requests in browser preview mode: computes exact dry-run
 * previews from the preview payload, while refusing real deletions honestly.
 */
export function runPreviewCookieCleanup(
  payload: CookieScanPayload,
  request: CookieCleanupRequest
): CookieCleanupResult {
  const mode: CookieCleanupMode = request.mode === 'tracking_only' ? 'tracking_only' : 'all';

  if (!request.dryRun) {
    return {
      success: false,
      dryRun: false,
      mode,
      totalSitesCleaned: 0,
      totalCookiesRemoved: 0,
      totalSkippedRunning: 0,
      totalSkippedLocked: 0,
      outcomes: [],
      logs: ['Removing browser cookies requires the PatchBay Windows desktop app.'],
      error: 'PREVIEW_MODE',
    };
  }

  const siteById = new Map(payload.sites.map((s) => [s.id, s]));
  const grouped = new Map<
    string,
    {
      browserId: BrowserId;
      browserName: string;
      profileName: string;
      isRunning: boolean;
      sitesTargeted: number;
      sitesCleaned: number;
      cookiesRemoved: number;
    }
  >();

  for (const siteId of request.siteIds) {
    const site = siteById.get(siteId);
    if (!site) continue;
    const key = `${site.browserId}:${site.profileFolder}`;
    const entry = grouped.get(key) ?? {
      browserId: site.browserId,
      browserName: site.browserName,
      profileName: site.profileName,
      isRunning: site.isBrowserRunning,
      sitesTargeted: 0,
      sitesCleaned: 0,
      cookiesRemoved: 0,
    };
    entry.sitesTargeted++;
    const count =
      mode === 'tracking_only' && !site.isKnownTrackerDomain
        ? site.trackerCookieCount
        : site.cookieCount;
    if (!site.isBrowserRunning && count > 0) {
      entry.sitesCleaned++;
      entry.cookiesRemoved += count;
    }
    grouped.set(key, entry);
  }

  const outcomes: CookieCleanupProfileOutcome[] = [];
  const logs: string[] = [];

  for (const g of grouped.values()) {
    const msg = g.isRunning
      ? `Preview: ${g.browserName} is currently running. Close it before removing site cookies.`
      : `Preview: ${g.cookiesRemoved} cookie(s) across ${g.sitesCleaned} site(s) ready to remove.`;
    outcomes.push({
      browserId: g.browserId,
      browserName: g.browserName,
      profileName: g.profileName,
      status: g.isRunning ? 'skipped' : 'done',
      sitesTargeted: g.sitesTargeted,
      sitesCleaned: g.isRunning ? 0 : g.sitesCleaned,
      cookiesRemoved: g.isRunning ? 0 : g.cookiesRemoved,
      skippedRunningSites: g.isRunning ? g.sitesTargeted : 0,
      skippedLockedSites: 0,
      message: msg,
    });
    logs.push(`${g.browserName} (${g.profileName}): ${msg}`);
  }

  const anyReady = outcomes.some((o) => o.status === 'done');
  const totalSkippedRunning = outcomes.reduce((s, o) => s + o.skippedRunningSites, 0);

  return {
    success: anyReady,
    dryRun: true,
    mode,
    totalSitesCleaned: outcomes.reduce((s, o) => s + o.sitesCleaned, 0),
    totalCookiesRemoved: outcomes.reduce((s, o) => s + o.cookiesRemoved, 0),
    totalSkippedRunning,
    totalSkippedLocked: 0,
    outcomes,
    logs,
    ...(anyReady
      ? {}
      : {
          error:
            outcomes.length === 0
              ? 'NO_VALID_TARGETS'
              : totalSkippedRunning > 0
              ? 'BROWSER_RUNNING'
              : 'NO_TARGETS_CLEANED',
        }),
  };
}
