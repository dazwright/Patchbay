/**
 * @fileoverview Stateful React hook encapsulating Section 5 (Browser Cookie
 * Cleaner) scanning, ID-only profile selection, preview-first dry-run
 * verification, and live cookie database cleanup execution.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BrowserId,
  CookieCleanupResult,
  CookieProgressEvent,
  CookieScanPayload,
  CookieTargetId,
} from '../types/cookies';
import {
  buildCookieCleanupRequest,
  computeCookieSelectionSummary,
  getClosedBrowserTargetIds,
  getPreviewCookieScanPayload,
  runPreviewCookieCleanup,
  type CookieSelectionSummary,
} from '../services/cookieCleanerService';

/** Options controlling initial hook behavior when mounting the Cookie Cleaner tab. */
export interface UseCookieCleanerOptions {
  /** When `true` (default), kicks off a non-elevated browser cookie scan on mount. */
  autoScan?: boolean;
}

/** Public state and actions exposed by {@link useCookieCleaner} to Cookie Cleaner views. */
export interface CookieCleanerController {
  isElectron: boolean;
  payload: CookieScanPayload | null;
  isScanning: boolean;
  scanError: string | null;
  selectedTargetIds: CookieTargetId[];
  selectionSummary: CookieSelectionSummary;
  isDryRunning: boolean;
  isCleaning: boolean;
  progressEvents: CookieProgressEvent[];
  lastDryRunResult: CookieCleanupResult | null;
  lastCleanupResult: CookieCleanupResult | null;
  runCookieScan: () => Promise<CookieScanPayload | null>;
  toggleTarget: (targetId: CookieTargetId) => void;
  toggleBrowserTargets: (browserId: BrowserId) => void;
  selectClosedBrowsers: () => void;
  clearSelection: () => void;
  runDryRun: () => Promise<CookieCleanupResult | null>;
  executeCleanup: () => Promise<CookieCleanupResult | null>;
  clearCleanupResults: () => void;
}

/**
 * Manages the complete Browser Cookie Cleaner workflow:
 *   - Runs non-elevated browser cookie scans across Chromium & Firefox profiles
 *   - Tracks ID-only profile selections (defaults to empty so users never
 *     accidentally sign themselves out of websites)
 *   - Enforces preview-first `runDryRun` before live `executeCleanup`
 *   - Strictly blocks preview/sample data when built for Electron (`__ELECTRON_BUILD__`)
 */
export function useCookieCleaner(
  options: UseCookieCleanerOptions = {}
): CookieCleanerController {
  const { autoScan = true } = options;
  const isElectron = typeof window !== 'undefined' && !!window.electronAPI?.isElectron;

  const [payload, setPayload] = useState<CookieScanPayload | null>(null);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [selectedTargetIds, setSelectedTargetIds] = useState<CookieTargetId[]>([]);

  const [isDryRunning, setIsDryRunning] = useState<boolean>(false);
  const [isCleaning, setIsCleaning] = useState<boolean>(false);
  const [progressEvents, setProgressEvents] = useState<CookieProgressEvent[]>([]);
  const [lastDryRunResult, setLastDryRunResult] = useState<CookieCleanupResult | null>(null);
  const [lastCleanupResult, setLastCleanupResult] = useState<CookieCleanupResult | null>(null);

  const scanSeqRef = useRef(0);

  // Subscribe to streaming main-process cookie cleanup progress events.
  useEffect(() => {
    if (!isElectron || !window.electronAPI?.onCookieProgress) return;
    const unsubscribe = window.electronAPI.onCookieProgress((event) => {
      setProgressEvents((prev) => [...prev.slice(-199), event]);
    });
    return unsubscribe;
  }, [isElectron]);

  /** Scans all allowlisted browser directories for cookie databases and running processes. */
  const runCookieScan = useCallback(async (): Promise<CookieScanPayload | null> => {
    const seq = ++scanSeqRef.current;
    setIsScanning(true);
    setScanError(null);

    try {
      let result: CookieScanPayload;
      if (isElectron && window.electronAPI?.scanBrowserCookies) {
        result = await window.electronAPI.scanBrowserCookies();
      } else if (__ELECTRON_BUILD__) {
        result = {
          scannedAt: new Date().toISOString(),
          status: 'unavailable',
          browsers: [],
          targets: [],
          totalReclaimableBytes: 0,
          totalFiles: 0,
          runningBrowsers: [],
          warnings: [
            'Desktop bridge unavailable. Restart the PatchBay Windows app to scan browser cookies.',
          ],
          error:
            'Desktop bridge unavailable. Restart the PatchBay Windows app to scan browser cookies.',
        };
      } else {
        result = getPreviewCookieScanPayload();
      }

      if (seq !== scanSeqRef.current) return null;
      setPayload(result);
      // Preserve still-valid selections across rescans; default remains empty on first scan.
      const validIds = new Set(result.targets.map((t) => t.id));
      setSelectedTargetIds((prev) => prev.filter((id) => validIds.has(id)));
      setLastDryRunResult(null);
      if (result.error) {
        setScanError(result.error);
      }
      return result;
    } catch (err) {
      if (seq !== scanSeqRef.current) return null;
      const message =
        err instanceof Error ? err.message : "Browser cookie scan couldn't complete.";
      setScanError(message);
      return null;
    } finally {
      if (seq === scanSeqRef.current) {
        setIsScanning(false);
      }
    }
  }, [isElectron]);

  /** Toggles a single browser profile target ID and invalidates any stale dry-run preview. */
  const toggleTarget = useCallback((targetId: CookieTargetId) => {
    setLastDryRunResult(null);
    setSelectedTargetIds((prev) =>
      prev.includes(targetId) ? prev.filter((id) => id !== targetId) : [...prev, targetId]
    );
  }, []);

  /** Selects or deselects all discovered profiles belonging to `browserId`. */
  const toggleBrowserTargets = useCallback(
    (browserId: BrowserId) => {
      if (!payload) return;
      const browserTargetIds = payload.targets
        .filter((t) => t.browserId === browserId)
        .map((t) => t.id);
      if (browserTargetIds.length === 0) return;

      setLastDryRunResult(null);
      setSelectedTargetIds((prev) => {
        const prevSet = new Set(prev);
        const allSelected = browserTargetIds.every((id) => prevSet.has(id));
        if (allSelected) {
          const removeSet = new Set(browserTargetIds);
          return prev.filter((id) => !removeSet.has(id));
        }
        const merged = new Set(prev);
        for (const id of browserTargetIds) merged.add(id);
        return Array.from(merged);
      });
    },
    [payload]
  );

  /** Selects all profiles whose browser is currently closed. */
  const selectClosedBrowsers = useCallback(() => {
    if (!payload) return;
    setLastDryRunResult(null);
    setSelectedTargetIds(getClosedBrowserTargetIds(payload.targets));
  }, [payload]);

  /** Clears all selected browser cookie profiles. */
  const clearSelection = useCallback(() => {
    setLastDryRunResult(null);
    setSelectedTargetIds([]);
  }, []);

  /** Computes an exact dry-run preview without modifying any files on disk. */
  const runDryRun = useCallback(async (): Promise<CookieCleanupResult | null> => {
    if (!payload || selectedTargetIds.length === 0) return null;
    const request = buildCookieCleanupRequest(payload.targets, selectedTargetIds, true);
    if (request.targetIds.length === 0) return null;

    setIsDryRunning(true);
    setProgressEvents([]);
    try {
      let result: CookieCleanupResult;
      if (isElectron && window.electronAPI?.cleanBrowserCookies) {
        result = await window.electronAPI.cleanBrowserCookies(request);
      } else if (__ELECTRON_BUILD__) {
        result = {
          success: false,
          dryRun: true,
          totalBytesFreed: 0,
          totalFilesRemoved: 0,
          totalSkippedLocked: 0,
          totalSkippedRunning: 0,
          outcomes: [],
          logs: ['Desktop bridge unavailable.'],
          error: 'BRIDGE_UNAVAILABLE',
        };
      } else {
        result = runPreviewCookieCleanup(payload, request);
      }
      setLastDryRunResult(result);
      return result;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Couldn't build cookie cleanup preview.";
      const fallback: CookieCleanupResult = {
        success: false,
        dryRun: true,
        totalBytesFreed: 0,
        totalFilesRemoved: 0,
        totalSkippedLocked: 0,
        totalSkippedRunning: 0,
        outcomes: [],
        logs: [message],
        error: message,
      };
      setLastDryRunResult(fallback);
      return fallback;
    } finally {
      setIsDryRunning(false);
    }
  }, [isElectron, payload, selectedTargetIds]);

  /** Executes live cookie deletion for the selected profile IDs and rescans if files were removed. */
  const executeCleanup = useCallback(async (): Promise<CookieCleanupResult | null> => {
    if (!payload || selectedTargetIds.length === 0) return null;
    const request = buildCookieCleanupRequest(payload.targets, selectedTargetIds, false);
    if (request.targetIds.length === 0) return null;

    setIsCleaning(true);
    setProgressEvents([]);
    try {
      let result: CookieCleanupResult;
      if (isElectron && window.electronAPI?.cleanBrowserCookies) {
        result = await window.electronAPI.cleanBrowserCookies(request);
      } else if (__ELECTRON_BUILD__) {
        result = {
          success: false,
          dryRun: false,
          totalBytesFreed: 0,
          totalFilesRemoved: 0,
          totalSkippedLocked: 0,
          totalSkippedRunning: 0,
          outcomes: [],
          logs: ['Desktop bridge unavailable.'],
          error: 'BRIDGE_UNAVAILABLE',
        };
      } else {
        result = runPreviewCookieCleanup(payload, request);
      }

      setLastCleanupResult(result);
      setLastDryRunResult(null);

      if (result.totalFilesRemoved > 0 && isElectron) {
        await runCookieScan();
      }
      return result;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Browser cookie cleanup couldn't complete.";
      const fallback: CookieCleanupResult = {
        success: false,
        dryRun: false,
        totalBytesFreed: 0,
        totalFilesRemoved: 0,
        totalSkippedLocked: 0,
        totalSkippedRunning: 0,
        outcomes: [],
        logs: [message],
        error: message,
      };
      setLastCleanupResult(fallback);
      return fallback;
    } finally {
      setIsCleaning(false);
    }
  }, [isElectron, payload, runCookieScan, selectedTargetIds]);

  const clearCleanupResults = useCallback(() => {
    setLastDryRunResult(null);
    setLastCleanupResult(null);
    setProgressEvents([]);
  }, []);

  const hasAutoScannedRef = useRef(false);
  useEffect(() => {
    if (!autoScan || hasAutoScannedRef.current) return;
    hasAutoScannedRef.current = true;
    void runCookieScan();
  }, [autoScan, runCookieScan]);

  const selectionSummary = useMemo(
    () => computeCookieSelectionSummary(payload?.targets ?? [], selectedTargetIds),
    [payload, selectedTargetIds]
  );

  return {
    isElectron,
    payload,
    isScanning,
    scanError,
    selectedTargetIds,
    selectionSummary,
    isDryRunning,
    isCleaning,
    progressEvents,
    lastDryRunResult,
    lastCleanupResult,
    runCookieScan,
    toggleTarget,
    toggleBrowserTargets,
    selectClosedBrowsers,
    clearSelection,
    runDryRun,
    executeCleanup,
    clearCleanupResults,
  };
}
