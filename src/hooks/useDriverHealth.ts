/**
 * @fileoverview Stateful React hook encapsulating Section 2 (Driver Health &
 * Stability Diagnostics) scanning, lookback window management, Section 1 driver
 * cross-linking, and UAC-elevated PnP device restarts.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DriverItem } from '../types/driver';
import type { DriverHealthScanPayload, RestartDeviceResult } from '../types/health';
import {
  correlateHealthWithDrivers,
  getPreviewDriverHealthPayload,
} from '../services/driverHealthService';

export interface UseDriverHealthOptions {
  initialLookbackDays?: number;
  autoScan?: boolean;
}

export interface DriverHealthController {
  isElectron: boolean;
  lookbackDays: number;
  payload: DriverHealthScanPayload | null;
  isScanning: boolean;
  scanError: string | null;
  restartingDeviceId: string | null;
  lastRestartResult: RestartDeviceResult | null;
  runHealthScan: (overrideLookbackDays?: number) => Promise<DriverHealthScanPayload | null>;
  changeLookbackDays: (days: number) => void;
  restartDevice: (deviceId: string) => Promise<RestartDeviceResult>;
  clearRestartResult: () => void;
}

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

  const driversRef = useRef(drivers);
  driversRef.current = drivers;

  const scanSeqRef = useRef(0);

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

  const changeLookbackDays = useCallback(
    (days: number) => {
      setLookbackDays(days);
      void runHealthScan(days);
    },
    [runHealthScan]
  );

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

  useEffect(() => {
    if (!autoScan) return;
    void runHealthScan(initialLookbackDays);
    // Run once on mount when autoScan is enabled; subsequent refreshes are explicit or via changeLookbackDays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoScan]);

  const payload = useMemo(() => {
    if (!rawPayload) return null;
    return correlateHealthWithDrivers(rawPayload, drivers);
  }, [rawPayload, drivers]);

  return {
    isElectron,
    lookbackDays,
    payload,
    isScanning,
    scanError,
    restartingDeviceId,
    lastRestartResult,
    runHealthScan,
    changeLookbackDays,
    restartDevice,
    clearRestartResult,
  };
}
