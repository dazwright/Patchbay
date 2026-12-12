/**
 * @fileoverview Section 2 Core Engine: Driver Health & Stability Diagnostics.
 *
 * Performs strictly read-only, non-elevated Windows telemetry collection:
 *   1. Plug-and-Play device faults (`Win32_PnPEntity` with `ConfigManagerErrorCode != 0`),
 *      enriched with `.inf` names from `Win32_PnPSignedDriver`.
 *   2. Windows Event Log driver crash/reset history (`System`,
 *      `Microsoft-Windows-Kernel-PnP/Configuration`, and
 *      `Microsoft-Windows-DriverFrameworks-UserMode/Operational`):
 *        - Display TDR resets (`Display` Event 4101)
 *        - Kernel-PnP driver load/start failures (Events 219, 410, 411, 441, 442)
 *        - UMDF driver host crashes (Events 10110–10116)
 *        - BSOD BugChecks (`WER-SystemErrorReporting` / `BugCheck` Event 1001)
 *        - Unexpected Kernel-Power crashes (Event 41)
 *        - WHEA hardware/PCIe errors (Events 17–20, 46, 47)
 *        - Service Control Manager driver load failures (Event 7026 & driver-related 7000/7001/7023/7024/7031/7034)
 *   3. Read-only `C:\Windows\Minidump` inventory (gracefully degrades on `EACCES`).
 *   4. Deterministic 0–100 stability score with transparent deduction breakdown.
 *   5. Optional UAC-elevated PnP device restart via `pnputil.exe /restart-device`
 *      guarded by strict device instance ID allowlist validation.
 *
 * All parsing, classification, scoring, and validation helpers are pure Node.js
 * and exported so `tests/core/driverHealth.test.ts` can verify them offline
 * without booting Electron or mutating Windows state.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { parseDriverDateMs } = require('./utils.cjs');

const DEFAULT_LOOKBACK_DAYS = 30;
const MIN_LOOKBACK_DAYS = 1;
const MAX_LOOKBACK_DAYS = 365;
const MAX_CRASH_EVENTS = 200;

// ---------------------------------------------------------------------------
// ConfigManagerErrorCode Catalog
// ---------------------------------------------------------------------------

/**
 * Official Windows Plug-and-Play `ConfigManagerErrorCode` metadata mapped to
 * CAD health severity and operator remediation guidance.
 */
const CM_ERROR_CATALOG = {
  1: {
    severity: 'degraded',
    errorSummary: "This device isn't set up properly (Code 1).",
    remediationHint: 'Try reinstalling or updating this driver from the Drivers tab.',
  },
  3: {
    severity: 'degraded',
    errorSummary: 'The driver for this device may be damaged, or your PC is low on memory (Code 3).',
    remediationHint: 'Restart your computer, or reinstall the driver from the Drivers tab.',
  },
  10: {
    severity: 'critical',
    errorSummary: "This device couldn't start (Code 10).",
    remediationHint: 'Try restarting the device, installing a newer driver update, or undoing a recent change.',
  },
  12: {
    severity: 'critical',
    errorSummary: "This device doesn't have enough system resources to run (Code 12).",
    remediationHint: 'Try updating your motherboard drivers or disconnecting another device that may be conflicting.',
  },
  14: {
    severity: 'degraded',
    errorSummary: 'This device needs a PC restart before it can work properly (Code 14).',
    remediationHint: 'Restart your computer to finish applying pending driver changes.',
  },
  18: {
    severity: 'critical',
    errorSummary: 'The driver for this device needs to be reinstalled (Code 18).',
    remediationHint: 'Install a fresh driver update from the Drivers tab or Device Manager.',
  },
  19: {
    severity: 'critical',
    errorSummary: "Windows couldn't start this device because its settings are incomplete or damaged (Code 19).",
    remediationHint: 'Try restoring the previous driver version or using a Windows System Restore point.',
  },
  21: {
    severity: 'degraded',
    errorSummary: 'Windows is currently removing this device (Code 21).',
    remediationHint: 'Wait a few seconds and scan again, or restart your computer.',
  },
  22: {
    severity: 'degraded',
    errorSummary: 'This device is disabled (Code 22).',
    remediationHint: "Re-enable the device in Device Manager if you didn't turn it off on purpose.",
  },
  24: {
    severity: 'degraded',
    errorSummary: "This device isn't connected, isn't working properly, or is missing its drivers (Code 24).",
    remediationHint: 'Check that the cable or hardware is plugged in firmly, and check the Drivers tab for updates.',
  },
  28: {
    severity: 'critical',
    errorSummary: 'The drivers for this device are not installed (Code 28).',
    remediationHint: 'Check the Drivers tab to install a matching driver for this device.',
  },
  29: {
    severity: 'degraded',
    errorSummary: "This device is turned off in your computer's startup settings (Code 29).",
    remediationHint: "Enable the device in your computer's BIOS/startup settings, or check for a firmware update.",
  },
  31: {
    severity: 'critical',
    errorSummary: "Windows couldn't load the drivers needed for this device (Code 31).",
    remediationHint: 'Update or reinstall the driver, or restore the previous version if this started after an update.',
  },
  32: {
    severity: 'critical',
    errorSummary: 'The driver service for this device has been disabled (Code 32).',
    remediationHint: 'Reinstall the driver to restore its normal startup settings.',
  },
  37: {
    severity: 'critical',
    errorSummary: "Windows couldn't start the driver for this device (Code 37).",
    remediationHint: 'Try restarting the device or installing a fresh verified driver update.',
  },
  38: {
    severity: 'degraded',
    errorSummary: "Windows couldn't load the new driver because a previous copy is still in memory (Code 38).",
    remediationHint: 'Restart your computer so the older driver can close cleanly.',
  },
  39: {
    severity: 'critical',
    errorSummary: "Windows couldn't load this driver because it may be missing or damaged (Code 39).",
    remediationHint: 'Reinstall the driver, or run Windows System File Checker to repair damaged system files.',
  },
  41: {
    severity: 'critical',
    errorSummary: "Windows loaded the driver, but couldn't find the hardware device (Code 41).",
    remediationHint: 'Check the physical hardware connection and reinstall the driver.',
  },
  43: {
    severity: 'critical',
    errorSummary: 'Windows stopped this device because it reported a problem (Code 43).',
    remediationHint: 'Try restarting the device, reinstalling its driver, or checking its power or USB connection.',
  },
  45: {
    severity: 'degraded',
    errorSummary: "This device isn't currently connected to your computer (Code 45).",
    remediationHint: 'Reconnect the device if you need it, or ignore this if you unplugged it on purpose.',
  },
  47: {
    severity: 'degraded',
    errorSummary: 'This device has been prepared for safe removal (Code 47).',
    remediationHint: 'Unplug and reconnect the device, or restart your computer to use it again.',
  },
  48: {
    severity: 'critical',
    errorSummary: 'Windows blocked this driver because it is known to cause problems (Code 48).',
    remediationHint: 'Install a newer Windows-compatible driver from the Drivers tab.',
  },
  52: {
    severity: 'critical',
    errorSummary: "Windows couldn't verify the digital signature for this driver (Code 52).",
    remediationHint: 'Install an officially signed driver update from the Drivers tab.',
  },
};

/**
 * Clamps the requested event/minidump lookback window to a safe integer range.
 *
 * @param {unknown} rawDays
 * @returns {number}
 */
function clampLookbackDays(rawDays) {
  if (typeof rawDays !== 'number' || !Number.isFinite(rawDays) || rawDays <= 0) {
    return DEFAULT_LOOKBACK_DAYS;
  }
  return Math.max(MIN_LOOKBACK_DAYS, Math.min(MAX_LOOKBACK_DAYS, Math.round(rawDays)));
}

/**
 * Returns human-readable error metadata and severity for a Windows
 * `ConfigManagerErrorCode`.
 *
 * @param {number} errorCode
 * @returns {{ severity: 'critical' | 'degraded' | 'healthy', errorSummary: string, remediationHint: string }}
 */
function describeConfigManagerError(errorCode) {
  const code = Number(errorCode);
  if (!Number.isFinite(code) || code <= 0) {
    return {
      severity: 'healthy',
      errorSummary: 'Device is working properly (Code 0).',
      remediationHint: 'No action needed.',
    };
  }
  const known = CM_ERROR_CATALOG[code];
  if (known) {
    return { ...known };
  }
  return {
    severity: 'degraded',
    errorSummary: `Windows reported a hardware error (Code ${code}).`,
    remediationHint: 'Open Device Manager for more details or check the Drivers tab for an update.',
  };
}

// ---------------------------------------------------------------------------
// PnP Faulting Device Parser
// ---------------------------------------------------------------------------

/**
 * Normalizes a raw value into an array (PowerShell `ConvertTo-Json` collapses
 * single-element arrays into bare objects).
 *
 * @template T
 * @param {T | T[] | null | undefined} raw
 * @returns {T[]}
 */
function toArray(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') return [raw];
  return [];
}

/**
 * Normalizes raw `Win32_PnPEntity` records with non-zero `ConfigManagerErrorCode`
 * into sorted {@link FaultingDevice} entries.
 *
 * @param {unknown} rawDevices
 * @param {Record<string, string>} [infByDeviceId]
 * @returns {Array<object>}
 */
function parseFaultingDevices(rawDevices, infByDeviceId = {}) {
  const normalizedInfMap = new Map();
  if (infByDeviceId && typeof infByDeviceId === 'object') {
    for (const [key, val] of Object.entries(infByDeviceId)) {
      if (key && typeof val === 'string' && val.trim()) {
        normalizedInfMap.set(key.toUpperCase().trim(), val.trim());
      }
    }
  }

  const parsed = [];
  const seenIds = new Set();

  for (const item of toArray(rawDevices)) {
    if (!item || typeof item !== 'object') continue;
    const errorCode = Number(item.ConfigManagerErrorCode ?? item.errorCode ?? 0);
    if (!Number.isFinite(errorCode) || errorCode <= 0) continue;

    const deviceId = String(item.PNPDeviceID || item.DeviceID || item.deviceId || '').trim();
    if (!deviceId) continue;

    const dedupeKey = deviceId.toUpperCase();
    if (seenIds.has(dedupeKey)) continue;
    seenIds.add(dedupeKey);

    const name = String(item.Name || item.Caption || item.Description || item.name || deviceId).trim();
    const pnpClass = String(item.PNPClass || item.DeviceClass || item.pnpClass || 'Unknown').trim() || 'Unknown';
    const manufacturer = String(item.Manufacturer || item.manufacturer || '').trim() || undefined;
    const service = String(item.Service || item.service || '').trim() || undefined;
    const rawInf = String(item.InfName || item.infName || '').trim();
    const infName = rawInf || normalizedInfMap.get(dedupeKey) || undefined;
    const status = String(item.Status || item.status || 'Error').trim() || 'Error';

    const desc = describeConfigManagerError(errorCode);
    parsed.push({
      deviceId,
      name,
      pnpClass,
      ...(manufacturer ? { manufacturer } : {}),
      ...(service ? { service } : {}),
      ...(infName ? { infName } : {}),
      status,
      errorCode,
      errorSummary: desc.errorSummary,
      remediationHint: desc.remediationHint,
      severity: desc.severity,
    });
  }

  const severityRank = { critical: 0, degraded: 1, healthy: 2 };
  parsed.sort((a, b) => {
    const rankDiff = (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9);
    if (rankDiff !== 0) return rankDiff;
    if (a.errorCode !== b.errorCode) return a.errorCode - b.errorCode;
    return a.name.localeCompare(b.name);
  });

  return parsed;
}

// ---------------------------------------------------------------------------
// Event Log Parsing & Driver/Device Extraction
// ---------------------------------------------------------------------------

/** Regex capturing Windows PnP device instance or hardware IDs inside event text. */
const RE_EMBEDDED_DEVICE_ID =
  /\b((?:PCI|USB|HDAUDIO|HID|ACPI|BTH(?:HF|LE|MODEM|MS|ENUM)?|DISPLAY|SCSI|IDE|STORAGE|SWD|ROOT|NVME|PCIIDE|MONITOR|UMB|SD|MF)\\[A-Za-z0-9&_.\-{}:#]+(?:\\[A-Za-z0-9&_.\-{}:#]+)*)/i;

/** Generic OS binaries skipped when a more specific third-party `.sys` is present. */
const GENERIC_OS_BINARIES = new Set(['ntoskrnl.exe', 'ntkrnlmp.exe', 'hal.dll', 'win32k.sys', 'win32kbase.sys']);

/**
 * Keyword heuristic used to filter Service Control Manager events (7000/7001/7023/7024/7031/7034)
 * strictly to genuine driver/kernel service failures rather than ordinary Windows user-space
 * services (such as Network List Service or Bluetooth User Support Service).
 */
const RE_SCM_DRIVER_RELEVANT =
  /\bdriver\b|\.sys\b|\bkernel\b|\bpnp\b|\bwudf\b|\bnvlddmkm\b|\bamdkmdag\b|\bigdkmd\b|\bdirectx\b|\bgraphics driver\b|\baudio driver\b|\bnetwork driver\b/i;

/**
 * Extracts a likely kernel/user-mode driver binary, `.inf`, or service name
 * from a Windows Event Log message.
 *
 * @param {string} message
 * @param {string} [provider]
 * @param {number} [eventId]
 * @returns {string | undefined}
 */
function extractDriverHint(message, provider = '', eventId = 0) {
  if (!message || typeof message !== 'string') return undefined;

  // 1. Display TDR: "Display driver nvlddmkm stopped responding and has successfully recovered."
  if (/^display$/i.test(provider) || eventId === 4101) {
    const tdrMatch = /Display driver\s+([A-Za-z0-9_.-]+)\s+stopped responding/i.exec(message);
    if (tdrMatch && tdrMatch[1]) {
      const name = tdrMatch[1].trim();
      return name.toLowerCase().endsWith('.sys') ? name : `${name}.sys`;
    }
  }

  // 2. Kernel-PnP 219: "The driver \Driver\WudfRd failed to load for the device ..."
  const kernelDriverPath = /\\Driver\\([A-Za-z0-9_.-]+)/i.exec(message);
  if (kernelDriverPath && kernelDriverPath[1]) {
    return kernelDriverPath[1].trim();
  }

  // 3. Explicit `.sys` filename in message (preferring non-generic driver binaries).
  const sysMatches = Array.from(message.matchAll(/\b([A-Za-z0-9_-]+\.sys)\b/gi)).map((m) => m[1]);
  const specificSys = sysMatches.find((name) => !GENERIC_OS_BINARIES.has(name.toLowerCase()));
  if (specificSys) return specificSys;
  if (sysMatches.length > 0) return sysMatches[0];

  // 4. Kernel-PnP 411 structured lines ("Driver Name: oem42.inf" or "Service: nvlddmkm").
  const driverNameLine = /Driver Name:\s*([A-Za-z0-9_.-]+\.inf)/i.exec(message);
  if (driverNameLine && driverNameLine[1]) {
    return driverNameLine[1].trim();
  }

  // 5. SCM 7026 boot/system-start driver list.
  if (eventId === 7026) {
    const bootDrivers = /did not load:\s*[\r\n]+\s*([A-Za-z0-9_.-]+)/i.exec(message);
    if (bootDrivers && bootDrivers[1]) {
      return bootDrivers[1].trim();
    }
  }

  // 6. SCM 7000/7001/7023/7024/7031/7034: "The <Name> service failed to start..."
  if (/service control manager/i.test(provider)) {
    const svcMatch = /The\s+([^\r\n]+?)\s+service\s+(?:failed|terminated|depends|exited)/i.exec(message);
    if (svcMatch && svcMatch[1] && svcMatch[1].trim().length <= 80) {
      return svcMatch[1].trim();
    }
  }

  // 7. UMDF `.dll` driver mention.
  const umdfDll = /\b([A-Za-z0-9_-]+\.dll)\b/i.exec(message);
  if (umdfDll && umdfDll[1] && !GENERIC_OS_BINARIES.has(umdfDll[1].toLowerCase())) {
    return umdfDll[1];
  }

  // 8. Generic `Service: <name>` or `oemXX.inf` fallback.
  const infMatch = /\b(oem\d+\.inf|[A-Za-z0-9_-]+\.inf)\b/i.exec(message);
  if (infMatch && infMatch[1]) {
    return infMatch[1].trim();
  }

  return undefined;
}

/**
 * Extracts an embedded Windows PnP device ID from an Event Log message.
 *
 * @param {string} message
 * @returns {string | undefined}
 */
function extractDeviceIdFromMessage(message) {
  if (!message || typeof message !== 'string') return undefined;
  const match = RE_EMBEDDED_DEVICE_ID.exec(message);
  if (!match || !match[1]) return undefined;
  return match[1].replace(/[.,;:'")]+$/, '').trim() || undefined;
}

/**
 * Normalizes a Windows Event Log numeric level or display name to PatchBay's
 * 4-tier event severity.
 *
 * @param {unknown} levelValue
 * @param {unknown} levelDisplayName
 * @returns {'critical' | 'error' | 'warning' | 'info'}
 */
function normalizeEventLevel(levelValue, levelDisplayName) {
  const num = Number(levelValue);
  if (num === 1) return 'critical';
  if (num === 2) return 'error';
  if (num === 3) return 'warning';
  if (num === 4 || num === 0) return 'info';

  const label = String(levelDisplayName || '').toLowerCase();
  if (label.includes('critical')) return 'critical';
  if (label.includes('error')) return 'error';
  if (label.includes('warn')) return 'warning';
  return 'info';
}

/**
 * Collapses a raw multi-line Windows Event Log message into a concise one-line summary.
 *
 * @param {string} rawMessage
 * @param {string} fallback
 * @returns {string}
 */
function compactEventSummary(rawMessage, fallback) {
  const cleaned = String(rawMessage || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(' — ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return fallback;
  return cleaned.length > 180 ? `${cleaned.slice(0, 177)}...` : cleaned;
}

/**
 * Classifies a raw Windows Event Log record into a PatchBay {@link DriverCrashSource},
 * severity level, relevance flag, and operator-readable summary.
 *
 * @param {{ provider?: string, eventId?: number, level?: unknown, levelDisplayName?: unknown, message?: string }} rawEvent
 * @returns {{ relevant: boolean, source: string, level: 'critical' | 'error' | 'warning' | 'info', summary: string }}
 */
function classifyCrashEvent(rawEvent) {
  const provider = String(rawEvent?.provider || rawEvent?.ProviderName || '').trim();
  const providerLower = provider.toLowerCase();
  const eventId = Number(rawEvent?.eventId ?? rawEvent?.Id ?? 0);
  const message = String(rawEvent?.message || rawEvent?.Message || '').trim();
  const baseLevel = normalizeEventLevel(rawEvent?.level ?? rawEvent?.Level, rawEvent?.levelDisplayName ?? rawEvent?.LevelDisplayName);

  // Display TDR Reset (Event 4101)
  if (providerLower === 'display' && eventId === 4101) {
    const driver = extractDriverHint(message, provider, eventId);
    return {
      relevant: true,
      source: 'display_tdr',
      level: 'warning',
      summary: driver
        ? `Graphics driver ${driver} froze briefly and recovered.`
        : compactEventSummary(message, 'Graphics driver froze briefly and recovered.'),
    };
  }

  // BSOD BugCheck (Event 1001)
  if (
    (providerLower === 'microsoft-windows-wer-systemerrorreporting' || providerLower === 'bugcheck') &&
    eventId === 1001
  ) {
    const codeMatch = /bugcheck was:\s*(0x[0-9a-f]+)/i.exec(message);
    return {
      relevant: true,
      source: 'bugcheck',
      level: 'critical',
      summary: codeMatch
        ? `Your PC restarted after a Blue Screen crash (${codeMatch[1]}).`
        : compactEventSummary(message, 'Your PC restarted after a Blue Screen crash.'),
    };
  }

  // Unexpected Kernel-Power Reboot / Crash (Event 41)
  if (providerLower === 'microsoft-windows-kernel-power' && eventId === 41) {
    return {
      relevant: true,
      source: 'kernel_power',
      level: 'critical',
      summary: 'Your PC restarted unexpectedly without shutting down cleanly.',
    };
  }

  // Kernel-PnP Driver Load / Device Start Failures
  // Note: Event 410 ("Device was started") and 441/442 ("Device migrated / not migrated")
  // are informational lifecycle logs, NOT crashes — only 219 and 411 represent load/start failures.
  if (providerLower === 'microsoft-windows-kernel-pnp' && [219, 411].includes(eventId)) {
    const driver = extractDriverHint(message, provider, eventId);
    const level = eventId === 411 ? 'error' : baseLevel === 'info' ? 'warning' : baseLevel;
    return {
      relevant: true,
      source: 'kernel_pnp',
      level,
      summary: driver
        ? `Windows had trouble starting a driver (${driver}).`
        : compactEventSummary(message, 'Windows had trouble starting a device driver.'),
    };
  }

  // UMDF User-Mode Driver Framework Crashes
  if (
    providerLower.includes('driverframeworks-usermode') &&
    [10110, 10111, 10112, 10114, 10115, 10116].includes(eventId)
  ) {
    return {
      relevant: true,
      source: 'umdf_crash',
      level: eventId === 10110 || eventId === 10111 ? 'critical' : 'error',
      summary: compactEventSummary(message, 'A device driver crashed and stopped responding.'),
    };
  }

  // WHEA Hardware / PCIe Errors
  if (providerLower === 'microsoft-windows-whea-logger' && [17, 18, 19, 20, 46, 47].includes(eventId)) {
    const isFatal = [18, 20, 46].includes(eventId);
    return {
      relevant: true,
      source: 'whea',
      level: isFatal ? 'critical' : 'warning',
      summary: compactEventSummary(
        message,
        isFatal
          ? 'Windows recorded a serious hardware error.'
          : 'Windows detected and corrected a minor hardware error.'
      ),
    };
  }

  // Service Control Manager Driver Load Failures
  if (providerLower === 'service control manager' && [7000, 7001, 7023, 7024, 7026, 7031, 7034].includes(eventId)) {
    const isDriverRelevant = eventId === 7026 || RE_SCM_DRIVER_RELEVANT.test(message);
    if (!isDriverRelevant) {
      return { relevant: false, source: 'service_control_manager', level: baseLevel, summary: '' };
    }
    return {
      relevant: true,
      source: 'service_control_manager',
      level: baseLevel === 'info' ? 'error' : baseLevel,
      summary: compactEventSummary(message, 'A driver service failed to start.'),
    };
  }

  // Reliability / Application Error driver telemetry (when explicitly supplied)
  if (
    providerLower.includes('reliability') ||
    providerLower === 'windows error reporting' ||
    providerLower === 'application error'
  ) {
    if (!RE_SCM_DRIVER_RELEVANT.test(message)) {
      return { relevant: false, source: 'reliability', level: baseLevel, summary: '' };
    }
    return {
      relevant: true,
      source: 'reliability',
      level: baseLevel === 'info' ? 'warning' : baseLevel,
      summary: compactEventSummary(message, 'Windows recorded a driver stability issue.'),
    };
  }

  return { relevant: false, source: 'reliability', level: baseLevel, summary: '' };
}

/**
 * Converts a Windows Event Log timestamp (ISO string, `/Date(ms)/`, or Date)
 * to a canonical ISO-8601 UTC string.
 *
 * @param {unknown} rawTime
 * @returns {string}
 */
function normalizeEventTimestamp(rawTime) {
  if (rawTime instanceof Date && !Number.isNaN(rawTime.getTime())) {
    return rawTime.toISOString();
  }
  const ms = parseDriverDateMs(rawTime);
  if (!Number.isNaN(ms)) {
    return new Date(ms).toISOString();
  }
  return new Date(0).toISOString();
}

/**
 * Normalizes, filters, deduplicates, and sorts raw Windows Event Log records
 * into {@link DriverCrashEvent} entries.
 *
 * @param {unknown} rawEvents
 * @param {{ maxEvents?: number }} [opts]
 * @returns {Array<object>}
 */
function parseCrashEvents(rawEvents, opts = {}) {
  const maxEvents = typeof opts.maxEvents === 'number' && opts.maxEvents > 0 ? opts.maxEvents : MAX_CRASH_EVENTS;
  const results = [];
  const seen = new Set();

  for (const raw of toArray(rawEvents)) {
    if (!raw || typeof raw !== 'object') continue;

    const provider = String(raw.ProviderName || raw.provider || '').trim();
    const eventId = Number(raw.Id ?? raw.eventId ?? 0);
    const rawMessage = String(raw.Message || raw.message || '').trim();
    if (!provider || !Number.isFinite(eventId) || eventId <= 0) continue;

    const classification = classifyCrashEvent({
      provider,
      eventId,
      level: raw.Level ?? raw.level,
      levelDisplayName: raw.LevelDisplayName ?? raw.levelDisplayName,
      message: rawMessage,
    });
    if (!classification.relevant) continue;

    const timestamp = normalizeEventTimestamp(raw.TimeCreated ?? raw.timestamp);
    const recordId = raw.RecordId !== undefined && raw.RecordId !== null ? String(raw.RecordId) : '';
    const dedupeKey = `${provider.toLowerCase()}|${eventId}|${timestamp}|${recordId || rawMessage.slice(0, 80)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const stableHash = crypto
      .createHash('sha1')
      .update(dedupeKey)
      .digest('hex')
      .slice(0, 12);

    const driverHint = extractDriverHint(rawMessage, provider, eventId);
    const deviceId = extractDeviceIdFromMessage(rawMessage);

    results.push({
      id: `${classification.source}-${eventId}-${recordId || stableHash}`,
      timestamp,
      source: classification.source,
      provider,
      eventId,
      level: classification.level,
      ...(driverHint ? { driverHint } : {}),
      ...(deviceId ? { deviceId } : {}),
      summary: classification.summary,
      rawMessage,
    });
  }

  results.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  return results.slice(0, maxEvents);
}

// ---------------------------------------------------------------------------
// Minidump Read-Only Inventory
// ---------------------------------------------------------------------------

/**
 * Inventories `.dmp` crash dump files inside `minidumpDir` strictly read-only.
 * Degrades gracefully when the folder does not exist (`ENOENT`, normal on healthy
 * PCs) or returns `EACCES`/`EPERM` under a non-elevated account.
 *
 * @param {string} [minidumpDir]
 * @param {{ lookbackDays?: number, nowMs?: number }} [opts]
 * @returns {{ minidumps: Array<object>, warning: string | null, accessDenied: boolean }}
 */
function scanMinidumpDirectory(minidumpDir, opts = {}) {
  const targetDir =
    minidumpDir || path.join(process.env.SystemRoot || 'C:\\Windows', 'Minidump');
  const lookbackDays = clampLookbackDays(opts.lookbackDays);
  const nowMs = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const cutoffMs = nowMs - lookbackDays * 24 * 60 * 60 * 1000;

  let entries;
  try {
    entries = fs.readdirSync(targetDir, { withFileTypes: true });
  } catch (err) {
    const code = err && err.code;
    if (code === 'ENOENT') {
      return { minidumps: [], warning: null, accessDenied: false };
    }
    if (code === 'EACCES' || code === 'EPERM') {
      return {
        minidumps: [],
        warning: "Couldn't check Blue Screen crash files without administrator access.",
        accessDenied: true,
      };
    }
    return {
      minidumps: [],
      warning: `Couldn't read the Windows crash report folder: ${err?.message || 'Unknown error'}`,
      accessDenied: false,
    };
  }

  const minidumps = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/\.dmp$/i.test(entry.name)) continue;
    const fullPath = path.join(targetDir, entry.name);
    try {
      const st = fs.statSync(fullPath);
      if (st.mtimeMs < cutoffMs) continue;
      minidumps.push({
        fileName: entry.name,
        fullPath,
        timestamp: new Date(st.mtimeMs).toISOString(),
        sizeBytes: st.size,
      });
    } catch {
      // Skip individual unreadable files without failing the entire scan.
    }
  }

  minidumps.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  return { minidumps, warning: null, accessDenied: false };
}

// ---------------------------------------------------------------------------
// Deterministic 0–100 Stability Score Engine
// ---------------------------------------------------------------------------

/**
 * Computes a deterministic `0–100` host stability score with an auditable
 * breakdown of every deduction applied.
 *
 * @param {{ faultingDevices?: Array<object>, crashEvents?: Array<object>, minidumps?: Array<object> }} input
 * @returns {object} {@link DriverHealthSummary}
 */
function computeStabilitySummary({ faultingDevices = [], crashEvents = [], minidumps = [] } = {}) {
  const deductions = [];

  const criticalFaults = faultingDevices.filter((d) => d.severity === 'critical').length;
  const degradedFaults = faultingDevices.filter((d) => d.severity === 'degraded').length;

  const bugcheckEvents = crashEvents.filter((e) => e.source === 'bugcheck').length;
  const kernelPowerEvents = crashEvents.filter((e) => e.source === 'kernel_power').length;
  const tdrResets = crashEvents.filter((e) => e.source === 'display_tdr').length;
  const umdfCrashes = crashEvents.filter((e) => e.source === 'umdf_crash').length;
  const wheaCritical = crashEvents.filter((e) => e.source === 'whea' && e.level === 'critical').length;
  const wheaCorrected = crashEvents.filter((e) => e.source === 'whea' && e.level !== 'critical').length;
  const driverLoadFailures = crashEvents.filter(
    (e) =>
      e.source === 'kernel_pnp' ||
      e.source === 'service_control_manager' ||
      e.source === 'reliability'
  ).length;

  if (criticalFaults > 0) {
    deductions.push({
      reason: `${criticalFaults} device${criticalFaults === 1 ? '' : 's'} with a serious error`,
      points: Math.min(45, criticalFaults * 15),
    });
  }

  if (degradedFaults > 0) {
    deductions.push({
      reason: `${degradedFaults} device${degradedFaults === 1 ? '' : 's'} needing attention`,
      points: Math.min(15, degradedFaults * 5),
    });
  }

  // Deduplicate BSOD penalty across BugCheck 1001 events and .dmp minidump files.
  const bsodIncidents = Math.max(bugcheckEvents, minidumps.length);
  if (bsodIncidents > 0) {
    deductions.push({
      reason: `${bsodIncidents} Blue Screen crash${bsodIncidents === 1 ? '' : 'es'}`,
      points: Math.min(45, bsodIncidents * 15),
    });
  }

  if (wheaCritical > 0) {
    deductions.push({
      reason: `${wheaCritical} serious hardware error${wheaCritical === 1 ? '' : 's'}`,
      points: Math.min(36, wheaCritical * 12),
    });
  }

  if (kernelPowerEvents > 0) {
    deductions.push({
      reason: `${kernelPowerEvents} unexpected shutdown or restart${kernelPowerEvents === 1 ? '' : 's'}`,
      points: Math.min(24, kernelPowerEvents * 8),
    });
  }

  if (tdrResets > 0) {
    deductions.push({
      reason: `${tdrResets} graphics freeze${tdrResets === 1 ? '' : 's'} and recovery`,
      points: Math.min(24, tdrResets * 6),
    });
  }

  if (umdfCrashes > 0) {
    deductions.push({
      reason: `${umdfCrashes} device driver crash${umdfCrashes === 1 ? '' : 'es'}`,
      points: Math.min(18, umdfCrashes * 6),
    });
  }

  if (driverLoadFailures > 0) {
    deductions.push({
      reason: `${driverLoadFailures} driver${driverLoadFailures === 1 ? '' : 's'} failed to start`,
      points: Math.min(16, driverLoadFailures * 4),
    });
  }

  if (wheaCorrected > 0) {
    deductions.push({
      reason: `${wheaCorrected} minor hardware warning${wheaCorrected === 1 ? '' : 's'}`,
      points: Math.min(12, wheaCorrected * 3),
    });
  }

  const totalDeduction = deductions.reduce((acc, item) => acc + item.points, 0);
  const stabilityScore = Math.max(0, Math.min(100, 100 - totalDeduction));

  let status = 'healthy';
  if (stabilityScore < 60 || criticalFaults > 0 || wheaCritical > 0) {
    status = 'critical';
  } else if (
    stabilityScore < 90 ||
    faultingDevices.length > 0 ||
    crashEvents.length > 0 ||
    minidumps.length > 0
  ) {
    status = 'degraded';
  }

  return {
    stabilityScore,
    status,
    faultingDeviceCount: faultingDevices.length,
    crashEventCount: crashEvents.length,
    tdrResetCount: tdrResets,
    minidumpCount: minidumps.length,
    scoreDeductions: deductions,
  };
}

// ---------------------------------------------------------------------------
// Strict PnP Device Instance ID Validation (for UAC Restart)
// ---------------------------------------------------------------------------

const RE_VALID_PNP_ENUMERATOR =
  /^(?:PCI|USB|HDAUDIO|HID|ACPI|BTH(?:HF|LE|MODEM|MS|ENUM)?|DISPLAY|SCSI|IDE|STORAGE|SWD|ROOT|NVME|PCIIDE|MONITOR|PRINTENUM|WSDPRINT|UMB|VMBUS|SD|ISAPNP|MF)\\/i;

const RE_VALID_PNP_CHARS = /^[A-Za-z0-9\\&_.\-{}:#]+$/;

/**
 * Strictly validates a Windows PnP device instance ID before allowing it to be
 * passed to an elevated `pnputil.exe /restart-device` command.
 *
 * Rejects empty values, shell metacharacters, whitespace, path traversal, and
 * unrecognized device enumerators.
 *
 * @param {unknown} rawDeviceId
 * @returns {string | null} Sanitized device ID, or `null` if invalid/unsafe.
 */
function validatePnpDeviceId(rawDeviceId) {
  if (typeof rawDeviceId !== 'string') return null;
  const trimmed = rawDeviceId.trim();
  if (!trimmed || trimmed.length > 256) return null;
  if (trimmed.startsWith('-') || trimmed.startsWith('/') || trimmed.includes('..')) return null;
  if (!RE_VALID_PNP_ENUMERATOR.test(trimmed)) return null;
  if (!RE_VALID_PNP_CHARS.test(trimmed)) return null;
  return trimmed;
}

// ---------------------------------------------------------------------------
// Live Windows Read-Only Health Collector
// ---------------------------------------------------------------------------

/**
 * Builds the strictly read-only, non-elevated PowerShell script that gathers
 * faulting PnP entities, matching signed driver INF metadata, and recent
 * driver-related Windows Event Log entries.
 *
 * @param {number} lookbackDays
 * @returns {string}
 */
function buildHealthScanPowerShellScript(lookbackDays) {
  const days = clampLookbackDays(lookbackDays);
  return `
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$since = (Get-Date).AddDays(-${days})
$warnings = @()
$events = @()
$checksSucceeded = 0

$faulting = @()
$infByDeviceId = @{}
try {
  $faulting = @(Get-CimInstance -ClassName Win32_PnPEntity -Filter "ConfigManagerErrorCode <> 0" -ErrorAction Stop |
    Select-Object PNPDeviceID, Name, Caption, Description, PNPClass, Manufacturer, Service, Status, ConfigManagerErrorCode)
  $checksSucceeded++

  if ($faulting.Count -gt 0) {
    $signed = @(Get-CimInstance -ClassName Win32_PnPSignedDriver -ErrorAction SilentlyContinue |
      Where-Object { $_.DeviceID -ne $null -and $_.InfName -ne $null } |
      Select-Object DeviceID, InfName)
    foreach ($s in $signed) {
      $key = ([string]$s.DeviceID).Trim()
      if ($key -and -not $infByDeviceId.ContainsKey($key)) {
        $infByDeviceId[$key] = [string]$s.InfName
      }
    }
  }
} catch {
  $warnings += "Couldn't check hardware errors: $($_.Exception.Message)"
}

function Get-PatchBayEvents([hashtable]$filter, [int]$maxEvents, [string]$channelLabel) {
  $outEvents = @()
  $outWarning = $null
  try {
    $found = @(Get-WinEvent -FilterHashtable $filter -MaxEvents $maxEvents -ErrorAction Stop)
    foreach ($ev in $found) {
      $outEvents += [PSCustomObject]@{
        RecordId = $ev.RecordId
        ProviderName = [string]$ev.ProviderName
        Id = [int]$ev.Id
        Level = $ev.Level
        LevelDisplayName = [string]$ev.LevelDisplayName
        TimeCreated = $ev.TimeCreated.ToUniversalTime().ToString('o')
        Message = [string]$ev.Message
      }
    }
  } catch {
    $msg = [string]$_.Exception.Message
    $fqid = [string]$_.FullyQualifiedErrorId
    if (-not ($fqid -match 'NoMatchingEventsFound' -or $msg -match 'No events were found')) {
      if ($fqid -match 'UnauthorizedAccess' -or $msg -match 'Access is denied|UnauthorizedAccess|unauthorized operation|privilege') {
        $outWarning = "Couldn't read the $channelLabel log without administrator access."
      } else {
        $outWarning = "Couldn't read the $channelLabel log: $msg"
      }
    }
  }
  return [PSCustomObject]@{ events = $outEvents; warning = $outWarning }
}

$queries = @(
  @{
    label = 'System'
    max = 180
    filter = @{
      LogName = 'System'
      StartTime = $since
      Id = @(17, 18, 19, 20, 41, 46, 47, 219, 1001, 4101, 7000, 7001, 7023, 7024, 7026, 7031, 7034, 10110, 10111)
    }
  },
  @{
    label = 'Kernel-PnP/Configuration'
    max = 60
    filter = @{
      LogName = 'Microsoft-Windows-Kernel-PnP/Configuration'
      StartTime = $since
      Id = @(411)
    }
  },
  @{
    label = 'DriverFrameworks-UserMode/Operational'
    max = 60
    filter = @{
      LogName = 'Microsoft-Windows-DriverFrameworks-UserMode/Operational'
      StartTime = $since
      Id = @(10110, 10111, 10112, 10114, 10115, 10116)
    }
  }
)

foreach ($q in $queries) {
  $res = Get-PatchBayEvents -filter $q.filter -maxEvents $q.max -channelLabel $q.label
  if ($res.events -and $res.events.Count -gt 0) {
    $events += $res.events
  }
  if ($res.warning) {
    $warnings += $res.warning
  } else {
    $checksSucceeded++
  }
}

$payload = [PSCustomObject]@{
  faultingDevices = @($faulting)
  infByDeviceId = $infByDeviceId
  crashEvents = @($events)
  warnings = @($warnings)
  checksSucceeded = $checksSucceeded
}
$payload | ConvertTo-Json -Depth 5 -Compress
`;
}

/**
 * Executes a full read-only Driver Health & Stability scan on the local Windows host.
 *
 * @param {{ lookbackDays?: number, minidumpDir?: string, platform?: string, execPowerShell?: (script: string) => Promise<object> }} [opts]
 * @returns {Promise<object>} {@link DriverHealthScanPayload}
 */
async function scanDriverHealth(opts = {}) {
  const lookbackDays = clampLookbackDays(opts.lookbackDays);
  const scannedAt = new Date().toISOString();
  const platform = opts.platform || process.platform;

  if (platform !== 'win32') {
    return {
      scannedAt,
      lookbackDays,
      status: 'unavailable',
      warnings: ['PC Health checks only work in the Windows desktop app.'],
      summary: computeStabilitySummary(),
      faultingDevices: [],
      crashEvents: [],
      minidumps: [],
      error: 'UNSUPPORTED_PLATFORM',
    };
  }

  const runPs =
    typeof opts.execPowerShell === 'function'
      ? opts.execPowerShell
      : (script) =>
          new Promise((resolve, reject) => {
            // Use UTF-16LE Base64 -EncodedCommand so multiline PowerShell scripts
            // with quotes/hashtables never suffer Windows argv quoting mangling.
            const encoded = Buffer.from(script, 'utf16le').toString('base64');
            execFile(
              'powershell.exe',
              ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
              { maxBuffer: 32 * 1024 * 1024, windowsHide: true, timeout: 30000 },
              (error, stdout, stderr) => {
                if (error) {
                  reject(new Error((stderr || error.message || 'PC health scan failed.').trim()));
                  return;
                }
                const clean = (stdout || '').trim().replace(/^\uFEFF/, '');
                if (!clean) {
                  reject(new Error('Windows returned no health information.'));
                  return;
                }
                try {
                  resolve(JSON.parse(clean));
                } catch {
                  reject(new Error("Couldn't read the health scan results from Windows."));
                }
              }
            );
          });

  const minidumpResult = scanMinidumpDirectory(opts.minidumpDir, { lookbackDays });
  const warnings = [];
  if (minidumpResult.warning) warnings.push(minidumpResult.warning);

  let rawPs;
  try {
    rawPs = await runPs(buildHealthScanPowerShellScript(lookbackDays));
  } catch (err) {
    const errMsg = err?.message || "Couldn't check Windows device errors and crash history.";
    warnings.push(errMsg);
    const summary = computeStabilitySummary({ minidumps: minidumpResult.minidumps });
    return {
      scannedAt,
      lookbackDays,
      status: minidumpResult.minidumps.length > 0 ? 'partial' : 'unavailable',
      warnings,
      summary,
      faultingDevices: [],
      crashEvents: [],
      minidumps: minidumpResult.minidumps,
      error: errMsg,
    };
  }

  const psWarnings = toArray(rawPs?.warnings)
    .map((w) => String(w || '').trim())
    .filter(Boolean);
  warnings.push(...psWarnings);

  const faultingDevices = parseFaultingDevices(rawPs?.faultingDevices, rawPs?.infByDeviceId || {});
  const crashEvents = parseCrashEvents(rawPs?.crashEvents);
  const summary = computeStabilitySummary({
    faultingDevices,
    crashEvents,
    minidumps: minidumpResult.minidumps,
  });

  // If every PowerShell check failed AND minidumps couldn't be inspected, don't
  // pretend the host passed a healthy scan — report 'unavailable' honestly.
  const allChecksBlocked =
    typeof rawPs?.checksSucceeded === 'number' &&
    rawPs.checksSucceeded === 0 &&
    Boolean(minidumpResult.accessDenied || minidumpResult.warning);

  return {
    scannedAt,
    lookbackDays,
    status: allChecksBlocked ? 'unavailable' : warnings.length > 0 ? 'partial' : 'ok',
    warnings,
    summary,
    faultingDevices,
    crashEvents,
    minidumps: minidumpResult.minidumps,
    ...(allChecksBlocked
      ? {
          error:
            "Windows blocked access to hardware error and crash logs. Run PatchBay as Administrator to view your PC Health score.",
        }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// Optional UAC-Elevated PnP Device Restart (`pnputil.exe /restart-device`)
// ---------------------------------------------------------------------------

/**
 * Restarts a single Windows Plug-and-Play device instance via UAC-elevated
 * `pnputil.exe /restart-device "<deviceId>"`.
 *
 * @param {unknown} rawDeviceId
 * @param {{ runElevatedScript?: (scriptPath: string) => Promise<{ error: Error | null, stderr: string, canceled: boolean }>, platform?: string }} [opts]
 * @returns {Promise<object>} {@link RestartDeviceResult}
 */
async function restartPnpDevice(rawDeviceId, opts = {}) {
  const platform = opts.platform || process.platform;
  const fallbackId = typeof rawDeviceId === 'string' ? rawDeviceId.trim() : '';

  if (platform !== 'win32') {
    return {
      success: false,
      deviceId: fallbackId,
      message: 'Restarting a device is only supported on Windows.',
      error: 'UNSUPPORTED_PLATFORM',
    };
  }

  const validDeviceId = validatePnpDeviceId(rawDeviceId);
  if (!validDeviceId) {
    return {
      success: false,
      deviceId: fallbackId,
      message: 'This device ID is invalid, so the restart was canceled for safety.',
      error: 'INVALID_DEVICE_ID',
    };
  }

  if (typeof opts.runElevatedScript !== 'function') {
    return {
      success: false,
      deviceId: validDeviceId,
      message: "Couldn't request Windows administrator permission to restart this device.",
      error: 'ELEVATION_RUNNER_UNAVAILABLE',
    };
  }

  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-restart-'));
  const scriptPath = path.join(jobDir, 'restart-device.ps1');
  const outPath = path.join(jobDir, 'output.txt');

  const safeId = validDeviceId.replace(/'/g, "''");
  const safeOut = outPath.replace(/'/g, "''");

  const psScript = `
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$output = & pnputil.exe /restart-device '${safeId}' 2>&1 | Out-String
$code = $LASTEXITCODE
[System.IO.File]::WriteAllText('${safeOut}', "$code\`n$output", $utf8NoBom)
exit $code
`;

  try {
    fs.writeFileSync(scriptPath, psScript, 'utf8');
    const { error, stderr, canceled } = await opts.runElevatedScript(scriptPath);

    let exitCode = error ? 1 : 0;
    let pnpOutput = '';
    if (fs.existsSync(outPath)) {
      const raw = fs.readFileSync(outPath, 'utf8');
      const nl = raw.indexOf('\n');
      if (nl !== -1) {
        const parsedCode = Number(raw.slice(0, nl).trim());
        if (!Number.isNaN(parsedCode)) exitCode = parsedCode;
        pnpOutput = raw.slice(nl + 1).trim();
      } else {
        pnpOutput = raw.trim();
      }
    }

    if (canceled) {
      return {
        success: false,
        deviceId: validDeviceId,
        canceledByUser: true,
        message: 'Windows administrator permission was canceled, so the device was not restarted.',
        error: 'UAC_CANCELED',
      };
    }

    const cleanOutput = (pnpOutput || stderr || '').replace(/\s+/g, ' ').trim();
    if (exitCode === 0) {
      return {
        success: true,
        deviceId: validDeviceId,
        message: cleanOutput || 'Device restarted successfully.',
      };
    }
    if (exitCode === 3010) {
      return {
        success: true,
        deviceId: validDeviceId,
        message: cleanOutput || 'Device restart is queued — please restart your computer to finish.',
      };
    }

    return {
      success: false,
      deviceId: validDeviceId,
      message: cleanOutput || `Couldn't restart the device (error code ${exitCode}).`,
      error: cleanOutput || `PNPUTIL_EXIT_${exitCode}`,
    };
  } finally {
    try {
      fs.rmSync(jobDir, { recursive: true, force: true });
    } catch {
      // Ignore temporary directory cleanup errors.
    }
  }
}

module.exports = {
  DEFAULT_LOOKBACK_DAYS,
  CM_ERROR_CATALOG,
  clampLookbackDays,
  describeConfigManagerError,
  parseFaultingDevices,
  extractDriverHint,
  extractDeviceIdFromMessage,
  classifyCrashEvent,
  parseCrashEvents,
  scanMinidumpDirectory,
  computeStabilitySummary,
  validatePnpDeviceId,
  buildHealthScanPowerShellScript,
  scanDriverHealth,
  restartPnpDevice,
};
