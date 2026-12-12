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
  DriverHealthScanPayload,
  FaultingDevice,
} from '../types/health';

export const HEALTH_LOOKBACK_OPTIONS = [7, 30, 90] as const;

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
      'Browser preview mode: showing simulated crash telemetry. Launch the PatchBay Windows desktop app for live WMI & Event Log diagnostics.',
    ],
    summary: {
      stabilityScore: 75,
      status: 'degraded',
      faultingDeviceCount: 1,
      crashEventCount: 2,
      tdrResetCount: 1,
      minidumpCount: 0,
      scoreDeductions: [
        { reason: '1 critical Plug-and-Play device fault', points: 15 },
        { reason: '1 Display TDR driver reset', points: 6 },
        { reason: '1 Kernel-PnP / driver service load failure', points: 4 },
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
        errorSummary: 'This device cannot start (Code 10).',
        remediationHint:
          'Try restarting the device, updating to a newer WHQL driver, or rolling back a recent change.',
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
        summary: 'Display driver nvlddmkm.sys stopped responding and recovered (TDR reset).',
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
        summary: 'Kernel-PnP event 219 reported a driver load/start issue for WudfRd.',
        rawMessage:
          'The driver \\Driver\\WudfRd failed to load for the device PCI\\VEN_8086&DEV_15F3&SUBSYS_00008086&REV_03.',
      },
    ],
    minidumps: [],
  };

  return correlateHealthWithDrivers(rawPayload, drivers);
}
