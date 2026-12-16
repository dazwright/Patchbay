/**
 * @fileoverview Stateful React hook encapsulating Section 4 (Installed Apps
 * Manager): Win32/MSI + Store + Winget discovery, driver cross-linking,
 * sequential uninstall batch queuing, live `onAppProgress` streaming,
 * previewed leftover file cleanup, and persistent Uninstall History records.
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
  UninstalledAppRecord,
} from '../types/apps';
import {
  correlateAppsWithDrivers,
  getPreviewInstalledAppsPayload,
  runPreviewLeftoverCleanBlocked,
  runPreviewUninstallBlocked,
} from '../services/appManagerService';

const STORAGE_UNINSTALL_HISTORY_KEY = 'patchbay_uninstall_history_v1';
const MAX_HISTORY_RECORDS = 200;

/** Loads persisted uninstall history records safely from `localStorage`. */
function loadUninstallHistory(): UninstalledAppRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_UNINSTALL_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is UninstalledAppRecord =>
        !!item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        typeof item.uninstalledAt === 'string'
    );
  } catch {
    return [];
  }
}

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
  uninstallHistory: UninstalledAppRecord[];
  clearUninstallHistory: () => void;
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
 * and uninstall history persist across PatchBay tab switches.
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

  // Never pre-select the first app automatically so users cannot accidentally
  // uninstall an unintended program without explicitly picking it first.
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
  const [uninstallHistory, setUninstallHistory] = useState<UninstalledAppRecord[]>(() =>
    loadUninstallHistory()
  );

  const scanSeqRef = useRef(0);
  const includeSystemAppsRef = useRef(includeSystemApps);
  includeSystemAppsRef.current = includeSystemApps;
  const pendingLeftoversRef = useRef(pendingLeftovers);
  pendingLeftoversRef.current = pendingLeftovers;

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_UNINSTALL_HISTORY_KEY, JSON.stringify(uninstallHistory));
    } catch {
      // Ignore storage quota or restricted-mode errors.
    }
  }, [uninstallHistory]);

  // Subscribe to streaming main-process uninstall and leftover cleanup events.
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

        if (seq !== scanSeqRef.current) return null;
        if (!result || !Array.isArray(result.apps)) {
          setScanError('Installed apps scan returned an empty response.');
          return null;
        }
        setPayload(result);
        // Preserve explicit selection only if that app still exists; never default to apps[0].
        setSelectedAppId((prev) => (prev && result.apps.some((a) => a.id === prev) ? prev : null));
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

  /**
   * Toggles an app in the sequential uninstall queue AND focuses it in the
   * right-hand App Inspector Drawer so both panels stay strictly synchronized.
   */
  const toggleQueueApp = useCallback((appId: string) => {
    setSelectedAppId(appId);
    setQueuedAppIds((prev) =>
      prev.includes(appId) ? prev.filter((id) => id !== appId) : [...prev, appId]
    );
  }, []);

  const clearQueue = useCallback(() => {
    setQueuedAppIds([]);
  }, []);

  const clearUninstallHistory = useCallback(() => {
    setUninstallHistory([]);
  }, []);

  const apps = useMemo(
    () => correlateAppsWithDrivers(payload?.apps ?? [], drivers),
    [payload, drivers]
  );

  const appsRef = useRef(apps);
  appsRef.current = apps;

  /** Executes a sequential uninstall batch, records uninstalled apps, and surfaces leftovers. */
  const executeUninstall = useCallback(
    async (request: AppUninstallRequest): Promise<AppUninstallResult | null> => {
      if (!request.appIds || request.appIds.length === 0) return null;
      setIsUninstalling(true);
      setProgressEvents([]);
      setLastUninstallResult(null);
      setLastLeftoverResult(null);

      // Snapshot metadata before uninstallation + rescan removes these apps from the live list.
      const snapshotById = new Map(appsRef.current.map((a) => [a.id, a]));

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

        // Append every successfully removed app to the persistent Uninstall History log.
        const completedAt = new Date().toISOString();
        const newRecords: UninstalledAppRecord[] = (result.outcomes || [])
          .filter((o) => o.status === 'done')
          .map((o, idx) => {
            const snap = snapshotById.get(o.appId);
            return {
              id: `hist_${Date.now()}_${idx}_${o.appId}`,
              appId: o.appId,
              name: snap?.name || o.appName,
              publisher: snap?.publisher || 'Unknown Publisher',
              version: snap?.version || 'Unknown',
              source: snap?.source || 'win32',
              ...(typeof snap?.estimatedSizeBytes === 'number'
                ? { estimatedSizeBytes: snap.estimatedSizeBytes }
                : {}),
              uninstalledAt: completedAt,
              method: o.method,
              rebootRequired: o.rebootRequired,
              leftoversRemovedCount: 0,
              leftoverBytesFreed: 0,
              leftoversSkippedLocked: 0,
            };
          });

        if (newRecords.length > 0) {
          setUninstallHistory((prev) => [...newRecords, ...prev].slice(0, MAX_HISTORY_RECORDS));
        }

        if (result.leftovers && result.leftovers.length > 0) {
          setPendingLeftovers(result.leftovers);
        }
        if (result.success) {
          setQueuedAppIds((prev) => prev.filter((id) => !request.appIds.includes(id)));
          setSelectedAppId((prev) => (prev && request.appIds.includes(prev) ? null : prev));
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

      const leftoverAppMap = new Map(pendingLeftoversRef.current.map((l) => [l.id, l.appId]));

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
        if (!dryRun) {
          // Update matching Uninstall History records with cleaned leftover totals.
          const deltaByAppId = new Map<
            string,
            { removed: number; bytes: number; locked: number }
          >();
          for (const outcome of result.outcomes || []) {
            const appId = leftoverAppMap.get(outcome.leftoverId);
            if (!appId) continue;
            const prev = deltaByAppId.get(appId) ?? { removed: 0, bytes: 0, locked: 0 };
            prev.removed += outcome.itemsRemoved || 0;
            prev.bytes += outcome.bytesFreed || 0;
            prev.locked += outcome.skippedLocked || 0;
            deltaByAppId.set(appId, prev);
          }

          if (deltaByAppId.size > 0) {
            setUninstallHistory((prev) => {
              const updatedApps = new Set<string>();
              return prev.map((rec) => {
                const delta = deltaByAppId.get(rec.appId);
                if (!delta || updatedApps.has(rec.appId)) return rec;
                updatedApps.add(rec.appId);
                return {
                  ...rec,
                  leftoversRemovedCount: rec.leftoversRemovedCount + delta.removed,
                  leftoverBytesFreed: rec.leftoverBytesFreed + delta.bytes,
                  leftoversSkippedLocked: delta.locked,
                };
              });
            });
          }

          const cleanedIds = new Set(
            result.outcomes.filter((o) => o.status === 'done').map((o) => o.leftoverId)
          );
          if (cleanedIds.size > 0) {
            setPendingLeftovers((prev) => prev.filter((l) => !cleanedIds.has(l.id)));
          }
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

  const dismissLeftovers = useCallback(() => {
    setPendingLeftovers([]);
    setLastLeftoverResult(null);
  }, []);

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

  const selectedApp = useMemo(
    () => (selectedAppId ? apps.find((a) => a.id === selectedAppId) ?? null : null),
    [apps, selectedAppId]
  );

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
    uninstallHistory,
    clearUninstallHistory,
    runAppScan,
    executeUninstall,
    executeLeftoverCleanup,
    dismissLeftovers,
    clearResults,
  };
}
