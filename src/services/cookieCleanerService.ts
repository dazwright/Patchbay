/**
 * @fileoverview Renderer-side Browser Cookie Cleaner helper service.
 *
 * Provides pure selection-summary computation, ID-only cleanup request
 * construction, and browser-preview fallback payloads when running outside
 * the Windows Electron desktop app (`npm run dev`).
 */

import type {
  BrowserCookieTarget,
  BrowserId,
  CookieCleanupRequest,
  CookieCleanupResult,
  CookieCleanupTargetOutcome,
  CookieScanPayload,
  CookieTargetId,
  DetectedBrowserSummary,
} from '../types/cookies';
import { formatBytes } from './diskCleanerService';

export interface CookieSelectionSummary {
  selectedProfileCount: number;
  selectedBrowserCount: number;
  totalBytes: number;
  totalFiles: number;
  runningBrowserNames: string[];
  hasRunningSelected: boolean;
}

/**
 * Computes exact selected profile counts, bytes, files, and running-browser
 * warnings for the user's current selection.
 */
export function computeCookieSelectionSummary(
  targets: BrowserCookieTarget[],
  selectedTargetIds: CookieTargetId[]
): CookieSelectionSummary {
  const selectedSet = new Set(selectedTargetIds);
  const browserIds = new Set<BrowserId>();
  const runningNames = new Set<string>();
  let selectedProfileCount = 0;
  let totalBytes = 0;
  let totalFiles = 0;

  for (const target of targets) {
    if (!selectedSet.has(target.id)) continue;
    selectedProfileCount++;
    browserIds.add(target.browserId);
    totalBytes += target.sizeBytes;
    totalFiles += target.fileCount;
    if (target.isBrowserRunning) {
      runningNames.add(target.browserName);
    }
  }

  const runningBrowserNames = Array.from(runningNames).sort((a, b) => a.localeCompare(b));
  return {
    selectedProfileCount,
    selectedBrowserCount: browserIds.size,
    totalBytes,
    totalFiles,
    runningBrowserNames,
    hasRunningSelected: runningBrowserNames.length > 0,
  };
}

/**
 * Returns IDs of all discovered profiles whose browser is currently closed
 * (safe to clean immediately without hitting running-browser locks).
 */
export function getClosedBrowserTargetIds(targets: BrowserCookieTarget[]): CookieTargetId[] {
  return targets.filter((t) => !t.isBrowserRunning && t.fileCount > 0).map((t) => t.id);
}

/**
 * Constructs an ID-only {@link CookieCleanupRequest} containing only valid
 * target IDs present in the current scan payload.
 */
export function buildCookieCleanupRequest(
  targets: BrowserCookieTarget[],
  selectedTargetIds: CookieTargetId[],
  dryRun: boolean
): CookieCleanupRequest {
  const validIds = new Set(targets.map((t) => t.id));
  const seen = new Set<CookieTargetId>();
  const targetIds: CookieTargetId[] = [];

  for (const id of selectedTargetIds) {
    if (!validIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    targetIds.push(id);
  }

  return {
    targetIds,
    dryRun,
  };
}

/**
 * Generates a realistic browser-preview {@link CookieScanPayload} when running
 * outside the Windows Electron desktop app (`npm run dev`).
 */
export function getPreviewCookieScanPayload(): CookieScanPayload {
  const now = new Date().toISOString();
  const KB = 1024;

  const targets: BrowserCookieTarget[] = [
    {
      id: 'ck_111111111111',
      browserId: 'chrome',
      browserName: 'Google Chrome',
      engine: 'chromium',
      profileFolder: 'Default',
      profileName: 'Personal',
      sizeBytes: Math.round(640 * KB),
      fileCount: 2,
      lastModified: now,
      isBrowserRunning: true,
      runningProcesses: ['chrome.exe'],
      displayPaths: [
        'C:\\Users\\Demo\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Network\\Cookies',
        'C:\\Users\\Demo\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Network\\Cookies-journal',
      ],
      safetyNote:
        'Close Google Chrome before clearing cookies. Clearing cookies will sign you out of websites in this profile.',
    },
    {
      id: 'ck_222222222222',
      browserId: 'edge',
      browserName: 'Microsoft Edge',
      engine: 'chromium',
      profileFolder: 'Default',
      profileName: 'Profile 1',
      sizeBytes: Math.round(420 * KB),
      fileCount: 2,
      lastModified: now,
      isBrowserRunning: false,
      runningProcesses: [],
      displayPaths: [
        'C:\\Users\\Demo\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Network\\Cookies',
        'C:\\Users\\Demo\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Network\\Cookies-journal',
      ],
      safetyNote:
        'Clearing cookies will sign you out of websites in Microsoft Edge (Profile 1). Saved passwords and bookmarks are not touched.',
    },
    {
      id: 'ck_333333333333',
      browserId: 'firefox',
      browserName: 'Mozilla Firefox',
      engine: 'firefox',
      profileFolder: 'demo1234.default-release',
      profileName: 'default-release',
      sizeBytes: Math.round(512 * KB),
      fileCount: 3,
      lastModified: now,
      isBrowserRunning: false,
      runningProcesses: [],
      displayPaths: [
        'C:\\Users\\Demo\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\demo1234.default-release\\cookies.sqlite',
        'C:\\Users\\Demo\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\demo1234.default-release\\cookies.sqlite-wal',
        'C:\\Users\\Demo\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\demo1234.default-release\\cookies.sqlite-shm',
      ],
      safetyNote:
        'Clearing cookies will sign you out of websites in Mozilla Firefox (default-release). Saved passwords and bookmarks are not touched.',
    },
  ];

  const browsers: DetectedBrowserSummary[] = [
    {
      browserId: 'chrome',
      browserName: 'Google Chrome',
      engine: 'chromium',
      profileCount: 1,
      totalBytes: targets[0].sizeBytes,
      totalFiles: targets[0].fileCount,
      isRunning: true,
      runningProcesses: ['chrome.exe'],
    },
    {
      browserId: 'edge',
      browserName: 'Microsoft Edge',
      engine: 'chromium',
      profileCount: 1,
      totalBytes: targets[1].sizeBytes,
      totalFiles: targets[1].fileCount,
      isRunning: false,
      runningProcesses: [],
    },
    {
      browserId: 'firefox',
      browserName: 'Mozilla Firefox',
      engine: 'firefox',
      profileCount: 1,
      totalBytes: targets[2].sizeBytes,
      totalFiles: targets[2].fileCount,
      isRunning: false,
      runningProcesses: [],
    },
  ];

  return {
    scannedAt: now,
    status: 'preview',
    browsers,
    targets,
    totalReclaimableBytes: targets.reduce((sum, t) => sum + t.sizeBytes, 0),
    totalFiles: targets.reduce((sum, t) => sum + t.fileCount, 0),
    runningBrowsers: ['chrome'],
    warnings: [
      'Preview mode: showing sample browser cookie data. Open the PatchBay Windows app to scan your actual browser profiles.',
      'Google Chrome is currently running. Close it before clearing cookies.',
    ],
    scanStats: {
      durationMs: 42,
      browsersChecked: 7,
      browsersDetected: 3,
      profilesDetected: 3,
      filesFound: 7,
      skippedEntries: 0,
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
  if (!request.dryRun) {
    return {
      success: false,
      dryRun: false,
      totalBytesFreed: 0,
      totalFilesRemoved: 0,
      totalSkippedLocked: 0,
      totalSkippedRunning: 0,
      outcomes: [],
      logs: ['Clearing browser cookies requires the PatchBay Windows desktop app.'],
      error: 'PREVIEW_MODE',
    };
  }

  const targetById = new Map(payload.targets.map((t) => [t.id, t]));
  const outcomes: CookieCleanupTargetOutcome[] = [];
  const logs: string[] = [];

  for (const targetId of request.targetIds) {
    const target = targetById.get(targetId);
    if (!target) continue;

    if (target.isBrowserRunning) {
      const msg = `Preview: ${target.fileCount} cookie file(s) found, but ${target.browserName} is currently running. Close it before clearing.`;
      outcomes.push({
        targetId: target.id,
        browserId: target.browserId,
        browserName: target.browserName,
        profileName: target.profileName,
        status: 'skipped',
        bytesFreed: 0,
        filesRemoved: 0,
        skippedLocked: target.fileCount,
        skippedRunning: true,
        message: msg,
      });
      logs.push(`${target.browserName} (${target.profileName}): ${msg}`);
      continue;
    }

    const msg = `Preview: ${target.fileCount} cookie file(s) (${formatBytes(target.sizeBytes)}) ready to remove.`;
    outcomes.push({
      targetId: target.id,
      browserId: target.browserId,
      browserName: target.browserName,
      profileName: target.profileName,
      status: 'done',
      bytesFreed: target.sizeBytes,
      filesRemoved: target.fileCount,
      skippedLocked: 0,
      skippedRunning: false,
      message: msg,
    });
    logs.push(`${target.browserName} (${target.profileName}): ${msg}`);
  }

  const anyReady = outcomes.some((o) => o.status === 'done');
  const totalSkippedRunning = outcomes.filter((o) => o.skippedRunning).length;

  return {
    success: anyReady,
    dryRun: true,
    totalBytesFreed: outcomes.reduce((s, o) => s + o.bytesFreed, 0),
    totalFilesRemoved: outcomes.reduce((s, o) => s + o.filesRemoved, 0),
    totalSkippedLocked: outcomes.reduce((s, o) => s + o.skippedLocked, 0),
    totalSkippedRunning,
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
