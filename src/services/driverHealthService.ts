/**
 * @fileoverview Renderer-side Driver Health correlation & browser preview service.
 *
 * Cross-links Section 2 (`DriverHealthScanPayload`) faulting devices and crash
 * events to matching Section 1 (`DriverItem`) nodes so operators can jump
 * directly from a stability fault to patching or rolling back the driver.
 */

import type { DriverItem } from '../types/driver';
import type {
  DriverCrashEvent,
  DriverCrashSource,
  DriverHealthScanPayload,
  DriverHealthSummary,
  FaultingDevice,
  HealthSeverity,
  MinidumpEntry,
} from '../types/health';

export const HEALTH_LOOKBACK_OPTIONS = [7, 30, 90] as const;

export type ActionPriority = 'critical' | 'recommended' | 'monitor';

/** Persisted user decision to accept/mute a known benign or unresolvable driver warning. */
export interface IgnoredHealthRule {
  /** Deterministic key: `fault:<UPPER_DEVICE_ID>` or `<source>|<culpritKey>`. */
  id: string;
  label: string;
  source: 'faulting_device' | DriverCrashSource;
  matchKey: string;
  ignoredAt: string;
}

export type NewIgnoredHealthRule = Omit<IgnoredHealthRule, 'ignoredAt'>;

/** A grouped, deduplicated set of repeating crash events sharing the same source & culprit. */
export interface CrashEventGroup {
  key: string;
  source: DriverCrashSource;
  culpritLabel: string;
  driverHint?: string;
  deviceId?: string;
  matchedDriverId?: string;
  level: DriverCrashEvent['level'];
  count: number;
  latestTimestamp: string;
  sampleSummary: string;
  events: DriverCrashEvent[];
  ignoreRule: NewIgnoredHealthRule;
}

/** Plain-English prioritized recommendation telling the user what happened and what to do next. */
export interface HealthActionItem {
  id: string;
  priority: ActionPriority;
  category: 'faulting_device' | DriverCrashSource;
  title: string;
  occurrences: number;
  latestTimestamp?: string;
  whatItMeans: string;
  steps: string[];
  isKnownBenign?: boolean;
  matchedDriverId?: string;
  matchedDriverName?: string;
  hasAvailableUpdate?: boolean;
  faultingDeviceId?: string;
  filterSource?: DriverCrashSource;
  filterQuery?: string;
  showDeviceManager?: boolean;
  showSystemProtection?: boolean;
  ignoreRule?: NewIgnoredHealthRule;
}

const RE_PCI_BASE = /^(PCI\\VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4})/i;
const RE_HDA_BASE = /^(HDAUDIO\\FUNC_01&VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4})/i;
const RE_USB_BASE = /^(USB\\VID_[0-9A-F]{4}&PID_[0-9A-F]{4})/i;
const RE_VEN_DEV = /(VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4}|VID_[0-9A-F]{4}&PID_[0-9A-F]{4})/i;

/**
 * Extracts a canonical uppercase base Hardware ID (`PCI\VEN_...&DEV_...`,
 * `USB\VID_...&PID_...`, `HDAUDIO\...`) for resilient cross-matching between
 * PnP instance IDs and WMI signed driver records.
 */
export function extractBaseHardwareId(rawId?: string): string {
  if (!rawId) return '';
  const upper = rawId.toUpperCase().trim();
  const pci = RE_PCI_BASE.exec(upper);
  if (pci) return pci[1];
  const hda = RE_HDA_BASE.exec(upper);
  if (hda) return hda[1];
  const usb = RE_USB_BASE.exec(upper);
  if (usb) return usb[1];
  const venDev = RE_VEN_DEV.exec(upper);
  if (venDev) return venDev[1];
  return upper.split('&SUBSYS_')[0].split('&REV_')[0];
}

function normalizeToken(value?: string): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** Well-known kernel driver `.sys` prefixes mapped to hardware category + vendor tokens. */
const KNOWN_DRIVER_HINTS: Array<{
  pattern: RegExp;
  category: DriverItem['category'];
  vendorTokens: string[];
}> = [
  { pattern: /^nvlddmkm|nvvad|nvvhci/i, category: 'display', vendorTokens: ['nvidia'] },
  { pattern: /^amdkmdag|atikmpag|amdwddmg/i, category: 'display', vendorTokens: ['amd', 'radeon'] },
  { pattern: /^igdkmd|igfx|xe/i, category: 'display', vendorTokens: ['intel'] },
  { pattern: /^netwtw|e1d|e2fn|e1r|ixg/i, category: 'network', vendorTokens: ['intel'] },
  { pattern: /^rt640|rtcx21|rtwlan|rtux64/i, category: 'network', vendorTokens: ['realtek'] },
  { pattern: /^rtkvhd|rtkv/i, category: 'audio', vendorTokens: ['realtek'] },
  { pattern: /^ibtusb|bthport|bthusb/i, category: 'bluetooth', vendorTokens: ['intel', 'bluetooth', 'realtek', 'mediatek'] },
  { pattern: /^stornvme|iaStor|secnvme/i, category: 'storage', vendorTokens: ['nvme', 'samsung', 'intel', 'amd', 'storage'] },
];

interface DriverLookupIndex {
  byExactId: Map<string, DriverItem>;
  byBaseId: Map<string, DriverItem>;
  byInf: Map<string, DriverItem>;
  byNameNorm: Map<string, DriverItem>;
  all: DriverItem[];
}

function buildDriverLookupIndex(drivers: DriverItem[]): DriverLookupIndex {
  const byExactId = new Map<string, DriverItem>();
  const byBaseId = new Map<string, DriverItem>();
  const byInf = new Map<string, DriverItem>();
  const byNameNorm = new Map<string, DriverItem>();

  for (const d of drivers) {
    const hwUpper = String(d.hardwareId || '').toUpperCase().trim();
    if (hwUpper) {
      if (!byExactId.has(hwUpper)) byExactId.set(hwUpper, d);
      const base = extractBaseHardwareId(hwUpper);
      if (base && !byBaseId.has(base)) byBaseId.set(base, d);
    }

    const infLower = String(d.infFile || '').toLowerCase().trim();
    if (infLower && infLower !== 'pending.inf' && infLower !== '—' && !byInf.has(infLower)) {
      byInf.set(infLower, d);
    }

    const nameNorm = normalizeToken(d.name);
    if (nameNorm && !byNameNorm.has(nameNorm)) {
      byNameNorm.set(nameNorm, d);
    }
  }

  return { byExactId, byBaseId, byInf, byNameNorm, all: drivers };
}

function matchFaultingDeviceToDriver(
  device: FaultingDevice,
  index: DriverLookupIndex
): string | undefined {
  if (device.matchedDriverId) return device.matchedDriverId;

  const exactId = device.deviceId.toUpperCase().trim();
  const byExact = index.byExactId.get(exactId);
  if (byExact) return byExact.id;

  const baseId = extractBaseHardwareId(exactId);
  if (baseId) {
    const byBase = index.byBaseId.get(baseId);
    if (byBase) return byBase.id;
  }

  if (device.infName) {
    const byInf = index.byInf.get(device.infName.toLowerCase().trim());
    if (byInf) return byInf.id;
  }

  const nameNorm = normalizeToken(device.name);
  if (nameNorm) {
    const byName = index.byNameNorm.get(nameNorm);
    if (byName) return byName.id;
  }

  return undefined;
}

function matchCrashEventToDriver(
  event: DriverCrashEvent,
  index: DriverLookupIndex
): string | undefined {
  if (event.matchedDriverId) return event.matchedDriverId;

  if (event.deviceId) {
    const exactId = event.deviceId.toUpperCase().trim();
    const byExact = index.byExactId.get(exactId);
    if (byExact) return byExact.id;

    const baseId = extractBaseHardwareId(exactId);
    if (baseId) {
      const byBase = index.byBaseId.get(baseId);
      if (byBase) return byBase.id;
    }
  }

  if (event.driverHint) {
    const hintLower = event.driverHint.toLowerCase().trim();
    const byInf = index.byInf.get(hintLower);
    if (byInf) return byInf.id;

    const hintStem = hintLower.replace(/\.(sys|dll|inf)$/i, '');
    for (const rule of KNOWN_DRIVER_HINTS) {
      if (rule.pattern.test(hintStem)) {
        const matched = index.all.find((d) => {
          if (d.category !== rule.category) return false;
          const haystack = `${d.name} ${d.manufacturer}`.toLowerCase();
          return rule.vendorTokens.some((tok) => haystack.includes(tok));
        });
        if (matched) return matched.id;
      }
    }

    // Fallback: match display TDR resets directly to the host's primary display adapter.
    if (event.source === 'display_tdr') {
      const displayNode = index.all.find((d) => d.category === 'display');
      if (displayNode) return displayNode.id;
    }

    // Fallback: stem matches a driver INF or device name token (>= 5 chars to avoid false positives).
    if (hintStem.length >= 5) {
      const direct = index.all.find(
        (d) =>
          d.infFile.toLowerCase().includes(hintStem) ||
          d.name.toLowerCase().includes(hintStem)
      );
      if (direct) return direct.id;
    }
  }

  return undefined;
}

/**
 * Pure helper that cross-links faulting PnP devices and crash events in a
 * {@link DriverHealthScanPayload} to their matching Section 1 {@link DriverItem} IDs.
 */
export function correlateHealthWithDrivers(
  payload: DriverHealthScanPayload,
  drivers: DriverItem[]
): DriverHealthScanPayload {
  if (!drivers || drivers.length === 0) return payload;
  const index = buildDriverLookupIndex(drivers);

  const faultingDevices = payload.faultingDevices.map((dev) => {
    const matchedDriverId = matchFaultingDeviceToDriver(dev, index);
    return matchedDriverId ? { ...dev, matchedDriverId } : dev;
  });

  const crashEvents = payload.crashEvents.map((ev) => {
    const matchedDriverId = matchCrashEventToDriver(ev, index);
    return matchedDriverId ? { ...ev, matchedDriverId } : ev;
  });

  return {
    ...payload,
    faultingDevices,
    crashEvents,
  };
}

/**
 * Generates a realistic browser-preview {@link DriverHealthScanPayload} when
 * running outside the Windows Electron desktop app (`npm run dev`).
 */
export function getPreviewDriverHealthPayload(
  drivers: DriverItem[],
  lookbackDays = 30
): DriverHealthScanPayload {
  const now = Date.now();
  const displayDriver = drivers.find((d) => d.category === 'display');
  const networkDriver = drivers.find((d) => d.category === 'network');

  const rawPayload: DriverHealthScanPayload = {
    scannedAt: new Date(now).toISOString(),
    lookbackDays,
    status: 'preview',
    warnings: [
      'Preview mode: showing sample health data. Open the PatchBay Windows app to scan your actual PC.',
    ],
    summary: {
      stabilityScore: 75,
      status: 'degraded',
      faultingDeviceCount: 1,
      crashEventCount: 2,
      tdrResetCount: 1,
      minidumpCount: 0,
      scoreDeductions: [
        { reason: '1 device with a serious error', points: 15 },
        { reason: '1 graphics freeze and recovery', points: 6 },
        { reason: '1 driver failed to start', points: 4 },
      ],
    },
    faultingDevices: [
      {
        deviceId: networkDriver?.hardwareId || 'PCI\\VEN_8086&DEV_15F3&SUBSYS_00008086&REV_03',
        name: networkDriver?.name || 'Intel(R) Ethernet Controller (3) I225-V',
        pnpClass: 'Net',
        manufacturer: networkDriver?.manufacturer || 'Intel',
        service: 'e2fnexpress',
        infName: networkDriver?.infFile || 'oem14.inf',
        status: 'Error',
        errorCode: 10,
        errorSummary: "This device couldn't start (Code 10).",
        remediationHint:
          'Try restarting the device, installing a newer driver update, or undoing a recent change.',
        severity: 'critical',
      },
    ],
    crashEvents: [
      {
        id: 'display_tdr-4101-preview1',
        timestamp: new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString(),
        source: 'display_tdr',
        provider: 'Display',
        eventId: 4101,
        level: 'warning',
        driverHint: 'nvlddmkm.sys',
        deviceId: displayDriver?.hardwareId,
        summary: 'Graphics driver nvlddmkm.sys froze briefly and recovered.',
        rawMessage:
          'Display driver nvlddmkm stopped responding and has successfully recovered.',
      },
      {
        id: 'kernel_pnp-219-preview2',
        timestamp: new Date(now - 5 * 24 * 60 * 60 * 1000).toISOString(),
        source: 'kernel_pnp',
        provider: 'Microsoft-Windows-Kernel-PnP',
        eventId: 219,
        level: 'warning',
        driverHint: 'WudfRd',
        deviceId: networkDriver?.hardwareId || 'PCI\\VEN_8086&DEV_15F3&SUBSYS_00008086&REV_03',
        summary: 'Windows had trouble starting a driver (WudfRd).',
        rawMessage:
          'The driver \\Driver\\WudfRd failed to load for the device PCI\\VEN_8086&DEV_15F3&SUBSYS_00008086&REV_03.',
      },
    ],
    minidumps: [],
  };

  return correlateHealthWithDrivers(rawPayload, drivers);
}

// ---------------------------------------------------------------------------
// Culprit Grouping & Plain-English Action Plan ("What To Do Next")
// ---------------------------------------------------------------------------

const LEVEL_RANK: Record<DriverCrashEvent['level'], number> = {
  critical: 0,
  error: 1,
  warning: 2,
  info: 3,
};

const PRIORITY_RANK: Record<ActionPriority, number> = {
  critical: 0,
  recommended: 1,
  monitor: 2,
};

function getEventCulpritKey(ev: DriverCrashEvent): { key: string; label: string; query: string } {
  if (ev.driverHint) {
    const clean = ev.driverHint.trim();
    return { key: `hint:${clean.toLowerCase()}`, label: clean, query: clean };
  }
  if (ev.deviceId) {
    const base = extractBaseHardwareId(ev.deviceId) || ev.deviceId.toUpperCase();
    return { key: `dev:${base}`, label: base, query: base };
  }
  if (ev.matchedDriverId) {
    return { key: `drv:${ev.matchedDriverId}`, label: ev.provider, query: ev.provider };
  }
  return {
    key: `evt:${ev.provider.toLowerCase()}:${ev.eventId}`,
    label: `${ev.provider} (Event ${ev.eventId})`,
    query: String(ev.eventId),
  };
}

export function getEventGroupKey(ev: DriverCrashEvent): string {
  const culprit = getEventCulpritKey(ev);
  return `${ev.source}|${culprit.key}`;
}

export function createFaultIgnoreRule(device: FaultingDevice): NewIgnoredHealthRule {
  const matchKey = device.deviceId.toUpperCase().trim();
  return {
    id: `fault:${matchKey}`,
    label: `${device.name} (Code ${device.errorCode})`,
    source: 'faulting_device',
    matchKey,
  };
}

/**
 * Recomputes the deterministic 0–100 stability summary after applying user-ignored
 * health rules, mirroring `computeStabilitySummary` in `electron/driverHealth.cjs`.
 */
export function recomputeHealthSummary(
  faultingDevices: FaultingDevice[],
  crashEvents: DriverCrashEvent[],
  minidumps: MinidumpEntry[]
): DriverHealthSummary {
  const deductions: Array<{ reason: string; points: number }> = [];

  const criticalFaults = faultingDevices.filter((d) => d.severity === 'critical').length;
  const degradedFaults = faultingDevices.filter((d) => d.severity === 'degraded').length;
  const bugcheckEvents = crashEvents.filter((e) => e.source === 'bugcheck').length;
  const kernelPowerEvents = crashEvents.filter((e) => e.source === 'kernel_power').length;
  const tdrResets = crashEvents.filter((e) => e.source === 'display_tdr').length;
  const umdfCrashes = crashEvents.filter((e) => e.source === 'umdf_crash').length;
  const wheaCritical = crashEvents.filter(
    (e) => e.source === 'whea' && e.level === 'critical'
  ).length;
  const wheaCorrected = crashEvents.filter(
    (e) => e.source === 'whea' && e.level !== 'critical'
  ).length;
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
      reason: `${kernelPowerEvents} unexpected shutdown or restart${
        kernelPowerEvents === 1 ? '' : 's'
      }`,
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

  let status: HealthSeverity = 'healthy';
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

/**
 * Filters out any faulting devices or crash events that the user has explicitly
 * accepted/ignored, and recalculates the host stability score accordingly.
 */
export function applyIgnoredHealthRules(
  payload: DriverHealthScanPayload,
  ignoredRules: IgnoredHealthRule[]
): {
  payload: DriverHealthScanPayload;
  hiddenEventCount: number;
  hiddenFaultCount: number;
} {
  if (!ignoredRules || ignoredRules.length === 0) {
    return { payload, hiddenEventCount: 0, hiddenFaultCount: 0 };
  }

  const ignoredIds = new Set(ignoredRules.map((r) => r.id));

  const visibleFaults = payload.faultingDevices.filter(
    (dev) => !ignoredIds.has(`fault:${dev.deviceId.toUpperCase().trim()}`)
  );
  const visibleEvents = payload.crashEvents.filter(
    (ev) => !ignoredIds.has(getEventGroupKey(ev))
  );

  const hiddenFaultCount = payload.faultingDevices.length - visibleFaults.length;
  const hiddenEventCount = payload.crashEvents.length - visibleEvents.length;

  if (hiddenFaultCount === 0 && hiddenEventCount === 0) {
    return { payload, hiddenEventCount: 0, hiddenFaultCount: 0 };
  }

  return {
    payload: {
      ...payload,
      faultingDevices: visibleFaults,
      crashEvents: visibleEvents,
      summary: recomputeHealthSummary(visibleFaults, visibleEvents, payload.minidumps),
    },
    hiddenEventCount,
    hiddenFaultCount,
  };
}

/**
 * Collapses repeating Windows Event Log entries sharing the same crash category
 * and culprit driver/device so operators see e.g. 3 distinct causes instead of
 * 70 individual chronological lines.
 */
export function groupCrashEvents(events: DriverCrashEvent[]): CrashEventGroup[] {
  const groups = new Map<string, CrashEventGroup>();

  for (const ev of events) {
    const culprit = getEventCulpritKey(ev);
    const groupKey = `${ev.source}|${culprit.key}`;
    const existing = groups.get(groupKey);

    if (!existing) {
      groups.set(groupKey, {
        key: groupKey,
        source: ev.source,
        culpritLabel: culprit.label,
        driverHint: ev.driverHint,
        deviceId: ev.deviceId,
        matchedDriverId: ev.matchedDriverId,
        level: ev.level,
        count: 1,
        latestTimestamp: ev.timestamp,
        sampleSummary: ev.summary,
        events: [ev],
        ignoreRule: {
          id: groupKey,
          label: culprit.label,
          source: ev.source,
          matchKey: culprit.key,
        },
      });
    } else {
      existing.count += 1;
      existing.events.push(ev);
      if (LEVEL_RANK[ev.level] < LEVEL_RANK[existing.level]) {
        existing.level = ev.level;
      }
      if (Date.parse(ev.timestamp) > Date.parse(existing.latestTimestamp)) {
        existing.latestTimestamp = ev.timestamp;
        existing.sampleSummary = ev.summary;
      }
      if (!existing.matchedDriverId && ev.matchedDriverId) {
        existing.matchedDriverId = ev.matchedDriverId;
      }
      if (!existing.deviceId && ev.deviceId) {
        existing.deviceId = ev.deviceId;
      }
    }
  }

  return Array.from(groups.values()).sort((a, b) => {
    const lvlDiff = LEVEL_RANK[a.level] - LEVEL_RANK[b.level];
    if (lvlDiff !== 0) return lvlDiff;
    if (b.count !== a.count) return b.count - a.count;
    return Date.parse(b.latestTimestamp) - Date.parse(a.latestTimestamp);
  });
}

function formatTimes(n: number): string {
  return n === 1 ? 'once' : `${n} times`;
}

/**
 * Synthesizes faulting PnP devices, grouped crash events, and BSOD minidumps
 * into a concise, prioritized plain-English action plan telling the user what
 * each problem means and the exact next steps to fix it.
 */
export function buildHealthActionPlan(
  payload: DriverHealthScanPayload | null,
  drivers: DriverItem[] = []
): HealthActionItem[] {
  if (!payload) return [];

  const driverById = new Map<string, DriverItem>();
  for (const d of drivers) {
    driverById.set(d.id, d);
  }

  const actions: HealthActionItem[] = [];

  // 1. Active Plug-and-Play Hardware Errors (currently broken right now)
  for (const dev of payload.faultingDevices) {
    const linked = dev.matchedDriverId ? driverById.get(dev.matchedDriverId) : undefined;
    const hasUpdate = !!linked && linked.severity !== 'up_to_date';
    const priority: ActionPriority = dev.severity === 'critical' ? 'critical' : 'recommended';

    const steps: string[] = [];
    if (dev.errorCode === 28 || dev.errorCode === 39 || dev.errorCode === 52) {
      steps.push(
        linked
          ? `Open ${linked.name} in the Drivers tab and install the verified driver package.`
          : 'Open the Drivers tab and scan for a verified update for this device.'
      );
      steps.push('If the error remains, open Device Manager to reinstall the device.');
    } else if (dev.errorCode === 14 || dev.errorCode === 38) {
      steps.push('Save your work and restart Windows to complete pending driver setup.');
      steps.push('Run Scan Again after rebooting to confirm the error clears.');
    } else if (dev.errorCode === 22) {
      steps.push('If you disabled this device on purpose, no action is needed.');
      steps.push('Otherwise, open Device Manager and re-enable the device.');
    } else {
      steps.push('Click Restart Device below to reset this hardware without rebooting Windows.');
      steps.push(
        hasUpdate && linked
          ? `Install the available update for ${linked.name} in the Drivers tab.`
          : linked
          ? `Open ${linked.name} in the Drivers tab to reinstall or roll back to a previous driver.`
          : 'Check the Drivers tab for a newer driver or inspect the device in Device Manager.'
      );
    }

    actions.push({
      id: `fault:${dev.deviceId}`,
      priority,
      category: 'faulting_device',
      title: `${dev.name} has a hardware error (Code ${dev.errorCode})`,
      occurrences: 1,
      whatItMeans: dev.errorSummary,
      steps,
      matchedDriverId: linked?.id ?? dev.matchedDriverId,
      matchedDriverName: linked?.name,
      hasAvailableUpdate: hasUpdate,
      faultingDeviceId: dev.deviceId,
      showDeviceManager: true,
      ignoreRule: createFaultIgnoreRule(dev),
    });
  }

  // 2. Grouped Windows Event Log Crash Culprits
  const grouped = groupCrashEvents(payload.crashEvents);
  for (const grp of grouped) {
    const linked = grp.matchedDriverId ? driverById.get(grp.matchedDriverId) : undefined;
    const hasUpdate = !!linked && linked.severity !== 'up_to_date';
    const driverLabel = linked?.name || grp.driverHint || grp.culpritLabel;
    const filterQuery = grp.driverHint || grp.deviceId || '';

    if (grp.source === 'bugcheck') {
      actions.push({
        id: `grp:${grp.key}`,
        priority: 'critical',
        category: 'bugcheck',
        title: grp.driverHint
          ? `Blue Screen crash linked to ${grp.driverHint} (${formatTimes(grp.count)})`
          : `Blue Screen crash recorded (${formatTimes(grp.count)})`,
        occurrences: grp.count,
        latestTimestamp: grp.latestTimestamp,
        whatItMeans:
          'Windows had to restart suddenly because a low-level driver or kernel component hit a fatal error.',
        steps: [
          hasUpdate && linked
            ? `Update ${linked.name} in the Drivers tab (leave System Restore enabled before installing).`
            : linked
            ? `Open ${linked.name} in the Drivers tab and roll back if crashes started after a recent update, or reinstall the driver.`
            : 'Check the Drivers tab for pending graphics, chipset, or network updates—these are the most common Blue Screen causes.',
          'Check System Restore so you have a recent recovery point before making driver changes.',
          'Click View Events below to inspect the exact Blue Screen stop code.',
        ],
        matchedDriverId: linked?.id ?? grp.matchedDriverId,
        matchedDriverName: linked?.name,
        hasAvailableUpdate: hasUpdate,
        filterSource: 'bugcheck',
        filterQuery,
        showSystemProtection: true,
        ignoreRule: grp.ignoreRule,
      });
    } else if (grp.source === 'display_tdr') {
      actions.push({
        id: `grp:${grp.key}`,
        priority: grp.count >= 3 ? 'critical' : 'recommended',
        category: 'display_tdr',
        title: `Graphics driver froze ${formatTimes(grp.count)} (${driverLabel})`,
        occurrences: grp.count,
        latestTimestamp: grp.latestTimestamp,
        whatItMeans:
          "Your graphics driver stopped responding briefly and Windows automatically reset it so your PC wouldn't Blue Screen.",
        steps: [
          hasUpdate && linked
            ? `Install the newer driver for ${linked.name} in the Drivers tab.`
            : linked
            ? `Open ${linked.name} in the Drivers tab to reinstall or roll back if freezes started after a recent update.`
            : 'Update or clean-reinstall your graphics driver from the Drivers tab.',
          'If freezes happen during games or heavy GPU loads, check GPU temperatures and disable unstable overclocks.',
        ],
        matchedDriverId: linked?.id ?? grp.matchedDriverId,
        matchedDriverName: linked?.name,
        hasAvailableUpdate: hasUpdate,
        filterSource: 'display_tdr',
        filterQuery,
        ignoreRule: grp.ignoreRule,
      });
    } else if (grp.source === 'umdf_crash') {
      actions.push({
        id: `grp:${grp.key}`,
        priority: grp.count >= 2 ? 'critical' : 'recommended',
        category: 'umdf_crash',
        title: `Device driver crashed ${formatTimes(grp.count)} (${driverLabel})`,
        occurrences: grp.count,
        latestTimestamp: grp.latestTimestamp,
        whatItMeans:
          'A Windows user-mode device driver crashed and temporarily disconnected the hardware it controls.',
        steps: [
          linked
            ? `Open ${linked.name} in the Drivers tab to update or reinstall its driver.`
            : 'Unplug and reconnect the peripheral device, and check the Drivers tab for USB or peripheral driver updates.',
          'Open Device Manager to check if the device shows a warning icon.',
        ],
        matchedDriverId: linked?.id ?? grp.matchedDriverId,
        matchedDriverName: linked?.name,
        hasAvailableUpdate: hasUpdate,
        filterSource: 'umdf_crash',
        filterQuery,
        showDeviceManager: true,
        ignoreRule: grp.ignoreRule,
      });
    } else if (grp.source === 'kernel_power') {
      actions.push({
        id: `grp:${grp.key}`,
        priority: grp.count >= 2 ? 'critical' : 'recommended',
        category: 'kernel_power',
        title: `PC restarted unexpectedly (${formatTimes(grp.count)})`,
        occurrences: grp.count,
        latestTimestamp: grp.latestTimestamp,
        whatItMeans:
          'Windows detected a sudden power cut, forced power-button shutdown, or hard freeze (Event 41).',
        steps: [
          'If you held the power button down or lost wall power, you can safely ignore that event.',
          'If your PC shut off on its own, install any pending chipset, BIOS, or graphics updates in the Drivers tab and check power/cooling.',
        ],
        filterSource: 'kernel_power',
        filterQuery: '',
        showSystemProtection: true,
        ignoreRule: grp.ignoreRule,
      });
    } else if (grp.source === 'whea') {
      const isFatal = grp.level === 'critical';
      actions.push({
        id: `grp:${grp.key}`,
        priority: isFatal ? 'critical' : grp.count >= 5 ? 'recommended' : 'monitor',
        category: 'whea',
        title: isFatal
          ? `Serious hardware error recorded (${formatTimes(grp.count)})`
          : `Corrected hardware/PCIe warnings (${formatTimes(grp.count)})`,
        occurrences: grp.count,
        latestTimestamp: grp.latestTimestamp,
        whatItMeans: isFatal
          ? 'Windows recorded an uncorrectable CPU, memory, or PCIe bus hardware fault.'
          : 'Windows detected and automatically fixed minor PCIe/hardware bus errors. A few are often harmless, while frequent repeats point to BIOS, chipset, or power-saving settings.',
        steps: isFatal
          ? [
              'Update your motherboard chipset drivers in the Drivers tab and check for a UEFI/BIOS firmware update.',
              'Reset any aggressive CPU/memory overclocks (XMP/EXPO) and verify system cooling.',
            ]
          : [
              'Install any pending chipset or GPU updates in the Drivers tab.',
              'If warnings keep repeating frequently, check PCIe Link State Power Management or reseat your PCIe card.',
            ],
        matchedDriverId: linked?.id ?? grp.matchedDriverId,
        matchedDriverName: linked?.name,
        hasAvailableUpdate: hasUpdate,
        filterSource: 'whea',
        filterQuery,
        ignoreRule: grp.ignoreRule,
      });
    } else if (grp.source === 'kernel_pnp') {
      const hasStartFailure = grp.events.some((e) => e.eventId === 411);
      const isWudfRd = /^wudfrd(\.sys)?$/i.test(grp.driverHint || '');
      actions.push({
        id: `grp:${grp.key}`,
        priority: isWudfRd && !hasStartFailure ? 'monitor' : hasStartFailure || grp.count >= 5 ? 'recommended' : 'monitor',
        category: 'kernel_pnp',
        isKnownBenign: isWudfRd && !hasStartFailure,
        title: isWudfRd && !hasStartFailure
          ? `Built-in Windows driver WudfRd startup warning (${formatTimes(grp.count)})`
          : `Driver had trouble starting: ${driverLabel} (${formatTimes(grp.count)})`,
        occurrences: grp.count,
        latestTimestamp: grp.latestTimestamp,
        whatItMeans: isWudfRd
          ? 'WudfRd is Windows’ built-in User-Mode Driver Reflector. It commonly logs a harmless timing warning during boot before finishing initialization—there is no separate update for it, and if your devices work normally you can safely accept and ignore it.'
          : 'Windows had trouble initializing this device driver when starting up or connecting the hardware.',
        steps: isWudfRd
          ? [
              'Check Hardware Errors—if it shows 0 active errors and your USB/Bluetooth/sensor devices work normally, no repair is needed.',
              'Click Ignore & Accept below to mute WudfRd and remove it from your Health Score (you can restore it anytime).',
            ]
          : [
              hasUpdate && linked
                ? `Install the pending update for ${linked.name} in the Drivers tab.`
                : linked
                ? `Open ${linked.name} in the Drivers tab to check its status or reinstall the driver.`
                : 'Check the Hardware Errors tab—if nothing shows an active error and your devices work normally, you can click Ignore & Accept.',
              'If a specific USB, dock, or sensor device is misbehaving, update its driver or open Device Manager.',
            ],
        matchedDriverId: linked?.id ?? grp.matchedDriverId,
        matchedDriverName: linked?.name,
        hasAvailableUpdate: hasUpdate,
        filterSource: 'kernel_pnp',
        filterQuery,
        showDeviceManager: true,
        ignoreRule: grp.ignoreRule,
      });
    } else if (grp.source === 'service_control_manager') {
      const isDamDriver = /^dam(\.sys)?$/i.test(grp.driverHint || '');
      const hasBootFail = grp.events.some((e) => e.eventId === 7026);
      actions.push({
        id: `grp:${grp.key}`,
        priority: isDamDriver ? 'monitor' : hasBootFail || grp.count >= 3 ? 'recommended' : 'monitor',
        category: 'service_control_manager',
        isKnownBenign: isDamDriver,
        title: isDamDriver
          ? `Built-in Windows driver "dam" skipped at boot (${formatTimes(grp.count)})`
          : `Driver service failed to start: ${driverLabel} (${formatTimes(grp.count)})`,
        occurrences: grp.count,
        latestTimestamp: grp.latestTimestamp,
        whatItMeans: isDamDriver
          ? 'Desktop Activity Moderator (dam) is a built-in Windows driver only used on laptops with Modern Standby. Desktop PCs intentionally skip loading it on every boot—this is normal Windows behavior and completely harmless.'
          : 'A background driver service failed to start with Windows—often from a broken driver install or leftover software from hardware you no longer use.',
        steps: isDamDriver
          ? [
              'No fix is needed—Windows skips "dam" by design on standard desktop motherboards.',
              'Click Ignore & Accept below to mute this warning and restore your Health Score.',
            ]
          : [
              linked
                ? `Open ${linked.name} in the Drivers tab to update or reinstall its driver.`
                : 'If you recognize this driver and still use the hardware, reinstall its driver from the Drivers tab or manufacturer.',
              'If it belongs to old hardware or software you already uninstalled, click Ignore & Accept below.',
            ],
        matchedDriverId: linked?.id ?? grp.matchedDriverId,
        matchedDriverName: linked?.name,
        hasAvailableUpdate: hasUpdate,
        filterSource: 'service_control_manager',
        filterQuery,
        showDeviceManager: !isDamDriver,
        ignoreRule: grp.ignoreRule,
      });
    } else {
      actions.push({
        id: `grp:${grp.key}`,
        priority: 'monitor',
        category: 'reliability',
        title: `Stability warning recorded (${formatTimes(grp.count)})`,
        occurrences: grp.count,
        latestTimestamp: grp.latestTimestamp,
        whatItMeans: 'Windows recorded a driver stability warning in its reliability log.',
        steps: [
          'Check the Drivers tab for any pending updates.',
          'Click See Events below to review the full Windows message, or Ignore & Accept if benign.',
        ],
        matchedDriverId: linked?.id ?? grp.matchedDriverId,
        matchedDriverName: linked?.name,
        hasAvailableUpdate: hasUpdate,
        filterSource: 'reliability',
        filterQuery,
        ignoreRule: grp.ignoreRule,
      });
    }
  }

  // 3. Orphaned Minidumps (if .dmp files exist without a corresponding BugCheck Event 1001)
  const hasBugcheckAction = actions.some((a) => a.category === 'bugcheck');
  if (payload.minidumps.length > 0 && !hasBugcheckAction) {
    actions.push({
      id: 'dumps:unlinked',
      priority: 'critical',
      category: 'bugcheck',
      title: `${payload.minidumps.length} Blue Screen crash ${
        payload.minidumps.length === 1 ? 'report' : 'reports'
      } saved on disk`,
      occurrences: payload.minidumps.length,
      latestTimestamp: payload.minidumps[0]?.timestamp,
      whatItMeans:
        'Windows saved Blue Screen crash dump files (.dmp) in C:\\Windows\\Minidump during this period.',
      steps: [
        'Check the Drivers tab for any pending graphics, chipset, or network driver updates.',
        'Open the Blue Screen Reports tab below to see the exact dates these crashes occurred.',
      ],
      showSystemProtection: true,
    });
  }

  actions.sort((a, b) => {
    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (pDiff !== 0) return pDiff;
    return b.occurrences - a.occurrences;
  });

  return actions;
}
