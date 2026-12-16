/**
 * @fileoverview Shared domain models for Section 2 (Driver Health & Stability Diagnostics).
 *
 * Consumed by `electron/driverHealth.cjs` (Phase 1A), `src/features/health/*` (Phase 1B),
 * and `tests/core/` + `tests/ui/` (Phase 1C).
 */

/** High-level health status tier driving CAD blueprint indicators. */
export type HealthSeverity = 'critical' | 'degraded' | 'healthy';

/** Categorized Windows telemetry sources monitored for driver instability. */
export type DriverCrashSource =
  | 'display_tdr'
  | 'kernel_pnp'
  | 'umdf_crash'
  | 'bugcheck'
  | 'kernel_power'
  | 'whea'
  | 'service_control_manager'
  | 'reliability';

/** Plug-and-Play device currently reporting a non-zero Windows ConfigManagerErrorCode. */
export interface FaultingDevice {
  deviceId: string;
  name: string;
  pnpClass: string;
  manufacturer?: string;
  service?: string;
  infName?: string;
  status: string;
  errorCode: number;
  errorSummary: string;
  remediationHint: string;
  severity: HealthSeverity;
  /** Optional cross-link to the matching `DriverItem.id` in Section 1 (Driver Updates). */
  matchedDriverId?: string;
}

/** Normalized driver crash, reset, load-failure, or BugCheck event from Windows Event Logs. */
export interface DriverCrashEvent {
  id: string;
  /** ISO-8601 UTC timestamp of the logged event. */
  timestamp: string;
  source: DriverCrashSource;
  provider: string;
  eventId: number;
  level: 'critical' | 'error' | 'warning' | 'info';
  /** Parsed `.sys` binary, service, or device name if identifiable from the event payload. */
  driverHint?: string;
  deviceId?: string;
  matchedDriverId?: string;
  summary: string;
  rawMessage: string;
}

/** Read-only metadata entry for a crash dump file in `C:\Windows\Minidump`. */
export interface MinidumpEntry {
  fileName: string;
  fullPath: string;
  timestamp: string;
  sizeBytes: number;
}

/** Aggregate stability telemetry and transparent deduction breakdown. */
export interface DriverHealthSummary {
  /** Deterministic 0–100 stability score (100 = no active faults or recent crashes). */
  stabilityScore: number;
  status: HealthSeverity;
  faultingDeviceCount: number;
  crashEventCount: number;
  tdrResetCount: number;
  minidumpCount: number;
  scoreDeductions: Array<{
    reason: string;
    points: number;
  }>;
}

/** Full payload returned by the `scan-driver-health` Electron IPC handler. */
export interface DriverHealthScanPayload {
  scannedAt: string;
  lookbackDays: number;
  status: 'ok' | 'partial' | 'unavailable' | 'preview' | 'not_implemented';
  warnings: string[];
  summary: DriverHealthSummary;
  faultingDevices: FaultingDevice[];
  crashEvents: DriverCrashEvent[];
  minidumps: MinidumpEntry[];
  error?: string;
}

/** Result returned by the optional UAC-elevated `restart-pnp-device` IPC handler. */
export interface RestartDeviceResult {
  success: boolean;
  deviceId: string;
  canceledByUser?: boolean;
  message: string;
  error?: string;
}
