/**
 * @fileoverview Hardware discovery, WMI/WUA/Catalog/SDIO driver reconciliation,
 * and install-target resolution for the PatchBay renderer.
 *
 * This module has two operating modes:
 *   1. **Native Windows / Imported WMI mode** (`parsePowerShellDriverExport`):
 *      Reconciles real `Win32_PnPSignedDriver` records with pending Windows
 *      Update Agent (WUA) packages, Microsoft Update Catalog hits, and SDIO
 *      DriverPack index matches, selecting the strictly newest revision per
 *      device and inferring motherboard bus topology links.
 *   2. **Browser preview mode** (`detectBrowserHardware`, `getInitialDrivers`):
 *      Probes WebGL/Navigator telemetry so UI contributors can preview the CAD
 *      schematic in any browser via `npm run dev` without Electron.
 */

import { DriverItem, SystemSpecs, DriverCategory, UpdateSeverity } from '../types/driver';
import {
  WuaPendingDriverUpdate,
  CatalogDriverMatch,
  SdioDriverCandidate,
  SdioExpertDeviceInfo,
  InstallTargetSpec,
} from '../types/electron';

// Shared Hardware ID prefix regexes aligned with `electron/utils.cjs`.
const RE_PCI_PREFIX = /^(PCI\\VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4})/;
const RE_HDA_PREFIX = /^(HDAUDIO\\FUNC_01&VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4})/;
const RE_USB_PREFIX = /^(USB\\VID_[0-9A-F]{4}&PID_[0-9A-F]{4})/;
const RE_BTH_PREFIX = /^(BTH(?:HF|LE|MODEM|MS)?\\[A-Z0-9_&-]+)/;
const RE_VEN_DEV = /(VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4}|VID_[0-9A-F]{4}&PID_[0-9A-F]{4})/;

/**
 * Resolves the authoritative installation target (source engine + `updateId`)
 * for a {@link DriverItem}, honoring `node.installSource` first so the exact
 * revision advertised in the UI is the one installed, tracked during live
 * progress events, and updated with SHA-256 verification status.
 *
 * Returns `null` for up-to-date or OEM-manual-only drivers.
 */
export function resolveDriverInstallTarget(node: DriverItem): InstallTargetSpec | null {
  if (node.installSource === 'sdio_pack' && node.sdioBestMatch) {
    return {
      id: node.id,
      name: node.name,
      source: 'sdio_pack',
      updateId: node.id,
      packName: node.sdioBestMatch.packName,
      infPath: node.sdioBestMatch.infPath,
    };
  }
  if (node.installSource === 'ms_catalog' && node.catalogUpdateId) {
    return {
      id: node.id,
      name: node.name,
      source: 'ms_catalog',
      updateId: node.catalogUpdateId,
    };
  }
  if (node.installSource === 'windows_update' && node.wuaUpdateId) {
    return {
      id: node.id,
      name: node.name,
      source: 'windows_update',
      updateId: node.wuaUpdateId,
    };
  }

  // Fallback for older persisted/imported records that lack an explicit `installSource`.
  if (node.sdioBestMatch && node.sdioBestMatch.verCmp > 0) {
    return {
      id: node.id,
      name: node.name,
      source: 'sdio_pack',
      updateId: node.id,
      packName: node.sdioBestMatch.packName,
      infPath: node.sdioBestMatch.infPath,
    };
  }
  if (node.wuaUpdateId) {
    return {
      id: node.id,
      name: node.name,
      source: 'windows_update',
      updateId: node.wuaUpdateId,
    };
  }
  if (node.catalogUpdateId) {
    return {
      id: node.id,
      name: node.name,
      source: 'ms_catalog',
      updateId: node.catalogUpdateId,
    };
  }
  return null;
}

/**
 * Probes host runtime hardware capabilities via WebGL & Navigator APIs.
 * Used as fallback telemetry when running the web preview outside Electron.
 */
export function detectBrowserHardware(): Partial<SystemSpecs> {
  let detectedGpu = 'NVIDIA GeForce RTX 3060';

  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (gl) {
      const debugInfo = (gl as WebGLRenderingContext).getExtension('WEBGL_debug_renderer_info');
      if (debugInfo) {
        const rawGpu = (gl as WebGLRenderingContext).getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
        if (rawGpu && typeof rawGpu === 'string' && !/swiftshader|llvmpipe|mesa/i.test(rawGpu)) {
          detectedGpu = rawGpu;
        }
      }
    }
  } catch {
    // WebGL unavailable in headless or restricted browsers.
  }

  const cleanGpu = detectedGpu
    .replace(/^ANGLE\s*\([^,]+,\s*/i, '')
    .replace(/\s*(Direct3D|vs_\d|ps_\d|D3D\d+|OpenGL).*$/i, '')
    .trim();

  let osName = 'Windows 11 Pro 64-bit';
  let osBuild = 'Windows 11 Build 22631';
  const ua = navigator.userAgent;
  if (ua.includes('Windows NT 10.0')) {
    osName = 'Windows 11 / 10 x64';
    osBuild = 'Windows 11 Build 22631';
  } else if (ua.includes('Mac OS X')) {
    osName = 'macOS Host';
    osBuild = 'macOS Darwin x64';
  } else if (ua.includes('Linux')) {
    osName = 'Linux x86_64';
    osBuild = 'Windows 11 Build 22631';
  }

  const cores = navigator.hardwareConcurrency || 16;
  const memoryGb = (navigator as unknown as { deviceMemory?: number }).deviceMemory || 32;

  let cpuModel = `AMD Ryzen 7 7800X3D • ${cores}-Thread Host`;
  if (cores >= 24) {
    cpuModel = `Intel Core i9-14900K • ${cores}-Thread Host`;
  } else if (cores === 16) {
    cpuModel = `AMD Ryzen 7 7800X3D • 16-Thread Host`;
  } else if (cores === 12) {
    cpuModel = `AMD Ryzen 5 7600X • 12-Thread Host`;
  } else if (cores === 8) {
    cpuModel = `Intel Core i7-13700 • 8-Thread Host`;
  }

  return {
    osName,
    osBuild,
    cpuName: cpuModel,
    cpuCores: cores,
    busClockMhz: '100.0 MHz',
    systemMemory: `${memoryGb} GB DDR5-6000`,
    gpuName: cleanGpu || 'NVIDIA GeForce RTX 3060',
    motherboard: 'AM5 X670E PCIe 5.0 Root Complex',
    biosVersion: 'UEFI AGESA 1.2.0.2',
    lastScanDate: new Date().toLocaleTimeString('en-US', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
    hardwareProbedViaBrowser: true,
  };
}

/**
 * Generates reference motherboard bus topology nodes for non-Electron browser
 * preview mode (`npm run dev`). Never used when running inside Electron on Windows.
 */
export function getInitialDrivers(detectedGpuName?: string): DriverItem[] {
  const isAmd = detectedGpuName ? /radeon|amd/i.test(detectedGpuName) : false;
  const isIntelGpu = detectedGpuName ? /intel|arc|iris/i.test(detectedGpuName) : false;

  let displayDriver: DriverItem;

  if (isAmd) {
    displayDriver = {
      id: 'node-gpu-pcie16',
      name: detectedGpuName || 'AMD Radeon RX 7800 XT',
      busLane: 'PCIe x16 · GPU',
      category: 'display',
      manufacturer: 'Advanced Micro Devices, Inc.',
      hardwareId: 'PCI\\VEN_1002&DEV_747E&SUBSYS_05911002&REV_C8',
      infFile: 'u0408124.inf',
      sha256: '8f3a91c4e02b...77d2',
      installedVersion: '31.0.23013.1023',
      shortInstalledVersion: '23.12.1',
      installedDate: '2023-12-05',
      latestVersion: '32.0.12019.1028',
      shortLatestVersion: '24.10.1',
      latestDate: '2024-10-18',
      severity: 'critical',
      staged: true,
      whqlCertified: true,
      fileSize: '742.6 MB',
      releaseType: 'WHQL Certified',
      cveSecurityFixes: ['CVE-2024-21970'],
      releaseNotes: [
        'Mitigates local privilege escalation in AMD Display Kernel Mode Driver (atikmdag.sys).',
        'Stabilizes PCIe 4.0 x16 power-state transitions under DirectX 12 compute queues.',
        'Resolves Vulkan ray-tracing shader compilation stalls.',
      ],
      downloadUrl: 'https://www.amd.com/en/support/download/drivers.html',
      microsoftCatalogUrl: 'https://www.catalog.update.microsoft.com/Search.aspx?q=PCI%5CVEN_1002',
      wingetCommand: 'winget upgrade --id AdvancedMicroDevices.RadeonSoftware',
      location: 'PCI bus 3, device 0, function 0',
    };
  } else if (isIntelGpu) {
    displayDriver = {
      id: 'node-gpu-pcie16',
      name: detectedGpuName || 'Intel Arc A770 Graphics',
      busLane: 'PCIe x16 · GPU',
      category: 'display',
      manufacturer: 'Intel Corporation',
      hardwareId: 'PCI\\VEN_8086&DEV_56A0&SUBSYS_00008086&REV_08',
      infFile: 'iigd_dch.inf',
      sha256: '4b9c12e7a18f...09e1',
      installedVersion: '31.0.101.5333',
      shortInstalledVersion: '101.5333',
      installedDate: '2024-03-12',
      latestVersion: '32.0.101.6127',
      shortLatestVersion: '101.6127',
      latestDate: '2024-10-25',
      severity: 'critical',
      staged: true,
      whqlCertified: true,
      fileSize: '780.2 MB',
      releaseType: 'WHQL Certified',
      cveSecurityFixes: ['CVE-2024-21844', 'CVE-2024-23984'],
      releaseNotes: [
        'Patches improper boundary validation in Intel Graphics kernel memory allocator.',
        'Improves DirectX 12 frame pacing across 1440p and 4K display outputs.',
        'Fixes HDMI 2.1 link training retry on wake from Modern Standby.',
      ],
      downloadUrl: 'https://www.intel.com/content/www/us/en/download/785597/intel-arc-iris-xe-graphics-windows.html',
      microsoftCatalogUrl: 'https://www.catalog.update.microsoft.com/Search.aspx?q=PCI%5CVEN_8086%20Display',
      wingetCommand: 'winget install Intel.DriverAndSupportAssistant',
      location: 'PCI bus 0, device 2, function 0',
    };
  } else {
    displayDriver = {
      id: 'node-gpu-pcie16',
      name: detectedGpuName || 'NVIDIA GeForce RTX 3060',
      busLane: 'PCIe x16 · GPU',
      category: 'display',
      manufacturer: 'NVIDIA Corporation',
      hardwareId: 'PCI\\VEN_10DE&DEV_2504&SUBSYS_40701458&REV_A1',
      infFile: 'nv_dispi.inf',
      sha256: 'c71e8a02d45f...91b4',
      installedVersion: '31.0.15.5123',
      shortInstalledVersion: '551.23',
      installedDate: '2024-01-24',
      latestVersion: '32.0.15.6614',
      shortLatestVersion: '566.14',
      latestDate: '2024-11-12',
      severity: 'critical',
      staged: true,
      whqlCertified: true,
      fileSize: '688.4 MB',
      releaseType: 'Security Hotfix',
      cveSecurityFixes: ['CVE-2024-0090', 'CVE-2024-0126'],
      releaseNotes: [
        'Resolves out-of-bounds write vulnerability in NVIDIA Windows Kernel Mode Driver (nvlddmkm.sys).',
        'Fixes G-SYNC frame timing jitter on multi-display DisplayPort 1.4 topologies.',
        'Updates CUDA 12.7 runtime compatibility and WDDM 3.2 scheduler stability.',
      ],
      downloadUrl: 'https://www.nvidia.com/Download/index.aspx',
      microsoftCatalogUrl: 'https://www.catalog.update.microsoft.com/Search.aspx?q=PCI%5CVEN_10DE%26DEV_2504',
      wingetCommand: 'winget upgrade --id Nvidia.GeForceExperience',
      location: 'PCI Slot 1 (Bus 1, Dev 0, Func 0)',
      peerLinks: [{ targetId: 'node-audio-hda', label: 'HDMI/DP Audio Sync' }],
    };
  }

  return [
    {
      ...displayDriver,
      peerLinks: displayDriver.peerLinks || [{ targetId: 'node-audio-hda', label: 'HDMI/DP Audio Sync' }],
    },
    {
      id: 'node-smu-am5',
      name: 'AMD AM5 PSP & SMU Chipset',
      busLane: 'AM5 · SMU BUS',
      category: 'chipset',
      manufacturer: 'Advanced Micro Devices, Inc.',
      hardwareId: 'PCI\\VEN_1022&DEV_14D8&SUBSYS_14D81022&REV_00',
      infFile: 'amdpsp.inf',
      sha256: '3f19b67e881a...c502',
      installedVersion: '5.11.02.217',
      shortInstalledVersion: '5.11.02',
      installedDate: '2023-11-02',
      latestVersion: '6.10.17.152',
      shortLatestVersion: '6.10.17',
      latestDate: '2024-10-21',
      severity: 'critical',
      staged: true,
      whqlCertified: true,
      fileSize: '62.4 MB',
      releaseType: 'Security Hotfix',
      cveSecurityFixes: ['CVE-2024-21925'],
      releaseNotes: [
        'Updates Platform Security Processor (PSP) mailbox validation against untrusted SMM calls.',
        'Optimizes 3D V-Cache core-parking scheduler provisioning on Windows 11 24H2.',
        'Stabilizes SMBus / I2C sensor telemetry polling under heavy PCIe lane traffic.',
      ],
      downloadUrl: 'https://www.amd.com/en/support/download/drivers.html',
      microsoftCatalogUrl: 'https://www.catalog.update.microsoft.com/Search.aspx?q=PCI%5CVEN_1022%26DEV_14D8',
      wingetCommand: 'winget install AMD.RyzenChipsetDrivers',
      location: 'Root Complex · Bus 0, Dev 8',
    },
    {
      id: 'node-nvme-pcie4',
      name: 'Samsung 990 PRO NVMe Controller',
      busLane: 'PCIe 4.0 x4 · NVMe',
      category: 'storage',
      manufacturer: 'Samsung Electronics Co., Ltd.',
      hardwareId: 'PCI\\VEN_144D&DEV_A80A&SUBSYS_A801144D&REV_00',
      infFile: 'secnvme.inf',
      sha256: '92d34c18fe04...63e9',
      installedVersion: '3.3.0.2003',
      shortInstalledVersion: '3.3.0',
      installedDate: '2023-01-10',
      latestVersion: '3.5.0.2401',
      shortLatestVersion: '3.5.0',
      latestDate: '2024-08-19',
      severity: 'recommended',
      staged: true,
      whqlCertified: true,
      fileSize: '24.1 MB',
      releaseType: 'WHQL Certified',
      releaseNotes: [
        'Improves DirectStorage 1.2 bypass I/O queue depth throughput on M.2_1 CPU lanes.',
        'Fixes controller timeout when waking NVMe namespace from APST D3cold power state.',
        'Reduces Trim/Deallocate command latency.',
      ],
      downloadUrl: 'https://semiconductor.samsung.com/consumer-storage/support/tools/',
      microsoftCatalogUrl: 'https://www.catalog.update.microsoft.com/Search.aspx?q=PCI%5CVEN_144D%26DEV_A80A',
      location: 'M.2_1 CPU Direct (Bus 2, Dev 0)',
      peerLinks: [{ targetId: 'node-tpm-lpc', label: 'BitLocker Key Attest' }],
    },
    {
      id: 'node-wlan-m2',
      name: 'Intel Wi-Fi 6E AX210 160MHz',
      busLane: 'M.2 KEY-E · WLAN',
      category: 'network',
      manufacturer: 'Intel Corporation',
      hardwareId: 'PCI\\VEN_8086&DEV_2725&SUBSYS_00248086&REV_1A',
      infFile: 'netwtw10.inf',
      sha256: 'e92d41a0bc31...42a8',
      installedVersion: '22.250.0.4',
      shortInstalledVersion: '22.250.0',
      installedDate: '2023-08-14',
      latestVersion: '23.80.1.3',
      shortLatestVersion: '23.80.1',
      latestDate: '2024-10-09',
      severity: 'recommended',
      staged: true,
      whqlCertified: true,
      fileSize: '48.2 MB',
      releaseType: 'WHQL Certified',
      releaseNotes: [
        'Eliminates 6 GHz association drop after resuming from Windows S0ix Modern Standby.',
        'Fixes WPA3-SAE four-way handshake timeout on Wi-Fi 6E / 7 access points.',
        'Reduces DPC latency spikes during sustained 160 MHz channel transfers.',
      ],
      downloadUrl: 'https://www.intel.com/content/www/us/en/download/19351/windows-10-and-windows-11-wi-fi-drivers-for-intel-wireless-adapters.html',
      microsoftCatalogUrl: 'https://www.catalog.update.microsoft.com/Search.aspx?q=PCI%5CVEN_8086%26DEV_2725',
      wingetCommand: 'winget install Intel.DriverAndSupportAssistant',
      location: 'M.2 Key-E Slot (Bus 4, Dev 0)',
      parentId: 'node-smu-am5',
      peerLinks: [{ targetId: 'node-bt-usb', label: 'M.2 Combo Radio' }],
    },
    {
      id: 'node-lan-pcie',
      name: 'Realtek Gaming 2.5GbE Controller',
      busLane: 'PCIe x1 · 2.5GbE',
      category: 'network',
      manufacturer: 'Realtek Semiconductor Corp.',
      hardwareId: 'PCI\\VEN_10EC&DEV_8125&SUBSYS_87D71043&REV_05',
      infFile: 'rt25cx21x64.inf',
      sha256: '54c8a29f113e...84c0',
      installedVersion: '1125.13.809.2023',
      shortInstalledVersion: '1125.13',
      installedDate: '2023-08-09',
      latestVersion: '1125.21.903.2024',
      shortLatestVersion: '1125.21',
      latestDate: '2024-09-22',
      severity: 'recommended',
      staged: true,
      whqlCertified: true,
      fileSize: '14.6 MB',
      releaseType: 'WHQL Certified',
      releaseNotes: [
        'Fixes EEE (Energy-Efficient Ethernet) link-flap drops on 2.5GBASE-T switches.',
        'Optimizes Receive Side Scaling (RSS) multi-queue CPU core affinity.',
        'Resolves Wake-on-LAN magic packet failure after Windows Fast Startup.',
      ],
      downloadUrl: 'https://www.realtek.com/en/component/zoo/category/network-interface-controllers-10-100-1000m-gigabit-ethernet-pci-express-software',
      microsoftCatalogUrl: 'https://www.catalog.update.microsoft.com/Search.aspx?q=PCI%5CVEN_10EC%26DEV_8125',
      location: 'Chipset PCIe Lane 3 (Bus 5, Dev 0)',
      parentId: 'node-smu-am5',
    },
    {
      id: 'node-audio-hda',
      name: 'Realtek ALC4080 HD Audio',
      busLane: 'HDAUDIO · CODEC',
      category: 'audio',
      manufacturer: 'Realtek Semiconductor Corp.',
      hardwareId: 'HDAUDIO\\FUNC_01&VEN_10EC&DEV_1220&SUBSYS_10438735',
      infFile: 'hdxrt.inf',
      sha256: '71a0e54d39c1...18f7',
      installedVersion: '6.0.9239.1',
      shortInstalledVersion: '6.0.9239',
      installedDate: '2022-09-20',
      latestVersion: '6.0.9718.1',
      shortLatestVersion: '6.0.9718',
      latestDate: '2024-09-03',
      severity: 'recommended',
      staged: true,
      whqlCertified: true,
      fileSize: '68.9 MB',
      releaseType: 'WHQL Certified',
      releaseNotes: [
        'Fixes buffer underrun pops when switching ASIO/WASAPI streams between 48 kHz and 192 kHz.',
        'Reduces Windows Audio Engine DPC interrupt overhead.',
        'Updates Universal Audio Architecture (UAA) jack impedance detection.',
      ],
      downloadUrl: 'https://www.realtek.com/en/component/zoo/category/pc-audio-codecs-high-definition-audio-codecs-software',
      microsoftCatalogUrl: 'https://www.catalog.update.microsoft.com/Search.aspx?q=HDAUDIO%5CFUNC_01%26VEN_10EC',
      location: 'Azalia HD Audio Bus',
      parentId: 'node-smu-am5',
      peerLinks: [{ targetId: 'node-gpu-pcie16', label: 'HDMI/DP Audio Sync' }],
    },
    {
      id: 'node-xhci-usb3',
      name: 'ASMedia USB 3.2 Gen 2x2 xHCI',
      busLane: 'xHCI · USB 3.2',
      category: 'system',
      manufacturer: 'ASMedia Technology Inc.',
      hardwareId: 'PCI\\VEN_1B21&DEV_3242&SUBSYS_104387C3&REV_00',
      infFile: 'asmtxhci.inf',
      sha256: '1a88c27d55e0...b319',
      installedVersion: '1.16.61.1',
      shortInstalledVersion: '1.16.61',
      installedDate: '2024-05-18',
      latestVersion: '1.16.61.1',
      shortLatestVersion: '1.16.61',
      latestDate: '2024-05-18',
      severity: 'up_to_date',
      staged: false,
      whqlCertified: true,
      fileSize: '8.4 MB',
      releaseType: 'WHQL Certified',
      releaseNotes: [
        'Signed WHQL package matches current catalog revision.',
        '20 Gbps SuperSpeed+ link training and USB-PD negotiation verified nominal.',
      ],
      downloadUrl: 'https://www.asmedia.com.tw/product',
      microsoftCatalogUrl: 'https://www.catalog.update.microsoft.com/Search.aspx?q=PCI%5CVEN_1B21%26DEV_3242',
      location: 'PCIe Root Port 4 (Bus 6, Dev 0)',
      parentId: 'node-smu-am5',
    },
    {
      id: 'node-sata-ahci',
      name: 'AMD X670E SATA 6Gbps AHCI',
      busLane: 'SATA 6G · AHCI',
      category: 'storage',
      manufacturer: 'Advanced Micro Devices, Inc.',
      hardwareId: 'PCI\\VEN_1022&DEV_7901&SUBSYS_79011022&REV_51',
      infFile: 'amd_sata.inf',
      sha256: '6c4f19a80e2b...d914',
      installedVersion: '1.3.1.277',
      shortInstalledVersion: '1.3.1',
      installedDate: '2024-06-12',
      latestVersion: '1.3.1.277',
      shortLatestVersion: '1.3.1',
      latestDate: '2024-06-12',
      severity: 'up_to_date',
      staged: false,
      whqlCertified: true,
      fileSize: '4.8 MB',
      releaseType: 'WHQL Certified',
      releaseNotes: [
        'Native Command Queuing (NCQ) and hot-plug port state verified current.',
        'Zero AHCI link reset events recorded across connected SATA ports.',
      ],
      downloadUrl: 'https://www.amd.com/en/support/download/drivers.html',
      microsoftCatalogUrl: 'https://www.catalog.update.microsoft.com/Search.aspx?q=PCI%5CVEN_1022%26DEV_7901',
      location: 'Chipset SATA Controller (Bus 7, Dev 0)',
      parentId: 'node-smu-am5',
    },
    {
      id: 'node-tpm-lpc',
      name: 'AMD PSP fTPM 2.0 Security',
      busLane: 'LPC / SPI · TPM 2.0',
      category: 'system',
      manufacturer: 'Microsoft / AMD Platform',
      hardwareId: 'ACPI\\MSFT0101',
      infFile: 'tpm.inf',
      sha256: 'b29034e7c61f...40e2',
      installedVersion: '10.0.22631.4317',
      shortInstalledVersion: '22631.4317',
      installedDate: '2024-10-08',
      latestVersion: '10.0.22631.4317',
      shortLatestVersion: '22631.4317',
      latestDate: '2024-10-08',
      severity: 'up_to_date',
      staged: false,
      whqlCertified: true,
      fileSize: '2.1 MB',
      releaseType: 'OEM Verified',
      releaseNotes: [
        'TPM 2.0 PCR banks and Windows Measured Boot attestation verified current.',
        'Linked to NVMe storage controller for hardware-backed BitLocker key sealing.',
      ],
      downloadUrl: 'https://www.catalog.update.microsoft.com/Search.aspx?q=ACPI%5CMSFT0101',
      microsoftCatalogUrl: 'https://www.catalog.update.microsoft.com/Search.aspx?q=ACPI%5CMSFT0101',
      location: 'LPC / SPI Security Bus',
      parentId: 'node-smu-am5',
      peerLinks: [{ targetId: 'node-nvme-pcie4', label: 'BitLocker Key Attest' }],
    },
    {
      id: 'node-bt-usb',
      name: 'Intel Wireless Bluetooth 5.3',
      busLane: 'USB · BT 5.3',
      category: 'bluetooth',
      manufacturer: 'Intel Corporation',
      hardwareId: 'USB\\VID_8087&PID_0032&REV_0000',
      infFile: 'ibtusb.inf',
      sha256: '09e41d22f7ab...52b6',
      installedVersion: '23.80.0.3',
      shortInstalledVersion: '23.80.0',
      installedDate: '2024-09-29',
      latestVersion: '23.80.0.3',
      shortLatestVersion: '23.80.0',
      latestDate: '2024-09-29',
      severity: 'up_to_date',
      staged: false,
      whqlCertified: true,
      fileSize: '18.7 MB',
      releaseType: 'WHQL Certified',
      releaseNotes: [
        'LE Audio & A2DP codec link transport matches latest Intel WHQL catalog.',
        'Enumerated downstream of xHCI USB 3.2 host controller and paired with M.2 Wi-Fi 6E radio.',
      ],
      downloadUrl: 'https://www.intel.com/content/www/us/en/download/18649/intel-wireless-bluetooth-drivers-for-windows-10-and-windows-11.html',
      microsoftCatalogUrl: 'https://www.catalog.update.microsoft.com/Search.aspx?q=USB%5CVID_8087%26PID_0032',
      location: 'Internal USB Header (Port 6)',
      parentId: 'node-xhci-usb3',
      peerLinks: [{ targetId: 'node-wlan-m2', label: 'M.2 Combo Radio' }],
    },
  ];
}

// ---------------------------------------------------------------------------
// Internal Parsing, Classification & Matching Helpers
// ---------------------------------------------------------------------------

/** Maps common hardware manufacturers to official OEM support portals and winget IDs. */
function resolveOemPortal(
  manufacturer: string,
  deviceName: string,
  hardwareId: string
): { downloadUrl: string; wingetCommand?: string } {
  const m = manufacturer.toLowerCase();
  const n = deviceName.toLowerCase();

  if (m.includes('nvidia') || n.includes('nvidia') || n.includes('geforce')) {
    return {
      downloadUrl: 'https://www.nvidia.com/Download/index.aspx',
      wingetCommand: 'winget upgrade --id Nvidia.GeForceExperience',
    };
  }
  if (m.includes('amd') || m.includes('advanced micro devices') || n.includes('radeon') || n.includes('ryzen')) {
    return {
      downloadUrl: 'https://www.amd.com/en/support/download/drivers.html',
      wingetCommand: n.includes('radeon') ? 'winget upgrade --id AdvancedMicroDevices.RadeonSoftware' : undefined,
    };
  }
  if (m.includes('intel') || n.includes('intel')) {
    return {
      downloadUrl: 'https://www.intel.com/content/www/us/en/support/detect.html',
      wingetCommand: 'winget install Intel.DriverAndSupportAssistant',
    };
  }
  if (m.includes('realtek') || n.includes('realtek')) {
    return {
      downloadUrl: n.includes('audio')
        ? 'https://www.realtek.com/en/component/zoo/category/pc-audio-codecs-high-definition-audio-codecs-software'
        : 'https://www.realtek.com/en/component/zoo/category/network-interface-controllers-10-100-1000m-gigabit-ethernet-pci-express-software',
    };
  }
  if (m.includes('samsung') || n.includes('samsung')) {
    return {
      downloadUrl: 'https://semiconductor.samsung.com/consumer-storage/support/tools/',
    };
  }

  return {
    downloadUrl: `https://www.catalog.update.microsoft.com/Search.aspx?q=${encodeURIComponent(
      hardwareId.split('\\')[0] || deviceName
    )}`,
  };
}

/** Formats a 4-part Windows driver version into a compact badge string (last two segments). */
function shortenVersion(v: string): string {
  const parts = v.split('.');
  return parts.length >= 3 ? parts.slice(-2).join('.') : v;
}

/** Infers a concise CAD bus lane label from the device category, friendly name, and HWID. */
function inferBusLane(category: DriverCategory, deviceName: string, hardwareId: string): string {
  const n = deviceName.toLowerCase();
  if (category === 'display') return 'PCIe x16 · GPU';
  if (category === 'network') {
    return n.includes('wi-fi') || n.includes('wireless') ? 'M.2 KEY-E · WLAN' : 'PCIe x1 · 2.5GbE';
  }
  if (category === 'chipset') return 'ROOT · SMU BUS';
  if (category === 'audio') return 'HDAUDIO · CODEC';
  if (category === 'storage') return n.includes('nvme') ? 'PCIe 4.0 x4 · NVMe' : 'SATA · AHCI';
  if (category === 'bluetooth') return 'USB · BT HOST';
  if (n.includes('usb') || n.includes('xhci')) return 'xHCI · USB 3.2';
  if (hardwareId.startsWith('ACPI')) return 'ACPI · SYS BUS';
  return 'PCIe · SYS BUS';
}

/**
 * Classifies a Windows PnP device into a PatchBay subsystem category.
 * Checks more specific classes (`bluetooth`, `network`, `storage`) before broad
 * vendor heuristics so devices like "Realtek Bluetooth Adapter" or "Realtek Card
 * Reader" are not misclassified as audio codecs.
 */
function inferCategory(name: string, cls: string): DriverCategory {
  const lowerName = name.toLowerCase();
  const lowerClass = cls.toLowerCase();

  if (
    lowerName.includes('nvidia') ||
    lowerName.includes('radeon') ||
    lowerName.includes('geforce') ||
    lowerName.includes('graphics') ||
    lowerName.includes('arc(') ||
    lowerClass.includes('display')
  ) {
    return 'display';
  }
  if (lowerName.includes('bluetooth') || lowerClass.includes('bluetooth')) {
    return 'bluetooth';
  }
  if (
    lowerName.includes('wi-fi') ||
    lowerName.includes('wireless') ||
    lowerName.includes('ethernet') ||
    lowerName.includes('lan') ||
    lowerName.includes('2.5gbe') ||
    lowerClass.includes('net')
  ) {
    return 'network';
  }
  if (
    lowerName.includes('nvme') ||
    lowerName.includes('sata') ||
    lowerName.includes('ahci') ||
    lowerName.includes('storage') ||
    lowerName.includes('card reader') ||
    lowerName.includes('cardreader') ||
    lowerClass.includes('scsiadapter') ||
    lowerClass.includes('diskdrive')
  ) {
    return 'storage';
  }
  if (
    lowerName.includes('audio') ||
    lowerName.includes('sound') ||
    lowerName.includes('codec') ||
    lowerClass.includes('media') ||
    lowerClass.includes('audioendpoint')
  ) {
    return 'audio';
  }
  if (
    lowerName.includes('chipset') ||
    lowerName.includes('pci express') ||
    lowerName.includes('root complex') ||
    lowerName.includes('smbus') ||
    lowerName.includes('psp')
  ) {
    return 'chipset';
  }
  return 'system';
}

/** Extracts `VEN_XXXX&DEV_YYYY` / `VID_XXXX&PID_YYYY` (or base PnP prefix) for fuzzy WUA matching. */
function normalizeHwPrefix(hwId: string): string {
  const upper = hwId.toUpperCase().trim();
  const venDev = RE_VEN_DEV.exec(upper);
  if (venDev) return venDev[1];
  return upper.split('&SUBSYS')[0].split('&REV_')[0];
}

/** Extracts the Microsoft Update Catalog query prefix from a raw Hardware ID. */
function extractCatalogQueryPrefix(hwId: string): string | null {
  if (!hwId) return null;
  const upper = hwId.toUpperCase().trim();
  const pci = RE_PCI_PREFIX.exec(upper);
  if (pci) return pci[1];
  const hda = RE_HDA_PREFIX.exec(upper);
  if (hda) return hda[1];
  const usb = RE_USB_PREFIX.exec(upper);
  if (usb) return usb[1];
  const bth = RE_BTH_PREFIX.exec(upper);
  if (bth) return bth[1].split('&REV_')[0];
  return null;
}

/** Parses WMI `/Date(ms)/`, CIM `YYYYMMDD`, or standard ISO date values into `YYYY-MM-DD`. */
function parseWmiDriverDate(rawDate: unknown): string {
  if (!rawDate) return 'Unknown';
  const str = String(rawDate).trim();
  const msMatch = /\/Date\((\d+)\)\//.exec(str);
  if (msMatch) {
    const d = new Date(Number(msMatch[1]));
    if (!Number.isNaN(d.getTime())) return d.toISOString().split('T')[0];
  }
  if (/^\d{8}/.test(str)) {
    return `${str.slice(0, 4)}-${str.slice(4, 6)}-${str.slice(6, 8)}`;
  }
  const d = new Date(str);
  return !Number.isNaN(d.getTime()) ? d.toISOString().split('T')[0] : 'Unknown';
}

function extractVersionFromTitle(title: string): string | null {
  const match = /\b(\d+\.\d+\.\d+(?:\.\d+)?)\b/.exec(title);
  return match ? match[1] : null;
}

function formatByteSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return 'Windows Update';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Strictly compares two 2-to-4-part dotted numeric Windows driver version strings.
 * Returns `1` if `a > b`, `-1` if `a < b`, or `0` if equal or unparseable.
 */
export function compareDottedVersionStrings(a: string, b: string): number {
  const cleanA = a.trim();
  const cleanB = b.trim();
  if (!/^\d+(?:\.\d+){1,3}$/.test(cleanA) || !/^\d+(?:\.\d+){1,3}$/.test(cleanB)) {
    return 0;
  }
  const va = cleanA.split('.').map((n) => parseInt(n, 10));
  const vb = cleanB.split('.').map((n) => parseInt(n, 10));
  for (let i = 0; i < 4; i++) {
    const na = va[i] || 0;
    const nb = vb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Main WMI + WUA + MS Catalog + SDIO Reconciliation Engine
// ---------------------------------------------------------------------------

/**
 * Parses `Win32_PnPSignedDriver` output (either raw JSON string from a manual
 * PowerShell export or an already-parsed object array from Electron IPC / Local
 * Agent) and reconciles it with WUA, Microsoft Update Catalog, and SDIO results.
 */
export function parsePowerShellDriverExport(
  rawInput: string | Record<string, unknown>[],
  pendingUpdates: WuaPendingDriverUpdate[] = [],
  catalogMatches: CatalogDriverMatch[] = [],
  sdioMatchesByDeviceKey: Record<string, SdioDriverCandidate> = {},
  sdioExpertByDeviceKey: Record<string, SdioExpertDeviceInfo> = {}
): DriverItem[] {
  try {
    let items: Record<string, unknown>[];
    if (Array.isArray(rawInput)) {
      items = rawInput;
    } else {
      const trimmed = rawInput.trim().replace(/^\uFEFF/, '');
      if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return [];
      const parsed = JSON.parse(trimmed);
      items = Array.isArray(parsed) ? parsed : [parsed];
    }

    const seen = new Set<string>();
    const results: DriverItem[] = [];
    const matchedUpdateIds = new Set<string>();
    const matchedCatalogKeys = new Set<string>();

    const catalogByKey = new Map<string, CatalogDriverMatch>();
    for (const m of catalogMatches) {
      if (m && m.queryKey && !catalogByKey.has(m.queryKey)) {
        catalogByKey.set(m.queryKey, m);
      }
    }

    items.forEach((raw, index) => {
      const deviceName = String(raw.DeviceName || raw.Caption || raw.FriendlyName || '').trim();
      if (!deviceName || deviceName === 'null' || deviceName === 'undefined') return;

      const manufacturer = String(raw.Manufacturer || raw.DriverProviderName || 'Microsoft / System Vendor').trim();
      const driverVersion = String(raw.DriverVersion || raw.Version || '1.0.0.0').trim();
      const hardwareId = String(raw.HardWareID || raw.HardwareID || raw.DeviceID || `PNP\\DEV_${index + 100}`).trim();

      const dedupKey = `${deviceName.toLowerCase()}::${driverVersion}`;
      if (seen.has(dedupKey)) return;
      seen.add(dedupKey);

      const driverDate = parseWmiDriverDate(raw.DriverDate);
      const category = inferCategory(deviceName, String(raw.DeviceClass || ''));
      const normDevHw = normalizeHwPrefix(hardwareId);
      const lowerName = deviceName.toLowerCase();

      // 1. Match against pending Windows Update Agent driver updates.
      const matchedWua = pendingUpdates.find((u) => {
        if (matchedUpdateIds.has(u.UpdateID)) return false;
        if (u.DriverHardwareID) {
          const normWuaHw = normalizeHwPrefix(u.DriverHardwareID);
          if (
            normWuaHw &&
            normDevHw &&
            (normWuaHw === normDevHw || hardwareId.toUpperCase() === u.DriverHardwareID.toUpperCase())
          ) {
            return true;
          }
        }
        const model = (u.DriverModel || '').trim().toLowerCase();
        return Boolean(
          model && model.length > 4 && (lowerName === model || lowerName.includes(model) || model.includes(lowerName))
        );
      });
      if (matchedWua) matchedUpdateIds.add(matchedWua.UpdateID);

      // 2. Match against live Microsoft Update Catalog findings (at most once per query key).
      const qKey = extractCatalogQueryPrefix(hardwareId);
      const matchedCatalog = qKey && !matchedCatalogKeys.has(qKey) ? catalogByKey.get(qKey) : undefined;
      if (matchedCatalog && qKey) matchedCatalogKeys.add(qKey);

      // 3. Match against SDIO DriverPacks + Expert Mode scan.
      const matchedSdio = sdioMatchesByDeviceKey[dedupKey];
      const expertInfo = sdioExpertByDeviceKey[dedupKey];

      // Pick the strictly newest revision across WUA -> MS Catalog -> SDIO DriverPacks.
      const extractedWuaVer = matchedWua ? extractVersionFromTitle(matchedWua.Title) : null;
      let winningSource: 'windows_update' | 'ms_catalog' | 'sdio_pack' | 'oem_manual' = 'oem_manual';
      let latestVer = driverVersion;
      let latestDt = driverDate;

      if (matchedWua) {
        winningSource = 'windows_update';
        latestVer = extractedWuaVer || 'Windows Update Rev';
        latestDt = matchedWua.DriverVerDate || 'Catalog Ready';
      }
      if (matchedCatalog) {
        if (
          winningSource === 'oem_manual' ||
          (extractedWuaVer && compareDottedVersionStrings(matchedCatalog.version, extractedWuaVer) > 0)
        ) {
          winningSource = 'ms_catalog';
          latestVer = matchedCatalog.version;
          latestDt = matchedCatalog.lastUpdated;
        }
      }
      if (matchedSdio && matchedSdio.verCmp > 0) {
        if (
          winningSource === 'oem_manual' ||
          (latestVer !== 'Windows Update Rev' && compareDottedVersionStrings(matchedSdio.version, latestVer) > 0)
        ) {
          winningSource = 'sdio_pack';
          latestVer = matchedSdio.version;
          latestDt = matchedSdio.date;
        }
      }

      const isOutdated = winningSource !== 'oem_manual';
      const severity: UpdateSeverity =
        winningSource === 'windows_update'
          ? matchedWua?.MsrcSeverity === 'Critical' || matchedWua?.MsrcSeverity === 'Important'
            ? 'critical'
            : 'recommended'
          : winningSource === 'ms_catalog'
          ? /security|critical/i.test(matchedCatalog?.title || '')
            ? 'critical'
            : 'recommended'
          : winningSource === 'sdio_pack'
          ? 'recommended'
          : 'up_to_date';

      const shortLatestVer =
        winningSource === 'windows_update'
          ? extractedWuaVer
            ? shortenVersion(extractedWuaVer)
            : 'WUA Ready'
          : shortenVersion(latestVer);

      const cleanSearchQuery = encodeURIComponent(qKey || hardwareId.split('\\')[0] || deviceName);
      const oem = resolveOemPortal(manufacturer, deviceName, hardwareId);
      const infBase = String(
        winningSource === 'sdio_pack' && matchedSdio?.infName
          ? matchedSdio.infName
          : raw.InfName || `${category}_drv_${index}.inf`
      );

      const releaseNotes: string[] = [];
      if (winningSource === 'windows_update' && matchedWua) {
        releaseNotes.push(matchedWua.Title);
        releaseNotes.push(
          matchedWua.Description || 'Signed driver update offered by Microsoft Windows Update Agent.'
        );
      } else if (winningSource === 'ms_catalog' && matchedCatalog) {
        releaseNotes.push(matchedCatalog.title);
        releaseNotes.push(
          `Newer WHQL revision (${matchedCatalog.version}, published ${matchedCatalog.lastUpdated}) found in Microsoft Update Catalog (${matchedCatalog.classification}).`
        );
        releaseNotes.push(`Target OS Matrix: ${matchedCatalog.products}`);
      } else if (winningSource === 'sdio_pack' && matchedSdio) {
        releaseNotes.push(
          `Newer driver revision ${matchedSdio.version} (${matchedSdio.date}) matched in SDIO package ${matchedSdio.packName}.`
        );
        releaseNotes.push(
          `INF Target: ${matchedSdio.infPath} · Provider: ${matchedSdio.provider || manufacturer} · Match Tier: ${matchedSdio.matchTier.toUpperCase()}.`
        );
        if (matchedSdio.catalogFile) {
          releaseNotes.push(`Digital Signature Catalog: ${matchedSdio.catalogFile}`);
        }
      } else {
        releaseNotes.push('Enumerated from local Windows Win32_PnPSignedDriver bus registry.');
        releaseNotes.push(
          expertInfo && expertInfo.candidates.length > 0
            ? `Cross-checked against ${expertInfo.candidates.length} SDIO DriverPack candidate(s); installed revision is current.`
            : 'No newer WHQL driver package was found in Windows Update, Microsoft Update Catalog, or SDIO DriverPacks.'
        );
      }

      const nodeId =
        winningSource === 'windows_update' && matchedWua
          ? `wua-${matchedWua.UpdateID}`
          : winningSource === 'ms_catalog' && matchedCatalog
          ? `cat-${matchedCatalog.updateId}`
          : winningSource === 'sdio_pack' && matchedSdio
          ? `sdio-${index}-${matchedSdio.packName}`
          : `wmi-node-${index}`;

      results.push({
        id: nodeId,
        name: deviceName,
        busLane: inferBusLane(category, deviceName, hardwareId),
        category,
        manufacturer,
        hardwareId,
        infFile: infBase,
        sha256:
          winningSource === 'windows_update' && matchedWua
            ? `WUA:${matchedWua.UpdateID.slice(0, 12)}`
            : winningSource === 'ms_catalog' && matchedCatalog
            ? `CAT:${matchedCatalog.updateId.slice(0, 12)}`
            : winningSource === 'sdio_pack' && matchedSdio
            ? `SDIO:${matchedSdio.packName.slice(0, 18)}`
            : `INF:${infBase}`,
        installedVersion: driverVersion,
        shortInstalledVersion: shortenVersion(driverVersion),
        installedDate: driverDate,
        latestVersion: latestVer,
        shortLatestVersion: shortLatestVer,
        latestDate: latestDt,
        severity,
        staged: isOutdated,
        whqlCertified: true,
        fileSize:
          winningSource === 'windows_update' && matchedWua
            ? formatByteSize(matchedWua.MaxDownloadSize)
            : winningSource === 'ms_catalog' && matchedCatalog
            ? matchedCatalog.size
            : winningSource === 'sdio_pack' && matchedSdio
            ? matchedSdio.packCached
              ? 'Cached .7z'
              : 'SDIO WebSeed'
            : 'Installed INF',
        releaseType:
          severity === 'critical'
            ? 'Security Hotfix'
            : winningSource === 'sdio_pack'
            ? 'SDIO DriverPack'
            : 'WHQL Certified',
        cveSecurityFixes:
          winningSource === 'windows_update' &&
          matchedWua &&
          (matchedWua.MsrcSeverity === 'Critical' || matchedWua.MsrcSeverity === 'Important')
            ? [`MSRC ${matchedWua.MsrcSeverity}`]
            : undefined,
        releaseNotes,
        downloadUrl: matchedWua?.SupportUrl || oem.downloadUrl,
        microsoftCatalogUrl: matchedCatalog
          ? `https://www.catalog.update.microsoft.com/ScopedViewInline.aspx?updateid=${matchedCatalog.updateId}`
          : `https://www.catalog.update.microsoft.com/Search.aspx?q=${cleanSearchQuery}`,
        wingetCommand: oem.wingetCommand,
        location: String(raw.LocationInfo || raw.LocationInformation || 'Windows Device Manager'),
        wuaUpdateId: matchedWua?.UpdateID,
        catalogUpdateId: matchedCatalog?.updateId,
        catalogProducts: matchedCatalog?.products,
        kbArticleIds: matchedWua?.KBArticleIDs,
        rebootRequired: matchedWua?.RebootRequired,
        installSource: winningSource,
        sdioBestMatch: matchedSdio,
        sdioExpert: expertInfo,
      });
    });

    // Include any pending Windows Update driver that did not map directly to a WMI row.
    pendingUpdates.forEach((u, uIdx) => {
      if (matchedUpdateIds.has(u.UpdateID)) return;
      const name = (u.DriverModel || u.Title || `Windows Driver Update ${uIdx + 1}`).trim();
      const hwId = (u.DriverHardwareID || `WUA\\${u.UpdateID.slice(0, 8)}`).trim();
      const category = inferCategory(name, u.DriverClass || '');
      const extractedVer = extractVersionFromTitle(u.Title);
      const severity: UpdateSeverity =
        u.MsrcSeverity === 'Critical' || u.MsrcSeverity === 'Important' ? 'critical' : 'recommended';
      const oem = resolveOemPortal(u.DriverManufacturer || u.DriverProvider || '', name, hwId);
      const cleanSearchQuery = encodeURIComponent(hwId.split('\\')[0] || name);

      results.push({
        id: `wua-${u.UpdateID}`,
        name,
        busLane: inferBusLane(category, name, hwId),
        category,
        manufacturer: u.DriverManufacturer || u.DriverProvider || 'Microsoft / OEM',
        hardwareId: hwId,
        infFile: `${category}_wua.inf`,
        sha256: `WUA:${u.UpdateID.slice(0, 12)}`,
        installedVersion: 'Installed',
        shortInstalledVersion: 'Current',
        installedDate: 'Installed',
        latestVersion: extractedVer || 'Windows Update Rev',
        shortLatestVersion: extractedVer ? shortenVersion(extractedVer) : 'WUA Ready',
        latestDate: u.DriverVerDate || 'Pending',
        severity,
        staged: true,
        whqlCertified: true,
        fileSize: formatByteSize(u.MaxDownloadSize),
        releaseType: severity === 'critical' ? 'Security Hotfix' : 'WHQL Certified',
        cveSecurityFixes:
          u.MsrcSeverity === 'Critical' || u.MsrcSeverity === 'Important'
            ? [`MSRC ${u.MsrcSeverity}`]
            : undefined,
        releaseNotes: [
          u.Title,
          u.Description || 'Pending WHQL driver package offered by Microsoft Windows Update Agent.',
        ],
        downloadUrl: u.SupportUrl || oem.downloadUrl,
        microsoftCatalogUrl: `https://www.catalog.update.microsoft.com/Search.aspx?q=${cleanSearchQuery}`,
        wingetCommand: oem.wingetCommand,
        location: 'Windows Update Agent Queue',
        wuaUpdateId: u.UpdateID,
        kbArticleIds: u.KBArticleIDs,
        rebootRequired: u.RebootRequired,
        installSource: 'windows_update',
      });
    });

    const catPriority: Record<DriverCategory, number> = {
      display: 1,
      network: 2,
      chipset: 3,
      storage: 4,
      audio: 5,
      bluetooth: 6,
      system: 7,
    };
    const sevPriority: Record<UpdateSeverity, number> = {
      critical: 1,
      recommended: 2,
      optional: 3,
      warning: 4,
      up_to_date: 5,
    };

    const sorted = results.sort((a, b) => {
      const sevDiff = sevPriority[a.severity] - sevPriority[b.severity];
      if (sevDiff !== 0) return sevDiff;
      return catPriority[a.category] - catPriority[b.category];
    });

    // Resolve representative bus hubs once for O(N) topology linking.
    const chipsetHub = sorted.find((d) => d.category === 'chipset');
    const usbHub = sorted.find((d) => d.busLane.includes('USB') || d.name.toLowerCase().includes('xhci'));
    const wlanNode = sorted.find(
      (d) =>
        d.category === 'network' &&
        (d.name.toLowerCase().includes('wi-fi') || d.name.toLowerCase().includes('wireless'))
    );
    const displayNode = sorted.find((d) => d.category === 'display');
    const audioNode = sorted.find((d) => d.category === 'audio');

    return sorted.map((drv) => {
      const peerLinks: Array<{ targetId: string; label: string }> = [];
      let parentId: string | undefined;

      if (drv.category === 'bluetooth') {
        parentId = usbHub?.id !== drv.id ? usbHub?.id || chipsetHub?.id : chipsetHub?.id;
        if (wlanNode) peerLinks.push({ targetId: wlanNode.id, label: 'Wireless Combo' });
      } else if (drv.category === 'network' || drv.category === 'audio' || drv.category === 'system') {
        if (chipsetHub && chipsetHub.id !== drv.id) parentId = chipsetHub.id;
        if (drv.category === 'audio' && displayNode) {
          peerLinks.push({ targetId: displayNode.id, label: 'HDMI/DP Audio' });
        }
      } else if (drv.category === 'display' && audioNode) {
        peerLinks.push({ targetId: audioNode.id, label: 'HDMI/DP Audio' });
      }

      return {
        ...drv,
        parentId,
        peerLinks: peerLinks.length > 0 ? peerLinks : undefined,
      };
    });
  } catch (err) {
    console.error('Failed to parse driver export:', err);
  }
  return [];
}
