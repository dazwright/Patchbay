/**
 * @fileoverview Stateful React hook encapsulating Section 5 (Site & Tracking
 * Cookie Cleaner) SQLite discovery, per-site filtering/sorting, smart tracker &
 * stale-site selection, `all` vs `tracking_only` cleanup mode, preview-first
 * dry-run verification, and surgical live cookie deletion.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BrowserId,
  CookieCleanupMode,
  CookieCleanupResult,
  CookieProgressEvent,
  CookieScanPayload,
  CookieSiteId,
  CookieSiteRecord,
} from '../types/cookies';
import {
  buildCookieCleanupRequest,
  computeCookieSelectionSummary,
  filterAndSortCookieSites,
  getPreviewCookieScanPayload,
  getStaleSiteIds,
  getTrackerSiteIds,
  runPreviewCookieCleanup,
  type CookieSelectionSummary,
  type CookieSiteFilter,
  type CookieSiteSort,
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
  filter: CookieSiteFilter;
  browserFilter: BrowserId | 'all';
  searchQuery: string;
  sortBy: CookieSiteSort;
  cleanupMode: CookieCleanupMode;
  filteredSites: CookieSiteRecord[];
  selectedSiteIds: CookieSiteId[];
  selectionSummary: CookieSelectionSummary;
  isDryRunning: boolean;
  isCleaning: boolean;
  progressEvents: CookieProgressEvent[];
  lastDryRunResult: CookieCleanupResult | null;
  lastCleanupResult: CookieCleanupResult | null;
  setFilter: (filter: CookieSiteFilter) => void;
  setBrowserFilter: (browserId: BrowserId | 'all') => void;
  setSearchQuery: (query: string) => void;
  setSortBy: (sort: CookieSiteSort) => void;
  setCleanupMode: (mode: CookieCleanupMode) => void;
  runCookieScan: () => Promise<CookieScanPayload | null>;
  toggleSite: (siteId: CookieSiteId) => void;
  toggleAllVisibleSites: () => void;
  selectAllTrackers: () => void;
  selectStaleSites: () => void;
  selectVisibleSites: () => void;
  clearSelection: () => void;
  runDryRun: () => Promise<CookieCleanupResult | null>;
  executeCleanup: () => Promise<CookieCleanupResult | null>;
  clearCleanupResults: () => void;
}

/**
 * Manages the complete Site & Tracking Cookie Cleaner workflow.
 */
export function useCookieCleaner(
  options: UseCookieCleanerOptions = {}
): CookieCleanerController {
  const { autoScan = true } = options;
  const isElectron = typeof window !== 'undefined' && !!window.electronAPI?.isElectron;

  const [payload, setPayload] = useState<CookieScanPayload | null>(null);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const [filter, setFilter] = useState<CookieSiteFilter>('all');
  const [browserFilter, setBrowserFilter] = useState<BrowserId | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<CookieSiteSort>('trackers_first');
  const [cleanupMode, setCleanupModeState] = useState<CookieCleanupMode>('all');

  const [selectedSiteIds, setSelectedSiteIds] = useState<CookieSiteId[]>([]);
  const [isDryRunning, setIsDryRunning] = useState<boolean>(false);
  const [isCleaning, setIsCleaning] = useState<boolean>(false);
  const [progressEvents, setProgressEvents] = useState<CookieProgressEvent[]>([]);
  const [lastDryRunResult, setLastDryRunResult] = useState<CookieCleanupResult | null>(null);
  const [lastCleanupResult, setLastCleanupResult] = useState<CookieCleanupResult | null>(null);

  const scanSeqRef = useRef(0);

  useEffect(() => {
    if (!isElectron || !window.electronAPI?.onCookieProgress) return;
    const unsubscribe = window.electronAPI.onCookieProgress((event) => {
      setProgressEvents((prev) => [...prev.slice(-199), event]);
    });
    return unsubscribe;
  }, [isElectron]);

  const setCleanupMode = useCallback((mode: CookieCleanupMode) => {
    setLastDryRunResult(null);
    setCleanupModeState(mode);
  }, []);

  /** Scans all allowlisted browser SQLite cookie databases for per-site cookie inventories. */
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
          profiles: [],
          sites: [],
          totalSites: 0,
          totalCookies: 0,
          trackerSiteCount: 0,
          staleSiteCount: 0,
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
      const validIds = new Set(result.sites.map((s) => s.id));
      setSelectedSiteIds((prev) => prev.filter((id) => validIds.has(id)));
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

  const filteredSites = useMemo(
    () =>
      filterAndSortCookieSites(payload?.sites ?? [], {
        filter,
        browserFilter,
        searchQuery,
        sortBy,
      }),
    [payload, filter, browserFilter, searchQuery, sortBy]
  );

  /** Toggles a single site ID and invalidates any stale dry-run preview. */
  const toggleSite = useCallback((siteId: CookieSiteId) => {
    setLastDryRunResult(null);
    setSelectedSiteIds((prev) =>
      prev.includes(siteId) ? prev.filter((id) => id !== siteId) : [...prev, siteId]
    );
  }, []);

  /** Toggles all currently filtered/visible sites on or off cleanly. */
  const toggleAllVisibleSites = useCallback(() => {
    if (filteredSites.length === 0) return;
    const visibleIds = filteredSites.map((s) => s.id);
    const visibleSet = new Set(visibleIds);
    setLastDryRunResult(null);
    setSelectedSiteIds((prev) => {
      const prevSet = new Set(prev);
      const allSelected = visibleIds.every((id) => prevSet.has(id));
      if (allSelected) {
        return prev.filter((id) => !visibleSet.has(id));
      }
      const merged = new Set(prev);
      for (const id of visibleIds) merged.add(id);
      return Array.from(merged);
    });
  }, [filteredSites]);

  /** Selects all known ad/tracking domains in closed browsers. */
  const selectAllTrackers = useCallback(() => {
    if (!payload) return;
    setLastDryRunResult(null);
    setSelectedSiteIds(getTrackerSiteIds(payload.sites));
  }, [payload]);

  /** Selects all stale (1+ year old / unused) sites in closed browsers. */
  const selectStaleSites = useCallback(() => {
    if (!payload) return;
    setLastDryRunResult(null);
    setSelectedSiteIds(getStaleSiteIds(payload.sites));
  }, [payload]);

  /** Selects all currently filtered/visible sites in closed browsers. */
  const selectVisibleSites = useCallback(() => {
    setLastDryRunResult(null);
    setSelectedSiteIds(filteredSites.filter((s) => !s.isBrowserRunning).map((s) => s.id));
  }, [filteredSites]);

  /** Clears all selected sites. */
  const clearSelection = useCallback(() => {
    setLastDryRunResult(null);
    setSelectedSiteIds([]);
  }, []);

  /** Computes an exact dry-run preview without modifying any SQLite databases. */
  const runDryRun = useCallback(async (): Promise<CookieCleanupResult | null> => {
    if (!payload || selectedSiteIds.length === 0) return null;
    const request = buildCookieCleanupRequest(payload.sites, selectedSiteIds, cleanupMode, true);
    if (request.siteIds.length === 0) return null;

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
          mode: cleanupMode,
          totalSitesCleaned: 0,
          totalCookiesRemoved: 0,
          totalSkippedRunning: 0,
          totalSkippedLocked: 0,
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
        mode: cleanupMode,
        totalSitesCleaned: 0,
        totalCookiesRemoved: 0,
        totalSkippedRunning: 0,
        totalSkippedLocked: 0,
        outcomes: [],
        logs: [message],
        error: message,
      };
      setLastDryRunResult(fallback);
      return fallback;
    } finally {
      setIsDryRunning(false);
    }
  }, [cleanupMode, isElectron, payload, selectedSiteIds]);

  /** Executes surgical SQLite cookie deletion for selected sites and rescans if rows were removed. */
  const executeCleanup = useCallback(async (): Promise<CookieCleanupResult | null> => {
    if (!payload || selectedSiteIds.length === 0) return null;
    const request = buildCookieCleanupRequest(payload.sites, selectedSiteIds, cleanupMode, false);
    if (request.siteIds.length === 0) return null;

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
          mode: cleanupMode,
          totalSitesCleaned: 0,
          totalCookiesRemoved: 0,
          totalSkippedRunning: 0,
          totalSkippedLocked: 0,
          outcomes: [],
          logs: ['Desktop bridge unavailable.'],
          error: 'BRIDGE_UNAVAILABLE',
        };
      } else {
        result = runPreviewCookieCleanup(payload, request);
      }

      setLastCleanupResult(result);
      setLastDryRunResult(null);

      if (result.totalCookiesRemoved > 0 && isElectron) {
        await runCookieScan();
      }
      return result;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Site cookie cleanup couldn't complete.";
      const fallback: CookieCleanupResult = {
        success: false,
        dryRun: false,
        mode: cleanupMode,
        totalSitesCleaned: 0,
        totalCookiesRemoved: 0,
        totalSkippedRunning: 0,
        totalSkippedLocked: 0,
        outcomes: [],
        logs: [message],
        error: message,
      };
      setLastCleanupResult(fallback);
      return fallback;
    } finally {
      setIsCleaning(false);
    }
  }, [cleanupMode, isElectron, payload, runCookieScan, selectedSiteIds]);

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
    () => computeCookieSelectionSummary(payload?.sites ?? [], selectedSiteIds, cleanupMode),
    [payload, selectedSiteIds, cleanupMode]
  );

  return {
    isElectron,
    payload,
    isScanning,
    scanError,
    filter,
    browserFilter,
    searchQuery,
    sortBy,
    cleanupMode,
    filteredSites,
    selectedSiteIds,
    selectionSummary,
    isDryRunning,
    isCleaning,
    progressEvents,
    lastDryRunResult,
    lastCleanupResult,
    setFilter,
    setBrowserFilter,
    setSearchQuery,
    setSortBy,
    setCleanupMode,
    runCookieScan,
    toggleSite,
    toggleAllVisibleSites,
    selectAllTrackers,
    selectStaleSites,
    selectVisibleSites,
    clearSelection,
    runDryRun,
    executeCleanup,
    clearCleanupResults,
  };
}
