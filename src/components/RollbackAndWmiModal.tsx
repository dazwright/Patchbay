/**
 * @fileoverview Multi-tab utility modal for SDIO DriverPack management,
 * DriverStore rollback / restore commands, and manual WMI JSON import.
 */

import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  RotateCcw,
  Terminal,
  Copy,
  Check,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  ExternalLink,
  Upload,
  PackageCheck,
  FolderOpen,
  RefreshCw,
  Loader2,
  SlidersHorizontal,
} from 'lucide-react';
import { DriverItem } from '../types/driver';
import type { SdioStatus, SdioProgressEvent } from '../types/electron';
import { parsePowerShellDriverExport } from '../services/hardwareScanner';
import { downloadWindowsInstaller } from '../services/localAgent';

/** Props for {@link RollbackAndWmiModal}. */
interface RollbackAndWmiModalProps {
  initialTab: 'rollback' | 'wmi' | 'sdio';
  node: DriverItem;
  isElectron: boolean;
  sdioStatus?: SdioStatus;
  onClose: () => void;
  onImportWmiDrivers: (drivers: DriverItem[], sourceLabel: string) => void;
  onSdioSynced: () => Promise<void> | void;
}

/**
 * Modal dialog providing three utility workflows:
 *   - **SDIO (`sdio`)**: Download/sync SDIO DriverPack indexes or point to an existing folder.
 *   - **Rollback (`rollback`)**: Copy `pnputil`/Restore Point/winget commands or open Device Manager.
 *   - **WMI Source (`wmi`)**: Paste/upload PowerShell `Win32_PnPSignedDriver` JSON in browser preview mode.
 */
export const RollbackAndWmiModal: React.FC<RollbackAndWmiModalProps> = ({
  initialTab,
  node,
  isElectron,
  sdioStatus: initialSdioStatus,
  onClose,
  onImportWmiDrivers,
  onSdioSynced,
}) => {
  // In Electron desktop mode, hardware is scanned natively via IPC so default
  // away from the browser-only manual WMI JSON import tab.
  const [tab, setTab] = useState<'rollback' | 'wmi' | 'sdio'>(
    isElectron && initialTab === 'wmi' ? 'sdio' : initialTab
  );
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [rawJson, setRawJson] = useState('');
  const [error, setError] = useState<string | null>(null);

  const [sdioStatus, setSdioStatus] = useState<SdioStatus | undefined>(initialSdioStatus);
  const [sdioBusy, setSdioBusy] = useState(false);
  const [sdioLogs, setSdioLogs] = useState<string[]>([]);
  const [sdioError, setSdioError] = useState<string | null>(null);

  useEffect(() => {
    setSdioStatus(initialSdioStatus);
  }, [initialSdioStatus]);

  // Refresh live SDIO index/pack counters whenever the user views the modal.
  useEffect(() => {
    if (!isElectron || !window.electronAPI?.getSdioStatus) return;
    window.electronAPI.getSdioStatus().then(setSdioStatus).catch(() => {});
  }, [isElectron, tab]);

  // Subscribe to streaming SDIO bootstrap/index-sync progress logs.
  useEffect(() => {
    if (!isElectron || !window.electronAPI?.onSdioProgress) return;
    return window.electronAPI.onSdioProgress((evt: SdioProgressEvent) => {
      if (evt.message) {
        setSdioLogs((prev) => [...prev.slice(-120), evt.message]);
      }
    });
  }, [isElectron]);

  const rollbackCmd = `pnputil /enum-drivers | Select-String -Pattern "${node.infFile}" -Context 2,4`;
  const restorePointCmd = `Checkpoint-Computer -Description "PatchBay-Pre-${node.infFile}" -RestorePointType "APPLICATION_INSTALL"`;
  const wmiDumpCmd = `Get-CimInstance Win32_PnPSignedDriver | Where-Object { $_.DeviceName -ne $null } | Select-Object DeviceName, DriverVersion, DriverDate, Manufacturer, HardWareID, DeviceClass, InfName | ConvertTo-Json -Depth 2 | Set-Clipboard`;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  /** Copies a PowerShell or winget snippet to the clipboard with transient visual confirmation. */
  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedCmd(key);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedCmd(null);
    }, 1800);
  };

  /** Parses pasted PowerShell `Win32_PnPSignedDriver` JSON and loads it into Section 01. */
  const handleImport = () => {
    setError(null);
    const parsed = parsePowerShellDriverExport(rawJson);
    if (parsed.length === 0) {
      setError("Couldn't read any drivers from that text. Copy the output from PowerShell and paste it here.");
      return;
    }
    onImportWmiDrivers(parsed, 'Manual Driver Import');
    onClose();
  };

  /** Reads an uploaded `.json`/`.txt` WMI export file and imports parsed drivers into Section 01. */
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const parsed = parsePowerShellDriverExport(String(ev.target?.result || ''));
      if (parsed.length === 0) {
        setError("Couldn't read any drivers from that file.");
        return;
      }
      onImportWmiDrivers(parsed, file.name);
      onClose();
    };
    reader.readAsText(file);
  };

  /** Bootstraps SDIO (when uninstalled) or refreshes `.bin` DriverPack indexes, then triggers a rescan. */
  const handleSetupOrSyncSdio = async (isInitialSetup: boolean) => {
    if (!isElectron || !window.electronAPI) return;
    setSdioBusy(true);
    setSdioError(null);
    setSdioLogs([
      isInitialSetup
        ? 'Setting up the Extra Driver Library...'
        : 'Refreshing the Extra Driver Library catalogs...',
    ]);
    try {
      const res = isInitialSetup
        ? await window.electronAPI.setupSdio({ syncIndexes: true })
        : await window.electronAPI.syncSdioIndexes();
      setSdioStatus(res.status);
      if (res.logs && res.logs.length > 0) {
        setSdioLogs(res.logs.slice(-120));
      }
      if (!res.success && res.error) {
        setSdioError(res.error);
      } else {
        setSdioLogs((prev) => [...prev, 'Scanning your PC with the updated driver library...']);
        await onSdioSynced();
      }
    } catch (err) {
      setSdioError(err instanceof Error ? err.message : "Driver Library action couldn't finish.");
    } finally {
      setSdioBusy(false);
    }
  };

  /** Lets the user point PatchBay to a pre-existing local SDIO folder via a native OS picker. */
  const handleSelectSdioFolder = async () => {
    if (!isElectron || !window.electronAPI?.selectSdioFolder) return;
    setSdioError(null);
    const res = await window.electronAPI.selectSdioFolder();
    if (res.canceledByUser) return;
    setSdioStatus(res.status);
    if (!res.success && res.error) {
      setSdioError(res.error);
      return;
    }
    setSdioBusy(true);
    setSdioLogs(['Driver Library folder verified. Scanning your PC...']);
    try {
      await onSdioSynced();
    } finally {
      setSdioBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#070D14]/85 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-[#0A131F] border border-sky-500/35 rounded-lg shadow-2xl overflow-hidden text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Tabbed Header */}
        <div className="px-5 py-3.5 bg-[#070D14] border-b border-sky-500/25 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 overflow-x-auto">
            <button
              onClick={() => setTab('sdio')}
              className={`text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                tab === 'sdio'
                  ? 'text-[#38BDF8] border-[#38BDF8]'
                  : 'text-slate-400 border-transparent hover:text-slate-200'
              }`}
            >
              Extra Driver Library
            </button>
            <button
              onClick={() => setTab('rollback')}
              className={`text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                tab === 'rollback'
                  ? 'text-[#38BDF8] border-[#38BDF8]'
                  : 'text-slate-400 border-transparent hover:text-slate-200'
              }`}
            >
              Undo &amp; Recovery
            </button>
            {!isElectron && (
              <button
                onClick={() => setTab('wmi')}
                className={`text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                  tab === 'wmi'
                    ? 'text-[#38BDF8] border-[#38BDF8]'
                    : 'text-slate-400 border-transparent hover:text-slate-200'
                }`}
              >
                Manual Import
              </button>
            )}
          </div>

          <button
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-white cursor-pointer shrink-0"
            aria-label="Close dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Active Tab Body */}
        <div className="p-5 space-y-4 max-h-[78vh] overflow-y-auto">
          {tab === 'sdio' ? (
            <>
              <div className="p-3.5 rounded bg-[#070D14] border border-slate-700/70 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                    <PackageCheck className="w-4 h-4 text-slate-300" />
                    <span>Extra Driver Library (SDIO)</span>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 text-xs font-semibold ${
                      sdioStatus?.installed ? 'text-teal-300' : 'text-amber-300'
                    }`}
                  >
                    {sdioStatus?.installed ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>
                      {sdioStatus?.installed
                        ? `Installed${sdioStatus.version ? ` (${sdioStatus.version})` : ''}`
                        : 'Not Installed'}
                    </span>
                  </span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Searches an open-source driver catalog over a standard secure web connection to find newer graphics, audio, network, and motherboard updates that Windows Update sometimes misses.
                </p>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-xs">
                  <div className="p-2.5 rounded bg-[#0A131F] border border-slate-700/60">
                    <div className="text-[11px] text-slate-400">Engine Version</div>
                    <div className="font-mono text-slate-100 font-semibold mt-0.5">
                      {sdioStatus?.version || 'Not set up'}
                    </div>
                  </div>
                  <div className="p-2.5 rounded bg-[#0A131F] border border-slate-700/60">
                    <div className="text-[11px] text-slate-400">Driver Catalogs</div>
                    <div className="font-mono text-white font-semibold mt-0.5 tabular-nums">
                      {sdioStatus?.indexCount ?? 0}
                    </div>
                  </div>
                  <div className="p-2.5 rounded bg-[#0A131F] border border-slate-700/60">
                    <div className="text-[11px] text-slate-400">Saved Packages</div>
                    <div className="font-mono text-white font-semibold mt-0.5 tabular-nums">
                      {sdioStatus?.packCount ?? 0}
                    </div>
                  </div>
                  <div className="p-2.5 rounded bg-[#0A131F] border border-slate-700/60">
                    <div className="text-[11px] text-slate-400">Detail Mode</div>
                    <div className="text-slate-100 font-semibold mt-0.5">
                      {sdioStatus?.expertMode ? 'Advanced' : 'Standard'}
                    </div>
                  </div>
                </div>

                {sdioStatus?.sdioDir && (
                  <div className="font-mono text-[11px] text-slate-400 truncate pt-1" title={sdioStatus.sdioDir}>
                    Folder: {sdioStatus.sdioDir}
                  </div>
                )}
              </div>

              {!isElectron ? (
                <div role="status" className="p-3.5 rounded pb-alert-warning text-xs leading-relaxed flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                  <span>
                    The Extra Driver Library runs inside the PatchBay Windows desktop app. It isn&apos;t available in a web browser preview.
                  </span>
                </div>
              ) : (
                <>
                  {sdioError && (
                    <div role="alert" className="p-3 rounded pb-alert-critical text-xs flex items-start gap-2">
                      <ShieldAlert className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                      <span>{sdioError}</span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={sdioBusy}
                      onClick={() => handleSetupOrSyncSdio(!sdioStatus?.installed)}
                      className="px-3.5 py-2 rounded text-xs pb-btn-positive inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {sdioBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {sdioStatus?.installed
                          ? 'Refresh Driver Library & Scan'
                          : 'Download Driver Library'}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={sdioBusy}
                      onClick={handleSelectSdioFolder}
                      className="px-3 py-2 rounded text-xs pb-btn-secondary inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-slate-300" />
                      <span>Choose Existing Folder</span>
                    </button>

                    {sdioStatus?.installed && (
                      <button
                        type="button"
                        disabled={sdioBusy}
                        onClick={async () => {
                          setSdioError(null);
                          const res = await window.electronAPI?.launchSdioExpert();
                          if (res && typeof res === 'object' && !res.success && res.error) {
                            setSdioError(`Couldn't open the SDIO app: ${res.error}`);
                          }
                        }}
                        className="px-3 py-2 rounded text-xs pb-btn-secondary inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5 text-slate-300" />
                        <span>Open SDIO App (Advanced)</span>
                      </button>
                    )}
                  </div>

                  {sdioLogs.length > 0 && (
                    <div className="p-3 rounded bg-[#070D14] border border-slate-700/70 space-y-1.5">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-slate-400">
                        <Terminal className="w-3.5 h-3.5 text-slate-400" />
                        <span>Activity Log</span>
                      </div>
                      <div className="font-mono text-[11px] text-slate-300 max-h-40 overflow-y-auto space-y-0.5">
                        {sdioLogs.map((l, i) => (
                          <div key={i} className="break-words">
                            <span className="text-slate-500 mr-1.5">&gt;</span>
                            {l}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </>
          ) : tab === 'rollback' ? (
            <>
              <div className="space-y-1">
                <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                  Selected Driver
                </div>
                <h3 className="text-sm font-bold text-white">{node.name}</h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  If a driver update causes problems, you can restore the previous version in Device Manager or roll back your PC using Windows System Restore.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {isElectron && (
                  <>
                    <button
                      onClick={() => window.electronAPI?.openDeviceManager()}
                      className="px-3.5 py-2 rounded text-xs pb-btn-secondary inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-slate-300" />
                      <span>Open Device Manager</span>
                    </button>
                    <button
                      onClick={() => window.electronAPI?.openSystemProtection()}
                      className="px-3.5 py-2 rounded text-xs pb-btn-secondary inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <span>Open System Restore</span>
                    </button>
                  </>
                )}
                <a
                  href={node.downloadUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => {
                    if (window.electronAPI?.isElectron) {
                      e.preventDefault();
                      window.electronAPI.openExternal(node.downloadUrl);
                    }
                  }}
                  className="px-3.5 py-2 rounded text-xs pb-btn-secondary inline-flex items-center gap-1.5"
                >
                  <span>Manufacturer Website</span>
                  <ExternalLink className="w-3.5 h-3.5 text-slate-300" />
                </a>
              </div>

              <details className="rounded bg-[#070D14] border border-slate-700/70 p-3.5 space-y-3">
                <summary className="text-xs font-semibold text-slate-300 hover:text-white cursor-pointer select-none">
                  Advanced command-line tools
                </summary>

                <div className="pt-3 space-y-3">
                  <div className="p-3 rounded bg-[#0A131F] border border-slate-700/60 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-300 font-medium">1. View installed driver package</span>
                      <button
                        onClick={() => copyText('pnputil', rollbackCmd)}
                        className="text-sky-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        {copiedCmd === 'pnputil' ? <Check className="w-3 h-3 text-teal-300" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedCmd === 'pnputil' ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                    <pre className="font-mono text-[11px] text-slate-200 overflow-x-auto select-all">{rollbackCmd}</pre>
                  </div>

                  <div className="p-3 rounded bg-[#0A131F] border border-slate-700/60 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-300 font-medium">2. Save a manual Windows Restore Point</span>
                      <button
                        onClick={() => copyText('restore', restorePointCmd)}
                        className="text-sky-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        {copiedCmd === 'restore' ? <Check className="w-3 h-3 text-teal-300" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedCmd === 'restore' ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                    <pre className="font-mono text-[11px] text-slate-200 overflow-x-auto select-all">{restorePointCmd}</pre>
                  </div>

                  {node.wingetCommand && (
                    <div className="p-3 rounded bg-[#0A131F] border border-slate-700/60 space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-300 font-medium">3. Install manufacturer app via winget</span>
                        <div className="flex items-center gap-3">
                          {isElectron && (
                            <button
                              onClick={() => window.electronAPI?.runWingetUpgrade(node.wingetCommand!)}
                              className="px-2.5 py-0.5 rounded pb-btn-positive text-xs cursor-pointer"
                            >
                              Run
                            </button>
                          )}
                          <button
                            onClick={() => copyText('winget', node.wingetCommand!)}
                            className="text-sky-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
                          >
                            {copiedCmd === 'winget' ? <Check className="w-3 h-3 text-teal-300" /> : <Copy className="w-3 h-3" />}
                            <span>{copiedCmd === 'winget' ? 'Copied' : 'Copy'}</span>
                          </button>
                        </div>
                      </div>
                      <pre className="font-mono text-[11px] text-slate-200 overflow-x-auto select-all">
                        {node.wingetCommand}
                      </pre>
                    </div>
                  )}
                </div>
              </details>
            </>
          ) : (
            <>
              <div className="p-3.5 rounded bg-[#070D14] border border-slate-700/70 space-y-2">
                <div className="text-xs font-semibold text-white">
                  Windows Desktop App Recommended
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  For automatic scanning and one-click driver updates, open the PatchBay Windows desktop app. You can also connect this browser preview using the optional helper script below.
                </p>
                {!isElectron && (
                  <button
                    onClick={() => downloadWindowsInstaller(window.location.origin)}
                    className="px-3 py-1.5 rounded text-xs pb-btn-secondary cursor-pointer"
                  >
                    Download Windows Helper Script (.bat)
                  </button>
                )}
              </div>

              <div className="p-3.5 rounded bg-[#070D14] border border-slate-700/70 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-200 font-semibold flex items-center gap-1.5">
                    <Terminal className="w-3.5 h-3.5 text-slate-400" />
                    <span>Import a Saved PC Driver List (JSON)</span>
                  </span>
                  <button
                    onClick={() => copyText('wmi', wmiDumpCmd)}
                    className="text-sky-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedCmd === 'wmi' ? <Check className="w-3 h-3 text-teal-300" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedCmd === 'wmi' ? 'Copied' : 'Copy Command'}</span>
                  </button>
                </div>
                <pre className="font-mono text-[10px] text-slate-400 overflow-x-auto select-all">{wmiDumpCmd}</pre>

                <textarea
                  value={rawJson}
                  onChange={(e) => setRawJson(e.target.value)}
                  rows={3}
                  placeholder="Paste your exported driver list (JSON) here..."
                  className="w-full p-2.5 rounded bg-[#0A131F] border border-slate-700/70 font-mono text-[11px] text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-[#38BDF8]"
                />

                {error && (
                  <div role="alert" className="text-xs text-red-300 flex items-center gap-1.5">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                <div className="flex items-center justify-between gap-3">
                  <label className="px-3 py-1.5 rounded text-xs pb-btn-secondary inline-flex items-center gap-1.5 cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <span>Choose File (.json)</span>
                    <input type="file" accept=".json,.txt" onChange={handleFileUpload} className="hidden" />
                  </label>

                  <button
                    onClick={handleImport}
                    className="px-4 py-1.5 rounded text-xs pb-btn-positive cursor-pointer"
                  >
                    Import Drivers
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
