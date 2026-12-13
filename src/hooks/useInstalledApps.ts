/**
 * @fileoverview Stateful React hook encapsulating Section 4 (Installed Apps
 * Manager): Win32/MSI + Store + Winget discovery, driver cross-linking,
 * sequential uninstall batch queuing, live `onAppProgress` streaming, and
 * previewed leftover file cleanup.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DriverItem } from '../types/driver';
import type {
  AppLeftoverCleanupResult,
  AppProgressEvent,
  AppUninstallRequest,
  AppUninstallResult,
  InstalledAppItem,
  InstalledAppsScanPayload,
  LeftoverCandidate,
} from '../types/apps';
import {
  correlateAppsWithDrivers,
  getPreviewInstalledAppsPayload,
  runPreviewLeftoverCleanBlocked,
  runPreviewUninstallBlocked,
} from '../services/appManagerService';

/** Optional mount-time behavior flags for {@link useInstalledApps}. */
export interface UseInstalledAppsOptions {
  /** When `true` (default), scans installed apps on mount. */
  autoScan?: boolean;
}

/** Public controller exposed by {@link useInstalledApps} to Section 04 views. */
export interface InstalledAppsController {
  isElectron: boolean;
  payload: InstalledAppsScanPayload | null;
  apps: InstalledAppItem[];
  isScanning: boolean;
  scanError: string | null;
  includeSystemApps: boolean;
  setIncludeSystemApps: (show: boolean) => void;
  selectedAppId: string | null;
  setSelectedAppId: (id: string | null) => void;
  selectedApp: InstalledAppItem | null;
  queuedAppIds: string[];
  queuedApps: InstalledAppItem[];
  toggleQueueApp: (appId: string) => void;
  clearQueue: () => void;
  isUninstalling: boolean;
  isCleaningLeftovers: boolean;
  progressEvents: AppProgressEvent[];
  lastUninstallResult: AppUninstallResult | null;
  pendingLeftovers: LeftoverCandidate[];
  lastLeftoverResult: AppLeftoverCleanupResult | null;
  runAppScan: (opts?: { includeSystemApps?: boolean }) => Promise<InstalledAppsScanPayload | null>;
  executeUninstall: (request: AppUninstallRequest) => Promise<AppUninstallResult | null>;
  executeLeftoverCleanup: (
    leftoverIds: string[],
    dryRun?: boolean
  ) => Promise<AppLeftoverCleanupResult | null>;
  dismissLeftovers: () => void;
  clearResults: () => void;
}

/**
 * Root-mounted controller for Section 04 (Installed Apps Manager) so scan state
 * and queued selections persist across PatchBay tab switches.
 */
export function useInstalledApps(
  drivers: DriverItem[] = [],
  options: UseInstalledAppsOptions = {}
): InstalledAppsController {
  const { autoScan = true } = options;
  const isElectron = typeof window !== 'undefined' && !!window.electronAPI?.isElectron;

  const [payload, setPayload] = useState<InstalledAppsScanPayload | null>(null);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [includeSystemApps, setIncludeSystemAppsState] = useState<boolean>(false);

  const [selectedAppId, setSelectedAppId] = useState<string | null>(null);
  const [queuedAppIds, setQueuedAppIds] = useState<string[]>([]);

  const [isUninstalling, setIsUninstalling] = useState<boolean>(false);
  const [isCleaningLeftovers, setIsCleaningLeftovers] = useState<boolean>(false);
  const [progressEvents, setProgressEvents] = useState<AppProgressEvent[]>([]);
  const [lastUninstallResult, setLastUninstallResult] = useState<AppUninstallResult | null>(null);
  const [pendingLeftovers, setPendingLeftovers] = useState<LeftoverCandidate[]>([]);
  const [lastLeftoverResult, setLastLeftoverResult] = useState<AppLeftoverCleanupResult | null>(
    null
  );

  // Monotonic scan token used to discard stale out-of-order scan responses.
  const scanSeqRef = useRef(0);
  // Mirror latest system-apps toggle so callbacks read it without re-creating `runAppScan`.
  const includeSystemAppsRef = useRef(includeSystemApps);
  includeSystemAppsRef.current = includeSystemApps;

  // Subscribe to streaming main-process uninstall and leftover cleanup events,
  // capping the rolling ring buffer at 200 entries to keep rendering fast.
  useEffect(() => {
    if (!isElectron || !window.electronAPI?.onAppProgress) return;
    return window.electronAPI.onAppProgress((event) => {
      setProgressEvents((prev) => [...prev.slice(-199), event]);
    });
  }, [isElectron]);

  /** Scans installed Windows apps (or loads browser preview outside Electron builds). */
  const runAppScan = useCallback(
    async (opts?: { includeSystemApps?: boolean }): Promise<InstalledAppsScanPayload | null> => {
      const showSystem =
        typeof opts?.includeSystemApps === 'boolean'
          ? opts.includeSystemApps
          : includeSystemAppsRef.current;

      const seq = ++scanSeqRef.current;
      setIsScanning(true);
      setScanError(null);

      try {
        let result: InstalledAppsScanPayload;
        if (isElectron && window.electronAPI?.scanInstalledApps) {
          result = await window.electronAPI.scanInstalledApps({
            includeSystemApps: showSystem,
            includeWinget: true,
          });
        } else if (__ELECTRON_BUILD__) {
          // Zero-sample-data guarantee inside the packaged Windows desktop app.
          result = {
            scannedAt: new Date().toISOString(),
            status: 'unavailable',
            apps: [],
            totalInstalledCount: 0,
            bloatwareCount: 0,
            protectedHiddenCount: 0,
            totalEstimatedBytes: 0,
            wingetAvailable: false,
            warnings: [
              'Desktop bridge unavailable. Restart the PatchBay Windows app to scan installed apps.',
            ],
            error:
              'Desktop bridge unavailable. Restart the PatchBay Windows app to scan installed apps.',
          };
        } else {
          result = getPreviewInstalledAppsPayload({ includeSystemApps: showSystem });
        }

        // Drop response if a newer scan started while this IPC call was in flight.
        if (seq !== scanSeqRef.current) return null;
        if (!result || !Array.isArray(result.apps)) {
          setScanError('Installed apps scan returned an empty response.');
          return null;
        }
        setPayload(result);
        // Preserve current inspector selection if the app still exists; otherwise pick the first row.
        setSelectedAppId((prev) =>
          prev && result.apps.some((a) => a.id === prev) ? prev : result.apps[0]?.id ?? null
        );
        // Prune any queued IDs that were removed or hidden by the new scan.
        setQueuedAppIds((prev) => prev.filter((id) => result.apps.some((a) => a.id === id)));
        if (result.error) {
          setScanError(result.error);
        }
        return result;
      } catch (err) {
        if (seq !== scanSeqRef.current) return null;
        const message = err instanceof Error ? err.message : "Installed apps scan couldn't complete.";
        setScanError(message);
        return null;
      } finally {
        if (seq === scanSeqRef.current) {
          setIsScanning(false);
        }
      }
    },
    [isElectron]
  );

  /** Updates the protected-system-apps visibility toggle and triggers a fresh scan. */
  const setIncludeSystemApps = useCallback(
    (show: boolean) => {
      setIncludeSystemAppsState(show);
      includeSystemAppsRef.current = show;
      void runAppScan({ includeSystemApps: show });
    },
    [runAppScan]
  );

  /** Toggles an app's membership in the sequential batch-uninstall queue. */
  const toggleQueueApp = useCallback((appId: string) => {
    setQueuedAppIds((prev) =>
      prev.includes(appId) ? prev.filter((id) => id !== appId) : [...prev, appId]
    );
  }, []);

  /** Empties the batch-uninstall queue without affecting the current inspector selection. */
  const clearQueue = useCallback(() => {
    setQueuedAppIds([]);
  }, []);

  /** Executes a sequential uninstall batch and opens leftover review if leftovers were found. */
  const executeUninstall = useCallback(
    async (request: AppUninstallRequest): Promise<AppUninstallResult | null> => {
      if (!request.appIds || request.appIds.length === 0) return null;
      setIsUninstalling(true);
      setProgressEvents([]);
      setLastUninstallResult(null);
      setLastLeftoverResult(null);

      try {
        let result: AppUninstallResult;
        if (isElectron && window.electronAPI?.uninstallApps) {
          result = await window.electronAPI.uninstallApps(request);
        } else if (__ELECTRON_BUILD__) {
          result = {
            success: false,
            outcomes: [],
            leftovers: [],
            logs: ['Desktop bridge unavailable. Restart the PatchBay Windows app to uninstall apps.'],
            error: 'ELECTRON_BRIDGE_UNAVAILABLE',
          };
        } else {
          result = runPreviewUninstallBlocked(request);
        }

        setLastUninstallResult(result);
        if (result.leftovers && result.leftovers.length > 0) {
          setPendingLeftovers(result.leftovers);
        }
        if (result.success) {
          setQueuedAppIds((prev) => prev.filter((id) => !request.appIds.includes(id)));
          await runAppScan();
        }
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Uninstallation failed unexpectedly.';
        const failed: AppUninstallResult = {
          success: false,
          outcomes: [],
          leftovers: [],
          logs: [message],
          error: message,
        };
        setLastUninstallResult(failed);
        return failed;
      } finally {
        setIsUninstalling(false);
      }
    },
    [isElectron, runAppScan]
  );

  /** Executes verified server-side cleanup of user-selected leftover candidates. */
  const executeLeftoverCleanup = useCallback(
    async (leftoverIds: string[], dryRun = false): Promise<AppLeftoverCleanupResult | null> => {
      if (leftoverIds.length === 0) return null;
      setIsCleaningLeftovers(true);

      try {
        let result: AppLeftoverCleanupResult;
        if (isElectron && window.electronAPI?.cleanAppLeftovers) {
          result = await window.electronAPI.cleanAppLeftovers({ leftoverIds, dryRun });
        } else if (__ELECTRON_BUILD__) {
          result = {
            success: false,
            dryRun,
            totalBytesFreed: 0,
            totalItemsRemoved: 0,
            totalSkippedLocked: 0,
            outcomes: [],
            logs: ['Desktop bridge unavailable.'],
            error: 'ELECTRON_BRIDGE_UNAVAILABLE',
          };
        } else {
          result = runPreviewLeftoverCleanBlocked({ leftoverIds, dryRun });
        }

        setLastLeftoverResult(result);
        // Keep failed/locked leftover items visible for retry, removing only completed ones.
        if (!dryRun && result.success) {
          const cleanedIds = new Set(
            result.outcomes.filter((o) => o.status === 'done').map((o) => o.leftoverId)
          );
          setPendingLeftovers((prev) => prev.filter((l) => !cleanedIds.has(l.id)));
        }
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Leftover cleanup failed.';
        const failed: AppLeftoverCleanupResult = {
          success: false,
          dryRun,
          totalBytesFreed: 0,
          totalItemsRemoved: 0,
          totalSkippedLocked: 0,
          outcomes: [],
          logs: [message],
          error: message,
        };
        setLastLeftoverResult(failed);
        return failed;
      } finally {
        setIsCleaningLeftovers(false);
      }
    },
    [isElectron]
  );

  /** Clears pending post-uninstall leftover candidates and any prior cleanup report. */
  const dismissLeftovers = useCallback(() => {
    setPendingLeftovers([]);
    setLastLeftoverResult(null);
  }, []);

  /** Resets the last uninstall/leftover results and live progress log buffer. */
  const clearResults = useCallback(() => {
    setLastUninstallResult(null);
    setLastLeftoverResult(null);
    setProgressEvents([]);
  }, []);

  useEffect(() => {
    if (!autoScan) return;
    void runAppScan();
    // Run once on mount when autoScan is enabled; manual refreshes call runAppScan directly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoScan]);

  // Enrich discovered apps with matching Section 01 driver IDs for cross-navigation.
  const apps = useMemo(
    () => correlateAppsWithDrivers(payload?.apps ?? [], drivers),
    [payload, drivers]
  );

  // Resolve the currently inspected app, falling back to the first visible entry.
  const selectedApp = useMemo(
    () => apps.find((a) => a.id === selectedAppId) ?? apps[0] ?? null,
    [apps, selectedAppId]
  );

  // Materialize queued IDs into full app records for the batch-uninstall confirm modal.
  const queuedApps = useMemo(
    () => apps.filter((a) => queuedAppIds.includes(a.id)),
    [apps, queuedAppIds]
  );

  return {
    isElectron,
    payload,
    apps,
    isScanning,
    scanError,
    includeSystemApps,
    setIncludeSystemApps,
    selectedAppId,
    setSelectedAppId,
    selectedApp,
    queuedAppIds,
    queuedApps,
    toggleQueueApp,
    clearQueue,
    isUninstalling,
    isCleaningLeftovers,
    progressEvents,
    lastUninstallResult,
    pendingLeftovers,
    lastLeftoverResult,
    runAppScan,
    executeUninstall,
    executeLeftoverCleanup,
    dismissLeftovers,
    clearResults,
  };
}
