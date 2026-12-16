/**
 * @fileoverview Shared Windows Hardware ID (HWID) normalization helpers for the
 * PatchBay renderer. Keeps Section 01 (Driver Updates) and Section 02 (PC Health)
 * strictly aligned with `electron/utils.cjs` without duplicating regexes.
 */

const RE_PCI_BASE = /^(PCI\\VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4})/i;
const RE_HDA_BASE = /^(HDAUDIO\\FUNC_01&VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4})/i;
const RE_USB_BASE = /^(USB\\VID_[0-9A-F]{4}&PID_[0-9A-F]{4})/i;
const RE_BTH_BASE = /^(BTH(?:HF|LE|MODEM|MS)?\\[A-Z0-9_&-]+)/i;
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

/** Extracts `VEN_XXXX&DEV_YYYY` / `VID_XXXX&PID_YYYY` (or base PnP prefix) for fuzzy WUA matching. */
export function normalizeHwPrefix(hwId: string): string {
  const upper = hwId.toUpperCase().trim();
  const venDev = RE_VEN_DEV.exec(upper);
  if (venDev) return venDev[1];
  return upper.split('&SUBSYS')[0].split('&REV_')[0];
}

/** Extracts the Microsoft Update Catalog query prefix from a raw Hardware ID. */
export function extractCatalogQueryPrefix(hwId: string): string | null {
  if (!hwId) return null;
  const upper = hwId.toUpperCase().trim();
  const pci = RE_PCI_BASE.exec(upper);
  if (pci) return pci[1];
  const hda = RE_HDA_BASE.exec(upper);
  if (hda) return hda[1];
  const usb = RE_USB_BASE.exec(upper);
  if (usb) return usb[1];
  const bth = RE_BTH_BASE.exec(upper);
  if (bth) return bth[1].split('&REV_')[0];
  return null;
}
