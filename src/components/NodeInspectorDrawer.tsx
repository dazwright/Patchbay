import React, { useState } from 'react';
import {
  ShieldAlert,
  ShieldCheck,
  Copy,
  Check,
  ExternalLink,
  RotateCcw,
  Terminal,
  CheckCircle2,
  Loader2,
  ArrowLeft,
  Cpu,
  Link2,
} from 'lucide-react';
import { DriverItem } from '../types/driver';

export interface ExecutionNodeProgress {
  id: string;
  name: string;
  busLane: string;
  infFile: string;
  status: 'pending' | 'verifying' | 'installing' | 'done';
  downloadUrl: string;
  wingetCommand?: string;
}

export interface ExecutionPipelineState {
  active: boolean;
  completed: boolean;
  step1Restore: 'pending' | 'running' | 'done' | 'skipped';
  step2Catalog: 'pending' | 'running' | 'done';
  step3Pnputil: 'pending' | 'running' | 'done';
  nodes: ExecutionNodeProgress[];
  logs: string[];
}

interface NodeInspectorDrawerProps {
  node: DriverItem;
  allDrivers: DriverItem[];
  pipeline: ExecutionPipelineState;
  onPatchSingle: (nodeId: string) => void;
  onSelectDriver: (nodeId: string) => void;
  onOpenRollbackModal: () => void;
  onClosePipeline: () => void;
}

export const NodeInspectorDrawer: React.FC<NodeInspectorDrawerProps> = ({
  node,
  allDrivers,
  pipeline,
  onPatchSingle,
  onSelectDriver,
  onOpenRollbackModal,
  onClosePipeline,
}) => {
  const [copiedHwId, setCopiedHwId] = useState(false);

  const handleCopyHwId = () => {
    navigator.clipboard.writeText(node.hardwareId);
    setCopiedHwId(true);
    setTimeout(() => setCopiedHwId(false), 1800);
  };

  // Mode B: Live Execution Console
  if (pipeline.active) {
    return (
      <aside className="w-full lg:w-[35%] lg:min-w-[380px] lg:max-w-[520px] shrink-0 bg-[#0B1624] border-t lg:border-t-0 lg:border-l border-sky-500/25 flex flex-col h-full overflow-hidden">
        {/* Console Header */}
        <div className="px-5 py-4 bg-[#0A131F] border-b border-sky-500/25 flex items-center justify-between gap-3 shrink-0">
          <div>
            <div className="font-mono text-[10px] tracking-wider text-[#38BDF8] uppercase">
              LIVE EXECUTION CONSOLE
            </div>
            <h2 className="text-sm font-bold text-white mt-0.5">
              {pipeline.completed ? 'INF Patch Sequence Complete' : 'Deploying Verified Driver Packages'}
            </h2>
          </div>

          {pipeline.completed && (
            <button
              onClick={onClosePipeline}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-sky-500/30 bg-[#070D14] hover:border-[#38BDF8] font-mono text-[11px] text-[#38BDF8] cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>DRIVER DETAILS</span>
            </button>
          )}
        </div>

        {/* Pipeline Phases */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <div className="space-y-2.5">
            {/* Step 1: Restore Point */}
            <div className="p-3 rounded bg-[#070D14] border border-sky-500/20 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-mono text-[11px] font-semibold text-white">
                  01. Creating Windows System Restore Point
                </div>
                <div className="font-mono text-[10px] text-slate-400 truncate">
                  Checkpoint-Computer -RestorePointType APPLICATION_INSTALL
                </div>
              </div>
              {pipeline.step1Restore === 'running' && (
                <Loader2 className="w-4 h-4 text-[#38BDF8] animate-spin shrink-0" />
              )}
              {pipeline.step1Restore === 'done' && (
                <CheckCircle2 className="w-4 h-4 text-[#34D399] shrink-0" />
              )}
              {pipeline.step1Restore === 'skipped' && (
                <span className="font-mono text-[10px] text-[#FBBF24] shrink-0">BYPASSED</span>
              )}
              {pipeline.step1Restore === 'pending' && (
                <span className="font-mono text-[10px] text-slate-500 shrink-0">WAIT</span>
              )}
            </div>

            {/* Step 2: WHQL Catalog & SHA-256 */}
            <div className="p-3 rounded bg-[#070D14] border border-sky-500/20 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-mono text-[11px] font-semibold text-white">
                  02. Verifying Microsoft WHQL Catalog &amp; SHA-256 Hashes
                </div>
                <div className="font-mono text-[10px] text-slate-400 truncate">
                  signtool.exe verify /kp /pa &amp;&amp; CertUtil -hashfile SHA256
                </div>
              </div>
              {pipeline.step2Catalog === 'running' && (
                <Loader2 className="w-4 h-4 text-[#38BDF8] animate-spin shrink-0" />
              )}
              {pipeline.step2Catalog === 'done' && (
                <CheckCircle2 className="w-4 h-4 text-[#34D399] shrink-0" />
              )}
              {pipeline.step2Catalog === 'pending' && (
                <span className="font-mono text-[10px] text-slate-500 shrink-0">WAIT</span>
              )}
            </div>

            {/* Step 3: Staging & Installing .inf via pnputil.exe */}
            <div className="p-3 rounded bg-[#070D14] border border-sky-500/20 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-mono text-[11px] font-semibold text-white">
                    03. Staging &amp; Installing .inf packages via pnputil.exe
                  </div>
                  <div className="font-mono text-[10px] text-slate-400 truncate">
                    pnputil.exe /add-driver *.inf /install
                  </div>
                </div>
                {pipeline.step3Pnputil === 'running' && (
                  <Loader2 className="w-4 h-4 text-[#38BDF8] animate-spin shrink-0" />
                )}
                {pipeline.step3Pnputil === 'done' && (
                  <CheckCircle2 className="w-4 h-4 text-[#34D399] shrink-0" />
                )}
                {pipeline.step3Pnputil === 'pending' && (
                  <span className="font-mono text-[10px] text-slate-500 shrink-0">WAIT</span>
                )}
              </div>

              {/* Live Per-Node Checkmarks */}
              <div className="pt-2 border-t border-sky-500/15 space-y-1.5">
                {pipeline.nodes.map((n) => (
                  <div
                    key={n.id}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#0A131F] border border-sky-500/15 text-[11px]"
                  >
                    <div className="min-w-0">
                      <div className="text-slate-200 font-medium truncate">{n.name}</div>
                      <div className="font-mono text-[10px] text-slate-400">
                        {n.busLane} · {n.infFile}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {n.status === 'done' && (
                        <>
                          <a
                            href={n.downloadUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => {
                              if (window.electronAPI?.isElectron) {
                                e.preventDefault();
                                window.electronAPI.openExternal(n.downloadUrl);
                              }
                            }}
                            className="font-mono text-[10px] text-[#38BDF8] hover:underline inline-flex items-center gap-1"
                            title="Open official OEM package route"
                          >
                            <span>OEM</span>
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                          <CheckCircle2 className="w-4 h-4 text-[#34D399]" />
                        </>
                      )}
                      {(n.status === 'verifying' || n.status === 'installing') && (
                        <Loader2 className="w-3.5 h-3.5 text-[#38BDF8] animate-spin" />
                      )}
                      {n.status === 'pending' && (
                        <span className="font-mono text-[10px] text-slate-500">QUEUED</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Bare-Metal Execution Log */}
          <div className="p-3 rounded bg-[#070D14] border border-sky-500/20 space-y-1.5">
            <div className="flex items-center gap-1.5 font-mono text-[10px] text-slate-400 uppercase tracking-wider">
              <Terminal className="w-3 h-3 text-[#38BDF8]" />
              <span>KERNEL DISPATCH LOG</span>
            </div>
            <div className="font-mono text-[11px] leading-relaxed text-slate-300 space-y-1 max-h-40 overflow-y-auto">
              {pipeline.logs.map((line, i) => (
                <div key={i} className="break-words">
                  <span className="text-sky-500/60 mr-1.5">&gt;</span>
                  {line}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Console Footer */}
        <div className="px-5 py-3.5 bg-[#0A131F] border-t border-sky-500/25 flex items-center justify-between gap-3 shrink-0">
          <span className="font-mono text-[10px] text-slate-400">
            {pipeline.completed ? 'ALL STAGED DRIVERS UPDATED' : 'DO NOT POWER OFF SYSTEM'}
          </span>
          {pipeline.completed && (
            <button
              onClick={onClosePipeline}
              className="px-4 py-1.5 rounded font-mono text-xs font-semibold bg-[#34D399] hover:bg-emerald-300 text-[#070D14] transition-colors cursor-pointer"
            >
              DONE
            </button>
          )}
        </div>
      </aside>
    );
  }

  // Mode A: CAD Node Inspector Drawer
  const isOutdated = node.severity !== 'up_to_date';
  const hasCve = !!(node.cveSecurityFixes && node.cveSecurityFixes.length > 0);

  return (
    <aside className="w-full lg:w-[35%] lg:min-w-[380px] lg:max-w-[520px] shrink-0 bg-[#0B1624] border-t lg:border-t-0 lg:border-l border-sky-500/25 flex flex-col h-full overflow-hidden">
      {/* Inspector Header */}
      <div className="px-5 py-4 bg-[#0A131F] border-b border-sky-500/25 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] font-semibold tracking-wider text-[#38BDF8] uppercase">
            DRIVER DETAILS · {node.busLane}
          </span>
          <span
            className="font-mono text-[10px] font-semibold uppercase"
            style={{
              color:
                node.severity === 'critical'
                  ? '#F43F5E'
                  : isOutdated
                  ? '#FBBF24'
                  : '#34D399',
            }}
          >
            {node.severity === 'critical'
              ? 'CVE CRITICAL'
              : isOutdated
              ? 'INF PATCH READY'
              : 'VERIFIED CURRENT'}
          </span>
        </div>

        <h2 className="text-base font-bold text-white mt-1.5 leading-snug">
          {node.name}
        </h2>

        <div className="flex items-center justify-between gap-2 mt-1 text-xs text-slate-400">
          <span className="truncate">{node.manufacturer}</span>
          <span className="font-mono text-[10px] text-slate-400 shrink-0">{node.location}</span>
        </div>

        {/* Raw Windows Hardware ID */}
        <div className="mt-2.5 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#070D14] border border-sky-500/20">
          <span className="font-mono text-[11px] text-slate-200 truncate select-all" title={node.hardwareId}>
            {node.hardwareId}
          </span>
          <button
            onClick={handleCopyHwId}
            className="text-slate-400 hover:text-[#38BDF8] transition-colors shrink-0 cursor-pointer"
            title="Copy Hardware ID"
          >
            {copiedHwId ? <Check className="w-3.5 h-3.5 text-[#34D399]" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Inspector Body */}
      <div className="flex-1 overflow-y-auto p-5 space-y-4">
        {/* High-Visibility CVE Security Advisory Alert Box */}
        {hasCve && (
          <div className="p-3.5 rounded-lg bg-[#F43F5E]/10 border border-[#F43F5E]/50 space-y-1.5">
            <div className="flex items-center gap-2 font-mono text-[11px] font-bold text-[#F43F5E] uppercase tracking-wider">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>CVE Security Advisory</span>
            </div>
            <p className="text-xs text-rose-100/90 leading-relaxed">
              Target INF revision remediates kernel vulnerabilities{' '}
              <span className="font-mono font-semibold text-white">
                {node.cveSecurityFixes!.join(', ')}
              </span>
              . Immediate patch deployment recommended.
            </p>
          </div>
        )}

        {/* Side-by-side Monospace Comparison Boxes */}
        <div className="grid grid-cols-2 gap-3">
          <div className="p-3 rounded-lg bg-[#070D14] border border-sky-500/20 space-y-1">
            <div className="font-mono text-[10px] tracking-wider text-slate-400 uppercase">
              CURRENT REV
            </div>
            <div className="font-mono text-sm font-bold text-slate-200 truncate" title={node.installedVersion}>
              {node.installedVersion}
            </div>
            <div className="font-mono text-[10px] text-slate-400">
              {node.installedDate}
            </div>
          </div>

          <div
            className={`p-3 rounded-lg bg-[#070D14] border space-y-1 ${
              isOutdated ? 'border-[#38BDF8]/50' : 'border-[#34D399]/40'
            }`}
          >
            <div className="font-mono text-[10px] tracking-wider text-slate-400 uppercase">
              TARGET REV
            </div>
            <div
              className={`font-mono text-sm font-bold truncate ${
                isOutdated ? 'text-[#38BDF8]' : 'text-[#34D399]'
              }`}
              title={node.latestVersion}
            >
              {node.latestVersion}
            </div>
            <div className="font-mono text-[10px] text-slate-400">
              {node.latestDate}
            </div>
          </div>
        </div>

        {/* Driver Package & Hash Specs */}
        <div className="grid grid-cols-2 gap-3 font-mono text-[11px] bg-[#0A131F] border border-sky-500/20 rounded-lg p-3">
          <div>
            <div className="text-[10px] text-slate-400">TARGET INF</div>
            <div className="text-slate-200 font-medium truncate">{node.infFile}</div>
          </div>
          <div>
            <div className="text-[10px] text-slate-400">SHA-256 DIGEST</div>
            <div className="text-slate-200 font-medium truncate">{node.sha256}</div>
          </div>
        </div>

        {/* Hardware Bus & Inter-Driver Links */}
        {(() => {
          const parentDriver = node.parentId
            ? allDrivers.find((d) => d.id === node.parentId)
            : undefined;
          const childDrivers = allDrivers.filter((d) => d.parentId === node.id);
          const peerItems = (node.peerLinks || [])
            .map((l) => ({
              label: l.label,
              driver: allDrivers.find((d) => d.id === l.targetId),
            }))
            .filter((item): item is { label: string; driver: DriverItem } => !!item.driver);

          if (!parentDriver && childDrivers.length === 0 && peerItems.length === 0) {
            return null;
          }

          return (
            <div className="space-y-2">
              <div className="font-mono text-[10px] font-semibold tracking-wider text-slate-400 uppercase flex items-center gap-1.5">
                <Link2 className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>BUS &amp; DRIVER LINKS</span>
              </div>
              <div className="bg-[#070D14] border border-sky-500/20 rounded-lg p-3 space-y-1.5 font-mono text-[11px]">
                {parentDriver && (
                  <button
                    type="button"
                    onClick={() => onSelectDriver(parentDriver.id)}
                    className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-[#0A131F] hover:border-[#38BDF8]/60 border border-sky-500/15 text-left transition-colors cursor-pointer"
                  >
                    <span className="text-slate-400 shrink-0">UPSTREAM:</span>
                    <span className="text-slate-200 truncate">{parentDriver.name}</span>
                  </button>
                )}
                {childDrivers.map((child) => (
                  <button
                    key={child.id}
                    type="button"
                    onClick={() => onSelectDriver(child.id)}
                    className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-[#0A131F] hover:border-[#38BDF8]/60 border border-sky-500/15 text-left transition-colors cursor-pointer"
                  >
                    <span className="text-[#38BDF8] shrink-0">FEEDS:</span>
                    <span className="text-slate-200 truncate">{child.name}</span>
                  </button>
                ))}
                {peerItems.map((peer) => (
                  <button
                    key={`${peer.driver.id}-${peer.label}`}
                    type="button"
                    onClick={() => onSelectDriver(peer.driver.id)}
                    className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-[#0A131F] hover:border-[#34D399]/60 border border-emerald-500/20 text-left transition-colors cursor-pointer"
                  >
                    <span className="text-[#34D399] shrink-0">{peer.label}:</span>
                    <span className="text-slate-200 truncate">{peer.driver.name}</span>
                  </button>
                ))}
              </div>
            </div>
          );
        })()}

        {/* Concise Technical Changelog / Stability Summary */}
        <div className="space-y-2">
          <div className="font-mono text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
            TECHNICAL CHANGELOG · STABILITY NOTES
          </div>
          <ul className="space-y-2 bg-[#070D14] border border-sky-500/20 rounded-lg p-3.5">
            {node.releaseNotes.map((note, idx) => (
              <li key={idx} className="flex items-start gap-2 text-xs text-slate-300 leading-relaxed">
                <span className="font-mono text-[#38BDF8] font-bold shrink-0">&bull;</span>
                <span>{note}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Direct Route Shortcuts */}
        <div className="space-y-1.5">
          <div className="font-mono text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
            VERIFIED DISTRIBUTION CHANNELS
          </div>
          <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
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
              className="px-3 py-2 rounded bg-[#0A131F] hover:bg-sky-500/10 border border-sky-500/25 hover:border-[#38BDF8] text-slate-200 flex items-center justify-between gap-2 transition-colors"
            >
              <span className="truncate">OEM PORTAL</span>
              <ExternalLink className="w-3 h-3 text-[#38BDF8] shrink-0" />
            </a>
            <a
              href={node.microsoftCatalogUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                if (window.electronAPI?.isElectron) {
                  e.preventDefault();
                  window.electronAPI.openExternal(node.microsoftCatalogUrl);
                }
              }}
              className="px-3 py-2 rounded bg-[#0A131F] hover:bg-sky-500/10 border border-sky-500/25 hover:border-[#38BDF8] text-slate-200 flex items-center justify-between gap-2 transition-colors"
            >
              <span className="truncate">MS CATALOG</span>
              <ExternalLink className="w-3 h-3 text-[#38BDF8] shrink-0" />
            </a>
          </div>
        </div>
      </div>

      {/* Inspector Footer Metadata & Actions */}
      <div className="px-5 py-4 bg-[#0A131F] border-t border-sky-500/25 space-y-3 shrink-0">
        <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-slate-400">
          <span>
            PKG SIZE: <strong className="text-slate-200">{node.fileSize}</strong>
          </span>
          <span className="inline-flex items-center gap-1 text-[#34D399] font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>WHQL DIGITAL SIGNATURE VERIFIED</span>
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            onClick={() => onPatchSingle(node.id)}
            disabled={!isOutdated}
            className="flex-1 h-9 px-3 rounded font-mono text-xs font-semibold bg-[#38BDF8] hover:bg-sky-300 text-[#070D14] disabled:bg-slate-800 disabled:text-slate-500 transition-colors cursor-pointer whitespace-nowrap"
          >
            {isOutdated ? 'Patch Single Driver' : 'Driver Up To Date'}
          </button>

          <button
            onClick={onOpenRollbackModal}
            className="h-9 px-3 rounded font-mono text-xs font-medium border border-sky-500/25 bg-[#070D14] hover:border-[#38BDF8] text-slate-300 hover:text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
            <span>View Rollback INF</span>
          </button>
        </div>
      </div>
    </aside>
  );
};
