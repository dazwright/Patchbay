/**
 * @fileoverview Stateful React hook encapsulating Section 2 (Driver Health &
 * Stability Diagnostics) scanning, lookback window management, Section 1 driver
 * cross-linking, and UAC-elevated PnP device restarts.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DriverItem } from '../types/driver';
import type { DriverHealthScanPayload, RestartDeviceResult } from '../types/health';
import {
  applyIgnoredHealthRules,
  correlateHealthWithDrivers,
  getPreviewDriverHealthPayload,
  type IgnoredHealthRule,
  type NewIgnoredHealthRule,
} from '../services/driverHealthService';

const STORAGE_IGNORED_HEALTH_KEY = 'patchbay_ignored_health_rules_v1';

/** Loads user-dismissed health rules from `localStorage`, filtering out malformed entries. */
function loadIgnoredRules(): IgnoredHealthRule[] {
  try {
    const raw = localStorage.getItem(STORAGE_IGNORED_HEALTH_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is IgnoredHealthRule =>
        !!item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.label === 'string' &&
        typeof item.source === 'string' &&
        typeof item.matchKey === 'string'
    );
  } catch {
    return [];
  }
}

/** Options controlling initial lookback window and auto-scan behavior for {@link useDriverHealth}. */
export interface UseDriverHealthOptions {
  initialLookbackDays?: number;
  autoScan?: boolean;
}

/** Public state and actions exposed by {@link useDriverHealth} to PC Health views. */
export interface DriverHealthController {
  isElectron: boolean;
  lookbackDays: number;
  payload: DriverHealthScanPayload | null;
  ignoredRules: IgnoredHealthRule[];
  hiddenEventCount: number;
  hiddenFaultCount: number;
  isScanning: boolean;
  scanError: string | null;
  restartingDeviceId: string | null;
  lastRestartResult: RestartDeviceResult | null;
  runHealthScan: (overrideLookbackDays?: number) => Promise<DriverHealthScanPayload | null>;
  changeLookbackDays: (days: number) => void;
  restartDevice: (deviceId: string) => Promise<RestartDeviceResult>;
  clearRestartResult: () => void;
  ignoreHealthRule: (rule: NewIgnoredHealthRule) => void;
  restoreHealthRule: (ruleId: string) => void;
  clearIgnoredRules: () => void;
}

/**
 * Manages Section 2 (Driver Health & Stability Diagnostics):
 *   - Scans PnP faults, Event Log crash history, and `C:\Windows\Minidump` files
 *   - Cross-links detected faults/crashes to Section 1 `DriverItem` entries
 *   - Applies and persists user-ignored rules (recomputing the stability score)
 *   - Dispatches optional UAC-elevated `pnputil.exe /restart-device` repairs
 */
export function useDriverHealth(
  drivers: DriverItem[],
  options: UseDriverHealthOptions = {}
): DriverHealthController {
  const { initialLookbackDays = 30, autoScan = true } = options;
  const isElectron = typeof window !== 'undefined' && !!window.electronAPI?.isElectron;

  const [lookbackDays, setLookbackDays] = useState<number>(initialLookbackDays);
  const [rawPayload, setRawPayload] = useState<DriverHealthScanPayload | null>(null);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [restartingDeviceId, setRestartingDeviceId] = useState<string | null>(null);
  const [lastRestartResult, setLastRestartResult] = useState<RestartDeviceResult | null>(null);
  const [ignoredRules, setIgnoredRules] = useState<IgnoredHealthRule[]>(() => loadIgnoredRules());

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_IGNORED_HEALTH_KEY, JSON.stringify(ignoredRules));
    } catch {
      // Ignore storage quota or restricted-mode errors.
    }
  }, [ignoredRules]);

  // Keep a ref to the latest Section 1 driver list so preview scans read fresh
  // drivers without adding `drivers` to `runHealthScan`'s dependency array.
  const driversRef = useRef(drivers);
  driversRef.current = drivers;

  // Monotonic counter ignores stale responses if the user switches lookback windows rapidly.
  const scanSeqRef = useRef(0);

  /** Executes a read-only Windows Event Log, PnP fault, and Minidump health scan. */
  const runHealthScan = useCallback(
    async (overrideLookbackDays?: number): Promise<DriverHealthScanPayload | null> => {
      const days = overrideLookbackDays ?? lookbackDays;
      const seq = ++scanSeqRef.current;
      setIsScanning(true);
      setScanError(null);

      try {
        let result: DriverHealthScanPayload;
        if (isElectron && window.electronAPI?.scanDriverHealth) {
          result = await window.electronAPI.scanDriverHealth({ lookbackDays: days });
        } else if (__ELECTRON_BUILD__) {
          result = {
            scannedAt: new Date().toISOString(),
            lookbackDays: days,
            status: 'unavailable',
            warnings: ['Desktop bridge unavailable. Restart the PatchBay Windows app to scan your PC.'],
            summary: {
              stabilityScore: 0,
              status: 'degraded',
              faultingDeviceCount: 0,
              crashEventCount: 0,
              tdrResetCount: 0,
              minidumpCount: 0,
              scoreDeductions: [],
            },
            faultingDevices: [],
            crashEvents: [],
            minidumps: [],
            error: 'Desktop bridge unavailable. Restart the PatchBay Windows app to scan your PC.',
          };
        } else {
          result = getPreviewDriverHealthPayload(driversRef.current, days);
        }

        if (seq !== scanSeqRef.current) return null;
        setRawPayload(result);
        if (result.error) {
          setScanError(result.error);
        }
        return result;
      } catch (err) {
        if (seq !== scanSeqRef.current) return null;
        const message = err instanceof Error ? err.message : "PC Health scan couldn't complete.";
        setScanError(message);
        return null;
      } finally {
        if (seq === scanSeqRef.current) {
          setIsScanning(false);
        }
      }
    },
    [isElectron, lookbackDays]
  );

  /** Updates the Event Log / Minidump lookback window (e.g., 7, 30, 90 days) and re-scans. */
  const changeLookbackDays = useCallback(
    (days: number) => {
      setLookbackDays(days);
      void runHealthScan(days);
    },
    [runHealthScan]
  );

  /** Triggers an elevated `pnputil.exe /restart-device` call and refreshes health on success. */
  const restartDevice = useCallback(
    async (deviceId: string): Promise<RestartDeviceResult> => {
      setRestartingDeviceId(deviceId);
      setLastRestartResult(null);

      try {
        let res: RestartDeviceResult;
        if (isElectron && window.electronAPI?.restartPnpDevice) {
          res = await window.electronAPI.restartPnpDevice(deviceId);
        } else {
          res = {
            success: false,
            deviceId,
            message: 'Restarting a device requires the PatchBay Windows desktop app.',
            error: 'PREVIEW_MODE',
          };
        }

        setLastRestartResult(res);
        if (res.success) {
          await runHealthScan();
        }
        return res;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Couldn't restart this device.";
        const failRes: RestartDeviceResult = {
          success: false,
          deviceId,
          message,
          error: message,
        };
        setLastRestartResult(failRes);
        return failRes;
      } finally {
        setRestartingDeviceId(null);
      }
    },
    [isElectron, runHealthScan]
  );

  const clearRestartResult = useCallback(() => {
    setLastRestartResult(null);
  }, []);

  /** Adds a persistent ignore rule so known benign events stop affecting the score. */
  const ignoreHealthRule = useCallback((rule: NewIgnoredHealthRule) => {
    setIgnoredRules((prev) => {
      if (prev.some((item) => item.id === rule.id)) return prev;
      return [...prev, { ...rule, ignoredAt: new Date().toISOString() }];
    });
  }, []);

  /** Removes a previously ignored rule so matching events/faults are counted again. */
  const restoreHealthRule = useCallback((ruleId: string) => {
    setIgnoredRules((prev) => prev.filter((item) => item.id !== ruleId));
  }, []);

  /** Restores all ignored health rules in one action. */
  const clearIgnoredRules = useCallback(() => {
    setIgnoredRules([]);
  }, []);

  useEffect(() => {
    if (!autoScan) return;
    void runHealthScan(initialLookbackDays);
    // Run once on mount when autoScan is enabled; subsequent refreshes are explicit or via changeLookbackDays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoScan]);

  const effective = useMemo(() => {
    if (!rawPayload) {
      return { payload: null, hiddenEventCount: 0, hiddenFaultCount: 0 };
    }
    const correlated = correlateHealthWithDrivers(rawPayload, drivers);
    return applyIgnoredHealthRules(correlated, ignoredRules);
  }, [rawPayload, drivers, ignoredRules]);

  return {
    isElectron,
    lookbackDays,
    payload: effective.payload,
    ignoredRules,
    hiddenEventCount: effective.hiddenEventCount,
    hiddenFaultCount: effective.hiddenFaultCount,
    isScanning,
    scanError,
    restartingDeviceId,
    lastRestartResult,
    runHealthScan,
    changeLookbackDays,
    restartDevice,
    clearRestartResult,
    ignoreHealthRule,
    restoreHealthRule,
    clearIgnoredRules,
  };
}
