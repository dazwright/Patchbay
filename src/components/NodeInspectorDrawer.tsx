import React, { useState, useEffect } from 'react';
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
  Link2,
  AlertTriangle,
  HardDriveDownload,
  SlidersHorizontal,
  PackageCheck,
  X,
} from 'lucide-react';
import { DriverItem } from '../types/driver';
import type { SdioStatus } from '../types/electron';

const FULL_SHA256_RE = /^[a-f0-9]{64}$/i;

function isFullSha256(value?: string): boolean {
  return Boolean(value && FULL_SHA256_RE.test(value.trim()));
}

interface HashIntegrityAssessment {
  state: 'verified' | 'unavailable' | 'mismatch';
  title: string;
  summary: string;
  expectedDigest?: string;
  actualDigest?: string;
}

function evaluateDriverHashIntegrity(
  node: DriverItem,
  runtimeNode?: ExecutionNodeProgress
): HashIntegrityAssessment {
  const actualRaw = (runtimeNode?.sha256 || node.sha256 || '').trim();
  const expectedRaw = (node.expectedSha256 || '').trim();

  const runtimeHashFailure =
    runtimeNode?.status === 'failed' &&
    Boolean(
      runtimeNode.errorMessage &&
        /sha-256|mismatch|hashmismatch|corrupted|magic header/i.test(runtimeNode.errorMessage)
    );

  const explicitDigestMismatch =
    isFullSha256(expectedRaw) &&
    isFullSha256(actualRaw) &&
    expectedRaw.toLowerCase() !== actualRaw.toLowerCase();

  if (node.hashStatus === 'mismatch' || explicitDigestMismatch || runtimeHashFailure) {
    return {
      state: 'mismatch',
      title: 'SHA-256 Hash Mismatch Detected',
      summary:
        node.hashWarningReason ||
        runtimeNode?.errorMessage ||
        'Observed package SHA-256 digest does not match the expected checksum. Package may be corrupted or tampered with.',
      expectedDigest: expectedRaw || undefined,
      actualDigest: actualRaw || undefined,
    };
  }

  if (
    node.hashStatus !== 'unavailable' &&
    isFullSha256(actualRaw) &&
    (!isFullSha256(expectedRaw) || expectedRaw.toLowerCase() === actualRaw.toLowerCase())
  ) {
    return {
      state: 'verified',
      title: 'SHA-256 Verified',
      summary: 'Cryptographic 64-character SHA-256 digest matches verified package contents.',
      expectedDigest: expectedRaw || actualRaw,
      actualDigest: actualRaw,
    };
  }

  return {
    state: 'unavailable',
    title: 'Package SHA-256 Unavailable',
    summary:
      node.hashWarningReason ||
      'No verified 64-character SHA-256 checksum is published prior to download for this driver package. Integrity cannot be guaranteed before extraction.',
    actualDigest: actualRaw || undefined,
  };
}

export interface ExecutionNodeProgress {
  id: string;
  name: string;
  busLane: string;
  infFile: string;
  wuaUpdateId?: string;
  status: 'pending' | 'downloading' | 'verifying' | 'installing' | 'done' | 'reboot_required' | 'failed';
  downloadUrl: string;
  wingetCommand?: string;
  sha256?: string;
  errorMessage?: string;
}

export interface ExecutionPipelineState {
  active: boolean;
  completed: boolean;
  step1Restore: 'pending' | 'running' | 'done' | 'skipped' | 'failed';
  step2Catalog: 'pending' | 'running' | 'done' | 'failed';
  stepSha256: 'pending' | 'running' | 'done' | 'skipped' | 'failed';
  step3Pnputil: 'pending' | 'running' | 'done' | 'failed';
  nodes: ExecutionNodeProgress[];
  logs: string[];
  error?: string;
  rebootRequired?: boolean;
  isPreviewBlocked?: boolean;
}

interface NodeInspectorDrawerProps {
  node: DriverItem;
  allDrivers: DriverItem[];
  isElectron: boolean;
  expertMode: boolean;
  sdioStatus?: SdioStatus;
  sdioScanRan?: boolean;
  pipeline: ExecutionPipelineState;
  onPatchSingle: (nodeId: string) => void;
  onInstallLocalInf: () => void;
  onSelectDriver: (nodeId: string) => void;
  onOpenRollbackModal: () => void;
  onOpenSdioModal: () => void;
  onClosePipeline: () => void;
}

export const NodeInspectorDrawer: React.FC<NodeInspectorDrawerProps> = ({
  node,
  allDrivers,
  isElectron,
  expertMode,
  sdioStatus,
  sdioScanRan,
  pipeline,
  onPatchSingle,
  onInstallLocalInf,
  onSelectDriver,
  onOpenRollbackModal,
  onOpenSdioModal,
  onClosePipeline,
}) => {
  const [copiedHwId, setCopiedHwId] = useState(false);
  const [riskAcknowledged, setRiskAcknowledged] = useState(false);
  const [showRiskModal, setShowRiskModal] = useState(false);
  const [modalCheckboxChecked, setModalCheckboxChecked] = useState(false);
  const [sdioLaunchError, setSdioLaunchError] = useState<string | null>(null);

  const runtimeNode = pipeline.nodes.find(
    (pn) =>
      pn.id === node.id ||
      (node.wuaUpdateId && pn.wuaUpdateId === node.wuaUpdateId) ||
      (node.catalogUpdateId && pn.wuaUpdateId === node.catalogUpdateId)
  );
  const hashIntegrity = evaluateDriverHashIntegrity(node, runtimeNode);

  useEffect(() => {
    setRiskAcknowledged(false);
    setShowRiskModal(false);
    setModalCheckboxChecked(false);
    setSdioLaunchError(null);
  }, [node.id, node.sha256, node.hashStatus, hashIntegrity.state]);

  const handleCopyHwId = () => {
    navigator.clipboard.writeText(node.hardwareId);
    setCopiedHwId(true);
    setTimeout(() => setCopiedHwId(false), 1800);
  };

  // Mode B: Live Execution Console
  if (pipeline.active) {
    const failedCount = pipeline.nodes.filter((n) => n.status === 'failed').length;
    const successCount = pipeline.nodes.filter(
      (n) => n.status === 'done' || n.status === 'reboot_required'
    ).length;

    return (
      <aside className="w-full lg:w-[35%] lg:min-w-[380px] lg:max-w-[520px] shrink-0 bg-[#0B1624] border-t lg:border-t-0 lg:border-l border-sky-500/25 flex flex-col h-full overflow-hidden">
        {/* Console Header */}
        <div className="px-5 py-4 bg-[#0A131F] border-b border-sky-500/25 flex items-center justify-between gap-3 shrink-0">
          <div>
            <div className="font-mono text-[10px] tracking-wider text-[#38BDF8] uppercase">
              LIVE EXECUTION CONSOLE
            </div>
            <h2 className="text-sm font-bold text-white mt-0.5">
              {pipeline.isPreviewBlocked
                ? 'Windows .EXE Required for Driver Installation'
                : pipeline.completed
                ? pipeline.error
                  ? 'Driver Patch Stopped / Partial Result'
                  : 'Windows Driver Installation Complete'
                : 'Executing Elevated Windows Update Session'}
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
          {pipeline.error && (
            <div className="p-3.5 rounded-lg bg-[#F43F5E]/10 border border-[#F43F5E]/50 space-y-1">
              <div className="flex items-center gap-2 font-mono text-[11px] font-bold text-[#F43F5E] uppercase">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{pipeline.isPreviewBlocked ? 'Browser Sandbox Notice' : 'Execution Error'}</span>
              </div>
              <p className="text-xs text-rose-100/90 leading-relaxed">{pipeline.error}</p>
            </div>
          )}

          {pipeline.rebootRequired && (
            <div className="p-3.5 rounded-lg bg-[#FBBF24]/10 border border-[#FBBF24]/50 space-y-1">
              <div className="flex items-center gap-2 font-mono text-[11px] font-bold text-[#FBBF24] uppercase">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Windows Reboot Required</span>
              </div>
              <p className="text-xs text-amber-100/90 leading-relaxed">
                One or more installed drivers require a Windows restart before the new driver version becomes active in Device Manager.
              </p>
            </div>
          )}

          <div className="space-y-2.5">
            {/* Step 1: Restore Point */}
            <div className="p-3 rounded bg-[#070D14] border border-sky-500/20 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-mono text-[11px] font-semibold text-white">
                  01. Creating Windows System Restore Point
                </div>
                <div className="font-mono text-[10px] text-slate-400 truncate">
                  Checkpoint-Computer -RestorePointType MODIFY_SETTINGS
                </div>
              </div>
              {pipeline.step1Restore === 'running' && (
                <Loader2 className="w-4 h-4 text-[#38BDF8] animate-spin shrink-0" />
              )}
              {pipeline.step1Restore === 'done' && (
                <CheckCircle2 className="w-4 h-4 text-[#34D399] shrink-0" />
              )}
              {pipeline.step1Restore === 'skipped' && (
                <span className="font-mono text-[10px] text-[#FBBF24] shrink-0">SKIPPED</span>
              )}
              {pipeline.step1Restore === 'failed' && (
                <span className="font-mono text-[10px] text-[#F43F5E] shrink-0">FAILED</span>
              )}
              {pipeline.step1Restore === 'pending' && (
                <span className="font-mono text-[10px] text-slate-500 shrink-0">WAIT</span>
              )}
            </div>

            {/* Step 2: Package Resolution & Download */}
            <div className="p-3 rounded bg-[#070D14] border border-sky-500/20 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-mono text-[11px] font-semibold text-white">
                  02. Resolving &amp; Downloading Driver Packages
                </div>
                <div className="font-mono text-[10px] text-slate-400 truncate">
                  WUA · Microsoft Update Catalog (.cab) · SDIO DriverPack
                </div>
              </div>
              {pipeline.step2Catalog === 'running' && (
                <Loader2 className="w-4 h-4 text-[#38BDF8] animate-spin shrink-0" />
              )}
              {pipeline.step2Catalog === 'done' && (
                <CheckCircle2 className="w-4 h-4 text-[#34D399] shrink-0" />
              )}
              {pipeline.step2Catalog === 'failed' && (
                <span className="font-mono text-[10px] text-[#F43F5E] shrink-0">FAILED</span>
              )}
              {pipeline.step2Catalog === 'pending' && (
                <span className="font-mono text-[10px] text-slate-500 shrink-0">WAIT</span>
              )}
            </div>

            {/* Step 3: Cryptographic SHA-256 Integrity Gate */}
            <div className="p-3 rounded bg-[#070D14] border border-sky-500/20 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-mono text-[11px] font-semibold text-white">
                  03. Cryptographic SHA-256 Integrity Check
                </div>
                <div className="font-mono text-[10px] text-slate-400 truncate">
                  Get-FileHash -Algorithm SHA256 · Authenticode Signature Gate
                </div>
              </div>
              {pipeline.stepSha256 === 'running' && (
                <Loader2 className="w-4 h-4 text-[#38BDF8] animate-spin shrink-0" />
              )}
              {pipeline.stepSha256 === 'done' && (
                <CheckCircle2 className="w-4 h-4 text-[#34D399] shrink-0" />
              )}
              {pipeline.stepSha256 === 'skipped' && (
                <span className="font-mono text-[10px] text-[#FBBF24] shrink-0">SKIPPED</span>
              )}
              {pipeline.stepSha256 === 'failed' && (
                <span className="font-mono text-[10px] text-[#F43F5E] shrink-0">FAILED</span>
              )}
              {pipeline.stepSha256 === 'pending' && (
                <span className="font-mono text-[10px] text-slate-500 shrink-0">WAIT</span>
              )}
            </div>

            {/* Step 4: Elevated Installation via pnputil.exe / WUA */}
            <div className="p-3 rounded bg-[#070D14] border border-sky-500/20 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-mono text-[11px] font-semibold text-white">
                    04. Installing Verified Drivers via pnputil.exe (UAC)
                  </div>
                  <div className="font-mono text-[10px] text-slate-400 truncate">
                    pnputil.exe /add-driver /install &amp; CreateUpdateInstaller()
                  </div>
                </div>
                {pipeline.step3Pnputil === 'running' && (
                  <Loader2 className="w-4 h-4 text-[#38BDF8] animate-spin shrink-0" />
                )}
                {pipeline.step3Pnputil === 'done' && (
                  <CheckCircle2 className="w-4 h-4 text-[#34D399] shrink-0" />
                )}
                {pipeline.step3Pnputil === 'failed' && (
                  <span className="font-mono text-[10px] text-[#F43F5E] shrink-0">FAILED</span>
                )}
                {pipeline.step3Pnputil === 'pending' && (
                  <span className="font-mono text-[10px] text-slate-500 shrink-0">WAIT</span>
                )}
              </div>

              {/* Live Per-Driver Status */}
              <div className="pt-2 border-t border-sky-500/15 space-y-1.5">
                {pipeline.nodes.map((n) => (
                  <div
                    key={n.id}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#0A131F] border border-sky-500/15 text-[11px]"
                  >
                    <div className="min-w-0">
                      <div className="text-slate-200 font-medium truncate">{n.name}</div>
                      <div className="font-mono text-[10px] text-slate-400 truncate">
                        {n.errorMessage ||
                          (n.sha256
                            ? `${n.busLane} · SHA-256:${n.sha256.slice(0, 12)}…`
                            : `${n.busLane} · ${n.infFile}`)}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {(n.status === 'done' || n.status === 'reboot_required') && (
                        <>
                          {n.status === 'reboot_required' && (
                            <span className="font-mono text-[9px] font-semibold text-[#FBBF24]">
                              REBOOT REQ
                            </span>
                          )}
                          <CheckCircle2
                            className={`w-4 h-4 ${
                              n.status === 'reboot_required' ? 'text-[#FBBF24]' : 'text-[#34D399]'
                            }`}
                          />
                        </>
                      )}
                      {n.status === 'failed' && (
                        <span className="font-mono text-[10px] font-semibold text-[#F43F5E]">
                          FAILED
                        </span>
                      )}
                      {n.status === 'downloading' && (
                        <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[#38BDF8]">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>DL</span>
                        </span>
                      )}
                      {n.status === 'verifying' && (
                        <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[#34D399]">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>SHA-256</span>
                        </span>
                      )}
                      {n.status === 'installing' && (
                        <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[#38BDF8]">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>INST</span>
                        </span>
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
              <span>WINDOWS DISPATCH LOG</span>
            </div>
            <div className="font-mono text-[11px] leading-relaxed text-slate-300 space-y-1 max-h-44 overflow-y-auto">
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
            {pipeline.completed
              ? pipeline.isPreviewBlocked
                ? 'BROWSER SANDBOX — NO CHANGES MADE'
                : `${successCount} INSTALLED · ${failedCount} FAILED`
              : 'WAITING FOR ELEVATED WINDOWS SESSION...'}
          </span>
          {pipeline.completed && (
            <button
              onClick={onClosePipeline}
              className="px-4 py-1.5 rounded font-mono text-xs font-semibold bg-[#38BDF8] hover:bg-sky-300 text-[#070D14] transition-colors cursor-pointer"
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
  const requiresRiskAck =
    (isOutdated && hashIntegrity.state !== 'verified') || hashIntegrity.state === 'mismatch';
  const isPatchBlockedByHash = isOutdated && requiresRiskAck && !riskAcknowledged;

  const handlePatchClick = () => {
    if (!isOutdated) return;
    if (requiresRiskAck && !riskAcknowledged) {
      setModalCheckboxChecked(false);
      setShowRiskModal(true);
      return;
    }
    onPatchSingle(node.id);
  };

  const handleConfirmRiskModal = () => {
    if (!modalCheckboxChecked) return;
    setRiskAcknowledged(true);
    setShowRiskModal(false);
    setModalCheckboxChecked(false);
    onPatchSingle(node.id);
  };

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
          <div className="min-w-0">
            <div className="text-[10px] text-slate-400">TARGET INF</div>
            <div className="text-slate-200 font-medium truncate">{node.infFile}</div>
          </div>
          <div className="min-w-0">
            <div className="flex items-center justify-between gap-1 text-[10px] text-slate-400">
              <span>SHA-256 DIGEST</span>
              <span
                className={
                  hashIntegrity.state === 'verified'
                    ? 'text-[#34D399]'
                    : hashIntegrity.state === 'mismatch'
                    ? 'text-[#F43F5E]'
                    : 'text-[#FBBF24]'
                }
              >
                {hashIntegrity.state === 'verified'
                  ? 'VERIFIED'
                  : hashIntegrity.state === 'mismatch'
                  ? 'MISMATCH'
                  : 'UNAVAILABLE'}
              </span>
            </div>
            <div
              className={`font-medium truncate tabular-nums ${
                hashIntegrity.state === 'mismatch'
                  ? 'text-[#F43F5E]'
                  : hashIntegrity.state === 'unavailable'
                  ? 'text-[#FBBF24]'
                  : 'text-[#34D399]'
              }`}
              title={hashIntegrity.actualDigest || 'Unavailable'}
            >
              {hashIntegrity.actualDigest || 'UNAVAILABLE'}
            </div>
          </div>
        </div>

        {/* Persistent SHA-256 Integrity Alert & Risk Gate */}
        {requiresRiskAck && (
          <div
            role="alert"
            className={`p-3.5 rounded-lg border space-y-2.5 ${
              hashIntegrity.state === 'mismatch'
                ? 'bg-[#F43F5E]/10 border-[#F43F5E]/50'
                : 'bg-[#FBBF24]/10 border-[#FBBF24]/50'
            }`}
          >
            <div
              className={`flex items-center justify-between gap-2 font-mono text-[11px] font-bold uppercase tracking-wider ${
                hashIntegrity.state === 'mismatch' ? 'text-[#F43F5E]' : 'text-[#FBBF24]'
              }`}
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                {hashIntegrity.state === 'mismatch' ? (
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span className="truncate">{hashIntegrity.title}</span>
              </span>
              <span className="text-[10px] shrink-0">
                {riskAcknowledged ? 'RISK ACKNOWLEDGED' : 'UPDATE HELD'}
              </span>
            </div>

            <p className="text-xs text-slate-200/90 leading-relaxed">
              {hashIntegrity.summary}
            </p>

            {(hashIntegrity.expectedDigest || hashIntegrity.actualDigest) && (
              <div className="p-2 rounded bg-[#070D14]/80 border border-slate-700/60 font-mono text-[10px] space-y-1 tabular-nums">
                {hashIntegrity.expectedDigest && (
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-slate-400 shrink-0">EXPECTED:</span>
                    <span className="text-slate-200 break-all text-right">
                      {hashIntegrity.expectedDigest}
                    </span>
                  </div>
                )}
                <div className="flex items-start justify-between gap-2">
                  <span className="text-slate-400 shrink-0">OBSERVED:</span>
                  <span
                    className={`break-all text-right ${
                      hashIntegrity.state === 'mismatch' ? 'text-[#F43F5E]' : 'text-[#FBBF24]'
                    }`}
                  >
                    {hashIntegrity.actualDigest || 'No 64-char SHA-256 digest present'}
                  </span>
                </div>
              </div>
            )}

            {isOutdated && (
              <label className="flex items-start gap-2.5 pt-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={riskAcknowledged}
                  onChange={(e) => setRiskAcknowledged(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-[#070D14] accent-[#FBBF24] cursor-pointer shrink-0"
                />
                <span className="text-xs text-slate-200 leading-snug">
                  I acknowledge that this driver package&apos;s SHA-256 hash is{' '}
                  {hashIntegrity.state === 'mismatch' ? 'mismatched' : 'unavailable'} and accept the
                  risk of proceeding with the update.
                </span>
              </label>
            )}
          </div>
        )}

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

        {/* Expert Mode: SDIO DriverPack & HWID Telemetry */}
        {expertMode && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="font-mono text-[10px] font-semibold tracking-wider text-[#38BDF8] uppercase flex items-center gap-1.5">
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>EXPERT MODE · SDIO &amp; HWID TELEMETRY</span>
              </div>
              {isElectron && sdioStatus?.installed && (
                <button
                  type="button"
                  onClick={async () => {
                    setSdioLaunchError(null);
                    const res = await window.electronAPI?.launchSdioExpert();
                    if (res && typeof res === 'object' && !res.success) {
                      setSdioLaunchError(res.error || 'Failed to launch SDIO Expert GUI.');
                    } else if (res === false) {
                      setSdioLaunchError('Failed to launch SDIO Expert GUI.');
                    }
                  }}
                  className="font-mono text-[10px] text-[#34D399] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>OPEN SDIO EXPERT</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </div>

            {sdioLaunchError && (
              <div className="p-2.5 rounded bg-rose-950/35 border border-rose-500/35 font-mono text-[10px] text-rose-300">
                {sdioLaunchError}
              </div>
            )}

            <div className="bg-[#070D14] border border-sky-500/25 rounded-lg p-3.5 space-y-3 font-mono text-[11px]">
              {/* SDIO Setup Prompt if Indexes Aren't Synced Yet */}
              {isElectron && (!sdioStatus?.installed || (sdioStatus.indexCount || 0) === 0) && (
                <div className="p-2.5 rounded bg-[#0A131F] border border-amber-500/35 space-y-2">
                  <div className="text-[10px] text-[#FBBF24] font-semibold">
                    {sdioStatus?.installed
                      ? 'SDIO DETECTED — SYNC INDEXES TO CHECK ALL DRIVERPACKS'
                      : 'SDIO DRIVERPACK ENGINE NOT CONFIGURED'}
                  </div>
                  <p className="font-sans text-[11px] text-slate-300 leading-relaxed">
                    Download official Snappy Driver Installer Origin (SDIO) &amp; DriverPack indexes to inspect every DriverPack match and run SDIO Expert Mode diagnostics.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenSdioModal}
                    className="px-2.5 py-1.5 rounded bg-[#38BDF8] hover:bg-sky-300 text-[#070D14] font-mono text-[10px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <PackageCheck className="w-3.5 h-3.5" />
                    <span>{sdioStatus?.installed ? 'SYNC SDIO INDEXES' : 'SETUP SDIO &amp; INDEXES'}</span>
                  </button>
                </div>
              )}

              {!isElectron && (
                <div className="p-2 rounded bg-[#0A131F] border border-sky-500/20 text-[10px] text-slate-400">
                  SDIO native binary (-expertmode) &amp; DriverPack index queries execute inside the Windows PatchBay .exe.
                </div>
              )}

              {/* Device Expert Status, Score & Signature */}
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <div className="text-[9px] text-slate-500 uppercase">SOURCE ENGINE</div>
                  <div className="text-slate-200 font-semibold truncate uppercase">
                    {node.installSource === 'sdio_pack'
                      ? 'SDIO DriverPack'
                      : node.installSource === 'windows_update'
                      ? 'Windows Update (WUA)'
                      : node.installSource === 'ms_catalog'
                      ? 'MS Update Catalog'
                      : 'Local WMI INF'}
                  </div>
                </div>
                <div>
                  <div className="text-[9px] text-slate-500 uppercase">MATCH SCORE / SIG</div>
                  <div className="text-slate-200 truncate">
                    {node.sdioExpert?.scoreHex || (node.whqlCertified ? 'WHQL Signed' : 'Unsigned')}
                    {node.sdioExpert?.signature ? ` · ${node.sdioExpert.signature}` : ''}
                  </div>
                </div>
                {node.sdioExpert?.deviceStatus && (
                  <div className="col-span-2">
                    <div className="text-[9px] text-slate-500 uppercase">SDIO DEVICE STATUS</div>
                    <div className="text-slate-300 truncate">{node.sdioExpert.deviceStatus}</div>
                  </div>
                )}
                {node.sdioExpert?.installedInfFull && (
                  <div className="col-span-2">
                    <div className="text-[9px] text-slate-500 uppercase">INSTALLED INF SECTION</div>
                    <div className="text-slate-300 break-all text-[10px]">{node.sdioExpert.installedInfFull}</div>
                  </div>
                )}
              </div>

              {/* Hardware IDs & Compatible IDs */}
              {((node.sdioExpert?.allHardwareIds && node.sdioExpert.allHardwareIds.length > 0) ||
                node.hardwareId) && (
                <div className="pt-2 border-t border-sky-500/15 space-y-1">
                  <div className="text-[9px] text-slate-500 uppercase">HARDWARE &amp; COMPATIBLE IDS</div>
                  <div className="max-h-24 overflow-y-auto space-y-0.5 text-[10px] text-slate-300">
                    {(node.sdioExpert?.allHardwareIds?.length
                      ? node.sdioExpert.allHardwareIds
                      : [node.hardwareId]
                    ).map((hid, idx) => (
                      <div key={`hid-${idx}`} className="truncate select-all" title={hid}>
                        <span className="text-[#38BDF8] mr-1">HW:</span>
                        {hid}
                      </div>
                    ))}
                    {(node.sdioExpert?.compatibleIds || []).slice(0, 4).map((cid, idx) => (
                      <div key={`cid-${idx}`} className="truncate text-slate-400 select-all" title={cid}>
                        <span className="text-slate-500 mr-1">CP:</span>
                        {cid}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* SDIO DriverPack Candidates */}
              {node.sdioExpert && node.sdioExpert.candidates.length > 0 ? (
                <div className="pt-2 border-t border-sky-500/15 space-y-1.5">
                  <div className="text-[9px] text-slate-500 uppercase">
                    SDIO DRIVERPACK INDEX MATCHES ({node.sdioExpert.candidates.length})
                  </div>
                  <div className="space-y-1.5 max-h-36 overflow-y-auto">
                    {node.sdioExpert.candidates.map((c, idx) => (
                      <div
                        key={`${c.packName}-${c.infName}-${idx}`}
                        className="p-2 rounded bg-[#0A131F] border border-sky-500/15 space-y-0.5 text-[10px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-white font-semibold truncate">{c.packName}</span>
                          <span
                            className={`shrink-0 font-semibold ${
                              c.verCmp > 0
                                ? 'text-[#FBBF24]'
                                : c.verCmp === 0
                                ? 'text-[#34D399]'
                                : 'text-slate-400'
                            }`}
                          >
                            {c.verCmp > 0 ? 'NEWER' : c.verCmp === 0 ? 'CURRENT' : 'OLDER'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-slate-300">
                          <span>v{c.version} · {c.date}</span>
                          <span className="text-[#38BDF8]">
                            {c.packCached ? 'Cached .7z' : 'Online Pack'}
                          </span>
                        </div>
                        <div className="text-slate-400 truncate" title={c.infPath}>
                          INF: {c.infPath} {c.catalogFile ? `· ${c.catalogFile}` : ''}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                sdioScanRan && (
                  <div className="pt-2 border-t border-sky-500/15 text-[10px] text-slate-500">
                    No alternate DriverPack entries matched this Hardware ID in local SDIO indexes.
                  </div>
                )
              )}
            </div>
          </div>
        )}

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
          {hashIntegrity.state === 'verified' ? (
            <span className="inline-flex items-center gap-1 text-[#34D399] font-semibold">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>SHA-256 &amp; WHQL VERIFIED</span>
            </span>
          ) : hashIntegrity.state === 'mismatch' ? (
            <span className="inline-flex items-center gap-1 text-[#F43F5E] font-semibold">
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>SHA-256 MISMATCH</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[#FBBF24] font-semibold">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>SHA-256 UNAVAILABLE</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handlePatchClick}
            disabled={!isOutdated}
            className={`flex-1 h-9 px-3 rounded font-mono text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed ${
              isPatchBlockedByHash
                ? hashIntegrity.state === 'mismatch'
                  ? 'bg-[#F43F5E]/20 hover:bg-[#F43F5E]/30 border border-[#F43F5E]/60 text-[#F43F5E]'
                  : 'bg-[#FBBF24]/20 hover:bg-[#FBBF24]/30 border border-[#FBBF24]/60 text-[#FBBF24]'
                : 'bg-[#38BDF8] hover:bg-sky-300 text-[#070D14]'
            }`}
          >
            {isPatchBlockedByHash && <ShieldAlert className="w-3.5 h-3.5 shrink-0" />}
            <span>
              {!isOutdated
                ? 'Driver Up To Date'
                : isPatchBlockedByHash
                ? 'Review Hash Risk to Patch'
                : 'Patch Single Driver'}
            </span>
          </button>

          {isElectron && (
            <button
              onClick={onInstallLocalInf}
              title="Pick an extracted .INF file on disk and install via elevated pnputil.exe"
              className="h-9 px-2.5 rounded font-mono text-[11px] font-medium border border-sky-500/25 bg-[#070D14] hover:border-[#38BDF8] text-slate-300 hover:text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <HardDriveDownload className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Install .INF</span>
            </button>
          )}

          <button
            onClick={onOpenRollbackModal}
            className="h-9 px-2.5 rounded font-mono text-[11px] font-medium border border-sky-500/25 bg-[#070D14] hover:border-[#38BDF8] text-slate-300 hover:text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
            <span>Rollback</span>
          </button>
        </div>
      </div>

      {/* Blocking Integrity Risk Acknowledgment Modal */}
      {showRiskModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="integrity-warning-modal-title"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg rounded-xl bg-[#0B1624] border border-sky-500/30 shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-[#0A131F] border-b border-sky-500/20 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                {hashIntegrity.state === 'mismatch' ? (
                  <ShieldAlert className="w-5 h-5 text-[#F43F5E] shrink-0" />
                ) : (
                  <AlertTriangle className="w-5 h-5 text-[#FBBF24] shrink-0" />
                )}
                <div className="min-w-0">
                  <div
                    className={`font-mono text-[10px] font-semibold uppercase tracking-wider ${
                      hashIntegrity.state === 'mismatch' ? 'text-[#F43F5E]' : 'text-[#FBBF24]'
                    }`}
                  >
                    {hashIntegrity.state === 'mismatch'
                      ? 'CRYPTOGRAPHIC INTEGRITY FAILURE'
                      : 'UNVERIFIED PACKAGE CHECKSUM'}
                  </div>
                  <h3
                    id="integrity-warning-modal-title"
                    className="text-sm font-bold text-white truncate"
                  >
                    {hashIntegrity.title}
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowRiskModal(false)}
                className="p-1.5 rounded hover:bg-slate-800 text-slate-400 hover:text-white transition-colors cursor-pointer"
                aria-label="Close warning dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-200 leading-relaxed">
                {hashIntegrity.summary}
              </p>

              <div className="p-3 rounded-lg bg-[#070D14] border border-sky-500/20 font-mono text-[11px] space-y-1.5 tabular-nums">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400">DRIVER</span>
                  <span className="text-white font-semibold truncate">{node.name}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400">TARGET INF</span>
                  <span className="text-slate-200 truncate">{node.infFile}</span>
                </div>
                {hashIntegrity.expectedDigest && (
                  <div className="pt-1 border-t border-sky-500/15">
                    <div className="text-[10px] text-slate-400">EXPECTED SHA-256</div>
                    <div className="text-slate-200 break-all text-[10px]">
                      {hashIntegrity.expectedDigest}
                    </div>
                  </div>
                )}
                <div className="pt-1 border-t border-sky-500/15">
                  <div className="text-[10px] text-slate-400">OBSERVED SHA-256</div>
                  <div
                    className={`break-all text-[10px] ${
                      hashIntegrity.state === 'mismatch' ? 'text-[#F43F5E]' : 'text-[#FBBF24]'
                    }`}
                  >
                    {hashIntegrity.actualDigest || 'Unavailable (no 64-character SHA-256 checksum)'}
                  </div>
                </div>
              </div>

              <label
                className={`flex items-start gap-2.5 p-3 rounded-lg border cursor-pointer select-none ${
                  hashIntegrity.state === 'mismatch'
                    ? 'bg-[#F43F5E]/10 border-[#F43F5E]/40'
                    : 'bg-[#FBBF24]/10 border-[#FBBF24]/40'
                }`}
              >
                <input
                  type="checkbox"
                  checked={modalCheckboxChecked}
                  onChange={(e) => setModalCheckboxChecked(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-[#070D14] accent-[#FBBF24] cursor-pointer shrink-0"
                />
                <span className="text-xs text-slate-100 leading-relaxed">
                  I understand that installing a driver package with{' '}
                  {hashIntegrity.state === 'mismatch'
                    ? 'a mismatched SHA-256 hash'
                    : 'an unavailable SHA-256 hash'}{' '}
                  risks driver corruption, boot instability, or untrusted code execution, and I want
                  to proceed anyway.
                </span>
              </label>
            </div>

            <div className="px-5 py-3.5 bg-[#0A131F] border-t border-sky-500/20 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setShowRiskModal(false)}
                className="h-9 px-4 rounded font-mono text-xs font-medium border border-sky-500/25 bg-[#070D14] hover:border-[#38BDF8] text-slate-300 hover:text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!modalCheckboxChecked}
                onClick={handleConfirmRiskModal}
                className={`h-9 px-4 rounded font-mono text-xs font-semibold transition-colors whitespace-nowrap disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed cursor-pointer ${
                  hashIntegrity.state === 'mismatch'
                    ? 'bg-[#F43F5E] hover:bg-rose-400 text-white'
                    : 'bg-[#FBBF24] hover:bg-amber-300 text-[#070D14]'
                }`}
              >
                Acknowledge Risk &amp; Proceed
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
