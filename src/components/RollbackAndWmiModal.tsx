/**
 * @fileoverview Multi-tab utility modal for SDIO DriverPack management,
 * DriverStore rollback / restore commands, and manual WMI JSON import.
 */

import React, { useState, useEffect } from 'react';
import {
  X,
  RotateCcw,
  Terminal,
  Copy,
  Check,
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

interface RollbackAndWmiModalProps {
  initialTab: 'rollback' | 'wmi' | 'sdio';
  node: DriverItem;
  isElectron: boolean;
  sdioStatus?: SdioStatus;
  onClose: () => void;
  onImportWmiDrivers: (drivers: DriverItem[], sourceLabel: string) => void;
  onSdioSynced: () => Promise<void> | void;
}

export const RollbackAndWmiModal: React.FC<RollbackAndWmiModalProps> = ({
  initialTab,
  node,
  isElectron,
  sdioStatus: initialSdioStatus,
  onClose,
  onImportWmiDrivers,
  onSdioSynced,
}) => {
  const [tab, setTab] = useState<'rollback' | 'wmi' | 'sdio'>(initialTab);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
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

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedCmd(key);
    setTimeout(() => setCopiedCmd(null), 1800);
  };

  const handleImport = () => {
    setError(null);
    const parsed = parsePowerShellDriverExport(rawJson);
    if (parsed.length === 0) {
      setError('Invalid JSON payload. Run the PowerShell Win32_PnPSignedDriver query and paste output.');
      return;
    }
    onImportWmiDrivers(parsed, 'Win32_PnPSignedDriver Import');
    onClose();
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const parsed = parsePowerShellDriverExport(String(ev.target?.result || ''));
      if (parsed.length === 0) {
        setError('Could not parse drivers from selected file.');
        return;
      }
      onImportWmiDrivers(parsed, file.name);
      onClose();
    };
    reader.readAsText(file);
  };

  const handleSetupOrSyncSdio = async (isInitialSetup: boolean) => {
    if (!isElectron || !window.electronAPI) return;
    setSdioBusy(true);
    setSdioError(null);
    setSdioLogs([
      isInitialSetup
        ? 'Starting official SDIO bootstrap & Expert Mode configuration...'
        : 'Syncing latest SDIO DriverPack indexes...',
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
        setSdioLogs((prev) => [...prev, 'Re-scanning Windows hardware against synced SDIO DriverPack indexes...']);
        await onSdioSynced();
      }
    } catch (err) {
      setSdioError(err instanceof Error ? err.message : 'SDIO operation failed.');
    } finally {
      setSdioBusy(false);
    }
  };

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
    setSdioLogs(['SDIO folder verified & Expert Mode enabled in sdio.cfg. Re-scanning hardware...']);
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
              className={`font-mono text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                tab === 'sdio'
                  ? 'text-[#38BDF8] border-[#38BDF8]'
                  : 'text-slate-400 border-transparent hover:text-slate-200'
              }`}
            >
              SDIO PACKS &amp; EXPERT MODE
            </button>
            <button
              onClick={() => setTab('rollback')}
              className={`font-mono text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                tab === 'rollback'
                  ? 'text-[#38BDF8] border-[#38BDF8]'
                  : 'text-slate-400 border-transparent hover:text-slate-200'
              }`}
            >
              ROLLBACK INF &amp; RESTORE
            </button>
            <button
              onClick={() => setTab('wmi')}
              className={`font-mono text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                tab === 'wmi'
                  ? 'text-[#38BDF8] border-[#38BDF8]'
                  : 'text-slate-400 border-transparent hover:text-slate-200'
              }`}
            >
              WMI SOURCE &amp; EXE BUILD
            </button>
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
              <div className="p-3.5 rounded bg-[#070D14] border border-sky-500/20 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-mono text-[11px] font-semibold text-[#38BDF8] flex items-center gap-1.5">
                    <PackageCheck className="w-4 h-4" />
                    <span>SNAPPY DRIVER INSTALLER ORIGIN (SDIO) ENGINE</span>
                  </div>
                  <span
                    className={`font-mono text-[10px] font-semibold ${
                      sdioStatus?.installed ? 'text-[#34D399]' : 'text-[#FBBF24]'
                    }`}
                  >
                    {sdioStatus?.installed
                      ? `INSTALLED (${sdioStatus.version || 'OK'})`
                      : 'NOT INSTALLED'}
                  </span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Checks your hardware IDs against official <strong className="text-white">SDIO DriverPack indexes</strong> over standard HTTPS WebSeed (no BitTorrent/P2P required) using{' '}
                  <code className="font-mono text-[#38BDF8]">-expertmode</code>, catching newer third-party, OEM, chipset, audio, and GPU drivers that Windows Update does not advertise.
                </p>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono text-[10px]">
                  <div className="p-2 rounded bg-[#0A131F] border border-sky-500/15">
                    <div className="text-slate-500">BINARY</div>
                    <div className="text-slate-200 font-semibold mt-0.5">
                      {sdioStatus?.version || 'Pending'}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#0A131F] border border-sky-500/15">
                    <div className="text-slate-500">INDEXES (.BIN)</div>
                    <div className="text-[#38BDF8] font-semibold mt-0.5">
                      {sdioStatus?.indexCount ?? 0}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#0A131F] border border-sky-500/15">
                    <div className="text-slate-500">CACHED (.7Z)</div>
                    <div className="text-[#34D399] font-semibold mt-0.5">
                      {sdioStatus?.packCount ?? 0}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-[#0A131F] border border-sky-500/15">
                    <div className="text-slate-500">SDIO.CFG</div>
                    <div className="text-slate-200 font-semibold mt-0.5">
                      {sdioStatus?.expertMode ? '-expertmode' : 'Standard'}
                    </div>
                  </div>
                </div>

                {sdioStatus?.sdioDir && (
                  <div className="font-mono text-[10px] text-slate-400 truncate pt-1" title={sdioStatus.sdioDir}>
                    PATH: {sdioStatus.sdioDir}
                  </div>
                )}
              </div>

              {!isElectron ? (
                <div className="p-3.5 rounded bg-[#FBBF24]/10 border border-[#FBBF24]/40 text-xs text-amber-100 leading-relaxed">
                  SDIO package checking, index syncing, and Expert Mode execution require the native Windows <code className="font-mono text-white">PatchBay .exe</code>. In the browser preview sandbox, external Windows binaries cannot run.
                </div>
              ) : (
                <>
                  {sdioError && (
                    <div className="p-3 rounded bg-[#F43F5E]/10 border border-[#F43F5E]/40 text-xs text-rose-200">
                      {sdioError}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={sdioBusy}
                      onClick={() => handleSetupOrSyncSdio(!sdioStatus?.installed)}
                      className="px-3.5 py-2 rounded font-mono text-[11px] font-semibold bg-[#38BDF8] hover:bg-sky-300 text-[#070D14] disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {sdioBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {sdioStatus?.installed
                          ? 'SYNC LATEST SDIO INDEXES & SCAN'
                          : 'DOWNLOAD SDIO & FETCH INDEXES'}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={sdioBusy}
                      onClick={handleSelectSdioFolder}
                      className="px-3 py-2 rounded font-mono text-[11px] font-medium bg-[#070D14] border border-sky-500/30 hover:border-[#38BDF8] text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-[#38BDF8]" />
                      <span>USE EXISTING SDIO FOLDER</span>
                    </button>

                    {sdioStatus?.installed && (
                      <button
                        type="button"
                        disabled={sdioBusy}
                        onClick={async () => {
                          setSdioError(null);
                          const res = await window.electronAPI?.launchSdioExpert();
                          if (res && typeof res === 'object' && !res.success && res.error) {
                            setSdioError(`Could not launch SDIO Expert GUI: ${res.error}`);
                          }
                        }}
                        className="px-3 py-2 rounded font-mono text-[11px] font-medium bg-[#070D14] border border-emerald-500/35 hover:border-[#34D399] text-[#34D399] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        <span>LAUNCH SDIO EXPERT GUI</span>
                      </button>
                    )}
                  </div>

                  {sdioLogs.length > 0 && (
                    <div className="p-3 rounded bg-[#070D14] border border-sky-500/20 space-y-1.5">
                      <div className="flex items-center gap-1.5 font-mono text-[10px] text-slate-400 uppercase">
                        <Terminal className="w-3 h-3 text-[#38BDF8]" />
                        <span>SDIO ENGINE LOG</span>
                      </div>
                      <div className="font-mono text-[10px] text-slate-300 max-h-40 overflow-y-auto space-y-0.5">
                        {sdioLogs.map((l, i) => (
                          <div key={i} className="break-words">
                            <span className="text-sky-500/60 mr-1.5">&gt;</span>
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
                <div className="font-mono text-[10px] text-[#38BDF8] uppercase">
                  TARGET DRIVER: {node.busLane} · {node.infFile}
                </div>
                <h3 className="text-sm font-bold text-white">{node.name}</h3>
              </div>

              <div className="p-3.5 rounded bg-[#070D14] border border-sky-500/20 space-y-2">
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className="text-slate-300 font-semibold">1. Inspect DriverStore INF Package</span>
                  <button
                    onClick={() => copyText('pnputil', rollbackCmd)}
                    className="text-[#38BDF8] hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedCmd === 'pnputil' ? <Check className="w-3 h-3 text-[#34D399]" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedCmd === 'pnputil' ? 'COPIED' : 'COPY'}</span>
                  </button>
                </div>
                <pre className="font-mono text-[11px] text-[#38BDF8] overflow-x-auto select-all">{rollbackCmd}</pre>
              </div>

              <div className="p-3.5 rounded bg-[#070D14] border border-sky-500/20 space-y-2">
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className="text-slate-300 font-semibold">2. Create Pre-Patch Restore Point</span>
                  <button
                    onClick={() => copyText('restore', restorePointCmd)}
                    className="text-[#38BDF8] hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedCmd === 'restore' ? <Check className="w-3 h-3 text-[#34D399]" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedCmd === 'restore' ? 'COPIED' : 'COPY'}</span>
                  </button>
                </div>
                <pre className="font-mono text-[11px] text-[#34D399] overflow-x-auto select-all">{restorePointCmd}</pre>
              </div>

              {node.wingetCommand && (
                <div className="p-3.5 rounded bg-[#070D14] border border-sky-500/20 space-y-2">
                  <div className="flex items-center justify-between font-mono text-[11px]">
                    <span className="text-slate-300 font-semibold">3. Automated winget Package Route</span>
                    <div className="flex items-center gap-3">
                      {isElectron && (
                        <button
                          onClick={() => window.electronAPI?.runWingetUpgrade(node.wingetCommand!)}
                          className="px-2 py-0.5 rounded bg-[#38BDF8] text-[#070D14] font-semibold cursor-pointer"
                        >
                          RUN IN TERMINAL
                        </button>
                      )}
                      <button
                        onClick={() => copyText('winget', node.wingetCommand!)}
                        className="text-[#38BDF8] hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        {copiedCmd === 'winget' ? <Check className="w-3 h-3 text-[#34D399]" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedCmd === 'winget' ? 'COPIED' : 'COPY'}</span>
                      </button>
                    </div>
                  </div>
                  <pre className="font-mono text-[11px] text-[#FBBF24] overflow-x-auto select-all">
                    {node.wingetCommand}
                  </pre>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {isElectron && (
                  <>
                    <button
                      onClick={() => window.electronAPI?.openDeviceManager()}
                      className="px-3 py-1.5 rounded font-mono text-[11px] font-semibold bg-[#0B1624] border border-sky-500/30 hover:border-[#38BDF8] text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-[#38BDF8]" />
                      <span>OPEN devmgmt.msc</span>
                    </button>
                    <button
                      onClick={() => window.electronAPI?.openSystemProtection()}
                      className="px-3 py-1.5 rounded font-mono text-[11px] font-semibold bg-[#0B1624] border border-sky-500/30 hover:border-[#38BDF8] text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <span>SYSTEM PROTECTION</span>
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
                  className="px-3 py-1.5 rounded font-mono text-[11px] font-semibold bg-[#38BDF8] text-[#070D14] inline-flex items-center gap-1.5"
                >
                  <span>OEM DOWNLOAD</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </>
          ) : (
            <>
              <div className="p-3.5 rounded bg-[#070D14] border border-sky-500/20 space-y-2">
                <div className="font-mono text-[11px] font-semibold text-[#34D399]">
                  GITHUB ACTIONS WINDOWS .EXE PACKAGING
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Push this repository to GitHub to build <code className="font-mono text-[#38BDF8]">PatchBay-Setup-1.0.0.exe</code> and{' '}
                  <code className="font-mono text-[#38BDF8]">PatchBay-Portable-1.0.0.exe</code> via{' '}
                  <code className="font-mono text-slate-200">.github/workflows/build-windows.yml</code>. When launched as{' '}
                  <code className="font-mono text-slate-200">patchbay.exe</code>, WMI + SDIO scanning executes natively without manual scripts.
                </p>
                {!isElectron && (
                  <button
                    onClick={() => downloadWindowsInstaller(window.location.origin)}
                    className="px-3 py-1.5 rounded font-mono text-[11px] font-semibold bg-[#0B1624] border border-sky-500/35 hover:border-[#38BDF8] text-[#38BDF8] cursor-pointer"
                  >
                    DOWNLOAD WINDOWS BRIDGE (.bat)
                  </button>
                )}
              </div>

              <div className="p-3.5 rounded bg-[#070D14] border border-sky-500/20 space-y-2">
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className="text-slate-300 font-semibold flex items-center gap-1.5">
                    <Terminal className="w-3.5 h-3.5 text-[#38BDF8]" />
                    <span>Import Live Win32_PnPSignedDriver JSON</span>
                  </span>
                  <button
                    onClick={() => copyText('wmi', wmiDumpCmd)}
                    className="text-[#38BDF8] hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedCmd === 'wmi' ? <Check className="w-3 h-3 text-[#34D399]" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedCmd === 'wmi' ? 'COPIED' : 'COPY PS1'}</span>
                  </button>
                </div>
                <pre className="font-mono text-[10px] text-slate-400 overflow-x-auto select-all">{wmiDumpCmd}</pre>

                <textarea
                  value={rawJson}
                  onChange={(e) => setRawJson(e.target.value)}
                  rows={3}
                  placeholder="Paste Win32_PnPSignedDriver JSON output here..."
                  className="w-full p-2.5 rounded bg-[#0A131F] border border-sky-500/20 font-mono text-[11px] text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-[#38BDF8]"
                />

                {error && <div className="font-mono text-[11px] text-[#F43F5E]">{error}</div>}

                <div className="flex items-center justify-between gap-3">
                  <label className="px-3 py-1.5 rounded font-mono text-[11px] border border-sky-500/25 bg-[#0B1624] hover:border-[#38BDF8] text-slate-300 inline-flex items-center gap-1.5 cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <span>LOAD .JSON FILE</span>
                    <input type="file" accept=".json,.txt" onChange={handleFileUpload} className="hidden" />
                  </label>

                  <button
                    onClick={handleImport}
                    className="px-4 py-1.5 rounded font-mono text-[11px] font-semibold bg-[#38BDF8] hover:bg-sky-300 text-[#070D14] cursor-pointer"
                  >
                    IMPORT INTO TOPOLOGY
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
