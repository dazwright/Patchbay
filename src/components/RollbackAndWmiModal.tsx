import React, { useState } from 'react';
import { X, RotateCcw, Terminal, Copy, Check, ExternalLink, Upload } from 'lucide-react';
import { DriverItem } from '../types/driver';
import { parsePowerShellDriverExport } from '../services/hardwareScanner';
import { downloadWindowsInstaller } from '../services/localAgent';

interface RollbackAndWmiModalProps {
  initialTab: 'rollback' | 'wmi';
  node: DriverItem;
  isElectron: boolean;
  onClose: () => void;
  onImportWmiDrivers: (drivers: DriverItem[], sourceLabel: string) => void;
}

export const RollbackAndWmiModal: React.FC<RollbackAndWmiModalProps> = ({
  initialTab,
  node,
  isElectron,
  onClose,
  onImportWmiDrivers,
}) => {
  const [tab, setTab] = useState<'rollback' | 'wmi'>(initialTab);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const [rawJson, setRawJson] = useState('');
  const [error, setError] = useState<string | null>(null);

  const rollbackCmd = `pnputil /enum-drivers | Select-String -Pattern "${node.infFile}" -Context 2,4`;
  const restorePointCmd = `Checkpoint-Computer -Description "PatchBay-Pre-${node.infFile}" -RestorePointType "APPLICATION_INSTALL"`;
  const wmiDumpCmd = `Get-CimInstance Win32_PnPSignedDriver | Where-Object { $_.DeviceName -ne $null } | Select-Object DeviceName, DriverVersion, DriverDate, Manufacturer, HardWareID, DeviceClass, InfName | ConvertTo-Json -Depth 2 | Set-Clipboard`;

  const copyText = (key: string, text: string) => {
    navigator.clipboard.writeText(text);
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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#070D14]/85 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-[#0A131F] border border-sky-500/35 rounded-lg shadow-2xl overflow-hidden text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 bg-[#070D14] border-b border-sky-500/25 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <button
              onClick={() => setTab('rollback')}
              className={`font-mono text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer ${
                tab === 'rollback'
                  ? 'text-[#38BDF8] border-[#38BDF8]'
                  : 'text-slate-400 border-transparent hover:text-slate-200'
              }`}
            >
              ROLLBACK INF &amp; RESTORE
            </button>
            <button
              onClick={() => setTab('wmi')}
              className={`font-mono text-xs font-semibold pb-1 border-b-2 transition-colors cursor-pointer ${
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
            className="p-1 text-slate-400 hover:text-white cursor-pointer"
            aria-label="Close dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          {tab === 'rollback' ? (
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
                  <code className="font-mono text-slate-200">patchbay.exe</code>, WMI scanning executes natively without manual scripts.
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
