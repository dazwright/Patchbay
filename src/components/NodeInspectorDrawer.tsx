/**
 * @fileoverview Right-hand CAD Driver Inspector Drawer & Live Execution Console.
 *
 * Operates in two mutually exclusive modes controlled by `pipeline.active`:
 *   - **Mode A (Inspector)**: Displays full Hardware ID, CVE advisories,
 *     current vs. target version comparison, SHA-256 integrity assessment with
 *     an explicit risk-acknowledgment gate when a checksum is unavailable or
 *     mismatched, upstream/downstream/peer bus links, technical release notes,
 *     and SDIO Expert Mode candidate telemetry.
 *   - **Mode B (Live Execution Console)**: Streams real-time phase status
 *     (Restore Point -> Download/Catalog -> SHA-256 Integrity Gate -> `pnputil.exe`
 *     / WUA Install) and per-driver dispatch logs during UAC-elevated patching.
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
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
import {
  getPlainCategoryLabel,
  resolveDriverInstallTarget,
} from '../services/hardwareScanner';

const FULL_SHA256_RE = /^[a-f0-9]{64}$/i;

function isFullSha256(value?: string): boolean {
  return Boolean(value && FULL_SHA256_RE.test(value.trim()));
}

type PipelineStepStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed';

/** Shared status indicator badge for each phase in the Live Update Progress drawer. */
const PipelineStepBadge: React.FC<{ status: PipelineStepStatus }> = ({ status }) => {
  if (status === 'running') {
    return <Loader2 className="w-4 h-4 text-slate-300 animate-spin shrink-0" />;
  }
  if (status === 'done') {
    return <CheckCircle2 className="w-4 h-4 text-teal-300 shrink-0" />;
  }
  if (status === 'skipped') {
    return <span className="text-[11px] font-semibold text-amber-300 shrink-0">Skipped</span>;
  }
  if (status === 'failed') {
    return <span className="text-[11px] font-semibold text-red-400 shrink-0">Failed</span>;
  }
  return <span className="text-[11px] text-slate-500 shrink-0">Waiting</span>;
};

interface HashIntegrityAssessment {
  state: 'verified' | 'unavailable' | 'mismatch';
  title: string;
  summary: string;
  expectedDigest?: string;
  actualDigest?: string;
}

/**
 * Classifies a driver's cryptographic SHA-256 verification status.
 *
 * Pre-download catalog/WUA/SDIO entries do not publish a 64-char SHA-256 digest
 * ahead of download, so they evaluate as `'unavailable'` until downloaded and
 * verified in the elevated pipeline (where a mismatch transitions to `'mismatch'`
 * and a verified digest transitions to `'verified'`).
 */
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
      title: 'File Safety Check Failed',
      summary:
        node.hashWarningReason ||
        runtimeNode?.errorMessage ||
        'This downloaded driver file appears to be damaged or altered. Installing it could cause problems on your PC, so we strongly recommend canceling.',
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
      title: 'Verified Safe',
      summary: 'This driver package passed its file safety check.',
      expectedDigest: expectedRaw || actualRaw,
      actualDigest: actualRaw,
    };
  }

  return {
    state: 'unavailable',
    title: 'Checked Automatically When Downloaded',
    summary:
      node.hashWarningReason ||
      'PatchBay checks this driver file for safety as soon as it downloads, before installing it on your PC.',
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
  const copyTimerRef = useRef<number | null>(null);
  const [riskAcknowledged, setRiskAcknowledged] = useState(false);
  const [showRiskModal, setShowRiskModal] = useState(false);
  const [modalCheckboxChecked, setModalCheckboxChecked] = useState(false);
  const [sdioLaunchError, setSdioLaunchError] = useState<string | null>(null);

  // Correlate the selected driver against any live/recent execution record using
  // the same canonical `updateId` resolution used by `App.tsx`.
  const resolvedUpdateId = resolveDriverInstallTarget(node)?.updateId;
  const runtimeNode = pipeline.nodes.find(
    (pn) =>
      pn.id === node.id ||
      (resolvedUpdateId && pn.wuaUpdateId === resolvedUpdateId)
  );
  const hashIntegrity = evaluateDriverHashIntegrity(node, runtimeNode);

  // Reset per-node risk acknowledgment whenever the user switches nodes or hash state changes.
  useEffect(() => {
    setRiskAcknowledged(false);
    setShowRiskModal(false);
    setModalCheckboxChecked(false);
    setSdioLaunchError(null);
  }, [node.id, node.sha256, node.hashStatus, hashIntegrity.state]);

  // Compute upstream/downstream/peer relationships once per selected node.
  const busRelations = useMemo(() => {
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
    return { parentDriver, childDrivers, peerItems };
  }, [node, allDrivers]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyHwId = () => {
    navigator.clipboard?.writeText(node.hardwareId).catch(() => {});
    setCopiedHwId(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedHwId(false);
    }, 1800);
  };

  // Mode B: Live Update Progress
  if (pipeline.active) {
    const failedCount = pipeline.nodes.filter((n) => n.status === 'failed').length;
    const successCount = pipeline.nodes.filter(
      (n) => n.status === 'done' || n.status === 'reboot_required'
    ).length;

    return (
      <aside className="w-full lg:w-[35%] lg:min-w-[380px] lg:max-w-[520px] shrink-0 bg-[#0B1624] border-t lg:border-t-0 lg:border-l border-sky-500/25 flex flex-col h-full overflow-hidden">
        {/* Progress Header */}
        <div className="px-5 py-4 bg-[#0A131F] border-b border-sky-500/25 flex items-center justify-between gap-3 shrink-0">
          <div>
            <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
              Update Progress
            </div>
            <h2 className="text-sm font-bold text-white mt-0.5">
              {pipeline.isPreviewBlocked
                ? 'Windows Desktop App Required'
                : pipeline.completed
                ? pipeline.error
                  ? 'Some Updates Could Not Finish'
                  : 'Driver Updates Complete'
                : 'Installing Driver Updates...'}
            </h2>
          </div>

          {pipeline.completed && (
            <button
              onClick={onClosePipeline}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded pb-btn-secondary text-xs cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Driver</span>
            </button>
          )}
        </div>

        {/* Pipeline Phases */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {pipeline.error && (
            <div role="alert" className="p-3.5 rounded-lg pb-alert-critical space-y-1">
              <div className="flex items-center gap-2 text-xs font-bold text-red-300">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{pipeline.isPreviewBlocked ? 'Web Preview Mode' : 'Update Could Not Finish'}</span>
              </div>
              <p className="text-xs text-red-100/90 leading-relaxed">{pipeline.error}</p>
            </div>
          )}

          {pipeline.rebootRequired && (
            <div role="status" className="p-3.5 rounded-lg pb-alert-warning space-y-1">
              <div className="flex items-center gap-2 text-xs font-bold text-amber-200">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Restart Your PC</span>
              </div>
              <p className="text-xs text-amber-100/90 leading-relaxed">
                Please restart your computer so Windows can finish activating your updated drivers.
              </p>
            </div>
          )}

          <div className="space-y-2.5">
            {/* Step 1: Restore Point */}
            <div className="p-3 rounded bg-[#070D14] border border-sky-500/20 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white">
                  1. Saving a Safety Restore Point
                </div>
                <div className="text-[11px] text-slate-400 truncate">
                  So you can undo changes if needed
                </div>
              </div>
              <PipelineStepBadge status={pipeline.step1Restore} />
            </div>

            {/* Step 2: Package Resolution & Download */}
            <div className="p-3 rounded bg-[#070D14] border border-sky-500/20 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white">
                  2. Downloading Driver Updates
                </div>
                <div className="text-[11px] text-slate-400 truncate">
                  Getting official files from Microsoft or the driver library
                </div>
              </div>
              <PipelineStepBadge status={pipeline.step2Catalog} />
            </div>

            {/* Step 3: File Safety Check */}
            <div className="p-3 rounded bg-[#070D14] border border-sky-500/20 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white">
                  3. Checking File Safety
                </div>
                <div className="text-[11px] text-slate-400 truncate">
                  Verifying files haven&apos;t been damaged or tampered with
                </div>
              </div>
              <PipelineStepBadge status={pipeline.stepSha256} />
            </div>

            {/* Step 4: Installing Updates */}
            <div className="p-3 rounded bg-[#070D14] border border-sky-500/20 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white">
                    4. Installing Updates
                  </div>
                  <div className="text-[11px] text-slate-400 truncate">
                    Applying your new drivers to Windows
                  </div>
                </div>
                <PipelineStepBadge status={pipeline.step3Pnputil} />
              </div>

              {/* Live Per-Driver Status */}
              <div className="pt-2 border-t border-sky-500/15 space-y-1.5">
                {pipeline.nodes.map((n) => (
                  <div
                    key={n.id}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#0A131F] border border-sky-500/15 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="text-slate-200 font-medium truncate">{n.name}</div>
                      {n.errorMessage ? (
                        <div className="text-[11px] text-red-300 truncate">{n.errorMessage}</div>
                      ) : expertMode ? (
                        <div className="font-mono text-[10px] text-slate-400 truncate">
                          {n.sha256
                            ? `${n.busLane} · SHA-256: ${n.sha256.slice(0, 12)}…`
                            : `${n.busLane} · ${n.infFile}`}
                        </div>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {(n.status === 'done' || n.status === 'reboot_required') && (
                        <>
                          {n.status === 'reboot_required' && (
                            <span className="text-[11px] font-medium text-amber-300">
                              Restart needed
                            </span>
                          )}
                          <CheckCircle2
                            className={`w-4 h-4 ${
                              n.status === 'reboot_required' ? 'text-amber-300' : 'text-teal-300'
                            }`}
                          />
                        </>
                      )}
                      {n.status === 'failed' && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-400">
                          <ShieldAlert className="w-3.5 h-3.5" />
                          <span>Failed</span>
                        </span>
                      )}
                      {n.status === 'downloading' && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-slate-300">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>Downloading</span>
                        </span>
                      )}
                      {n.status === 'verifying' && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-teal-300">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>Verifying</span>
                        </span>
                      )}
                      {n.status === 'installing' && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-slate-300">
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>Installing</span>
                        </span>
                      )}
                      {n.status === 'pending' && (
                        <span className="text-[11px] text-slate-500">Waiting</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Activity Log */}
          <details
            open={Boolean(pipeline.error || expertMode)}
            className="p-3 rounded bg-[#070D14] border border-slate-700/70 space-y-1.5"
          >
            <summary className="flex items-center gap-1.5 text-xs font-medium text-slate-300 cursor-pointer select-none">
              <Terminal className="w-3.5 h-3.5 text-slate-400" />
              <span>Activity Log ({pipeline.logs.length})</span>
            </summary>
            <div className="pt-1.5 font-mono text-[11px] leading-relaxed text-slate-300 space-y-1 max-h-44 overflow-y-auto">
              {pipeline.logs.map((line, i) => (
                <div key={i} className="break-words">
                  <span className="text-slate-500 mr-1.5">&gt;</span>
                  {line}
                </div>
              ))}
            </div>
          </details>
        </div>

        {/* Console Footer */}
        <div className="px-5 py-3.5 bg-[#0A131F] border-t border-sky-500/25 flex items-center justify-between gap-3 shrink-0">
          <span className="text-xs text-slate-400">
            {pipeline.completed
              ? pipeline.isPreviewBlocked
                ? 'Preview only — no changes made'
                : `${successCount} installed · ${failedCount} failed`
              : 'Waiting for Windows permission...'}
          </span>
          {pipeline.completed && (
            <button
              onClick={onClosePipeline}
              className="px-4 py-1.5 rounded text-xs pb-btn-positive cursor-pointer"
            >
              Done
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

  const { parentDriver, childDrivers, peerItems } = busRelations;
  const hasBusRelations = Boolean(parentDriver || childDrivers.length > 0 || peerItems.length > 0);

  const categoryLabel = getPlainCategoryLabel(node.category, node.name);

  return (
    <aside className="w-full lg:w-[35%] lg:min-w-[380px] lg:max-w-[520px] shrink-0 bg-[#0B1624] border-t lg:border-t-0 lg:border-l border-sky-500/25 flex flex-col h-full overflow-hidden">
      {/* Inspector Header */}
      <div className="px-5 py-4 bg-[#0A131F] border-b border-sky-500/25 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
            {expertMode ? `${categoryLabel} · ${node.busLane}` : `${categoryLabel} Driver`}
          </span>
          <span
            className={`inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded ${
              node.severity === 'critical'
                ? 'pb-badge-critical'
                : isOutdated
                ? 'pb-badge-warning'
                : 'pb-badge-ok'
            }`}
          >
            {node.severity === 'critical' ? (
              <ShieldAlert className="w-3 h-3 shrink-0" />
            ) : isOutdated ? (
              <AlertTriangle className="w-3 h-3 shrink-0" />
            ) : (
              <CheckCircle2 className="w-3 h-3 shrink-0" />
            )}
            <span>
              {node.severity === 'critical'
                ? 'Security Update'
                : isOutdated
                ? 'Update Available'
                : 'Up to Date'}
            </span>
          </span>
        </div>

        <h2 className="text-base font-bold text-white mt-1.5 leading-snug">
          {node.name}
        </h2>

        <div className="flex items-center justify-between gap-2 mt-1 text-xs text-slate-400">
          <span className="truncate">{node.manufacturer}</span>
          {expertMode && node.location && (
            <span className="text-[11px] text-slate-400 shrink-0">{node.location}</span>
          )}
        </div>

        {/* Raw Windows Hardware ID (shown directly only in Advanced mode) */}
        {expertMode && (
          <div className="mt-2.5 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#070D14] border border-sky-500/20">
            <span className="font-mono text-[11px] text-slate-200 truncate select-all" title={node.hardwareId}>
              {node.hardwareId}
            </span>
            <button
              onClick={handleCopyHwId}
              className="text-slate-400 hover:text-[#38BDF8] transition-colors shrink-0 cursor-pointer"
              title="Copy Hardware ID"
            >
              {copiedHwId ? <Check className="w-3.5 h-3.5 text-teal-300" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          </div>
        )}
      </div>

      {/* Inspector Body */}
      <div className="flex-1 overflow-y-auto p-5 space-y-4">
        {/* High-Visibility Security Advisory Alert Box */}
        {hasCve && (
          <div role="alert" className="p-3.5 rounded-lg pb-alert-critical space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-bold text-red-300">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>Important Security Update</span>
            </div>
            <p className="text-xs text-red-100/90 leading-relaxed">
              This update fixes known security issues
              {expertMode && (
                <>
                  {' '}(
                  <span className="font-mono font-semibold text-white">
                    {node.cveSecurityFixes!.join(', ')}
                  </span>
                  )
                </>
              )}
              . We recommend installing it soon.
            </p>
          </div>
        )}

        {/* Side-by-side Version Comparison Boxes (non-button readouts) */}
        <div className="grid grid-cols-2 gap-3">
          <div className="p-3 rounded-lg bg-[#070D14] border border-slate-700/70 space-y-1">
            <div className="text-[11px] font-medium text-slate-400">
              Installed Version
            </div>
            <div className="font-mono text-sm font-bold text-slate-200 truncate tabular-nums" title={node.installedVersion}>
              {node.installedVersion}
            </div>
            <div className="font-mono text-[10px] text-slate-400 tabular-nums">
              {node.installedDate}
            </div>
          </div>

          <div
            className={`p-3 rounded-lg bg-[#070D14] border space-y-1 ${
              isOutdated ? 'border-slate-600/80' : 'border-teal-500/35'
            }`}
          >
            <div className="text-[11px] font-medium text-slate-400">
              {isOutdated ? 'Available Update' : 'Latest Version'}
            </div>
            <div
              className={`font-mono text-sm font-bold truncate tabular-nums ${
                isOutdated ? 'text-white' : 'text-teal-300'
              }`}
              title={node.latestVersion}
            >
              {node.latestVersion}
            </div>
            <div className="font-mono text-[10px] text-slate-400 tabular-nums">
              {node.latestDate}
            </div>
          </div>
        </div>

        {/* File Safety Summary (expanded specs in Advanced mode) */}
        {expertMode ? (
          <div className="grid grid-cols-2 gap-3 font-mono text-[11px] bg-[#0A131F] border border-slate-700/70 rounded-lg p-3">
            <div className="min-w-0">
              <div className="font-sans text-[11px] text-slate-400">Driver file</div>
              <div className="text-slate-200 font-medium truncate">{node.infFile}</div>
            </div>
            <div className="min-w-0">
              <div className="flex items-center justify-between gap-1 font-sans text-[11px] text-slate-400">
                <span>SHA-256 fingerprint</span>
                <span
                  className={
                    hashIntegrity.state === 'verified'
                      ? 'text-teal-300 font-semibold'
                      : hashIntegrity.state === 'mismatch'
                      ? 'text-red-400 font-semibold'
                      : 'text-amber-300 font-semibold'
                  }
                >
                  {hashIntegrity.state === 'verified'
                    ? 'Verified'
                    : hashIntegrity.state === 'mismatch'
                    ? 'Mismatch'
                    : 'Pending'}
                </span>
              </div>
              <div
                className={`font-medium truncate tabular-nums ${
                  hashIntegrity.state === 'mismatch'
                    ? 'text-red-300'
                    : hashIntegrity.state === 'unavailable'
                    ? 'text-amber-200'
                    : 'text-teal-300'
                }`}
                title={hashIntegrity.actualDigest || 'Checked on download'}
              >
                {hashIntegrity.actualDigest || 'Checked on download'}
              </div>
            </div>
          </div>
        ) : !requiresRiskAck ? (
          <div className="flex items-center justify-between gap-3 bg-[#0A131F] border border-slate-700/70 rounded-lg px-3.5 py-2.5 text-xs">
            <span className="text-slate-400">File safety check</span>
            <span className="font-semibold inline-flex items-center gap-1.5 text-teal-300">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Verified safe</span>
            </span>
          </div>
        ) : null}

        {/* Persistent File Safety Alert & Risk Gate */}
        {requiresRiskAck && (
          <div
            role="alert"
            className={`p-3.5 rounded-lg space-y-2.5 ${
              hashIntegrity.state === 'mismatch' ? 'pb-alert-critical' : 'pb-alert-warning'
            }`}
          >
            <div
              className={`flex items-center justify-between gap-2 text-xs font-bold ${
                hashIntegrity.state === 'mismatch' ? 'text-red-300' : 'text-amber-200'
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
              <span className="text-[11px] font-medium shrink-0">
                {riskAcknowledged ? 'Confirmed' : 'Confirmation needed'}
              </span>
            </div>

            <p className="text-xs text-slate-200/90 leading-relaxed">
              {hashIntegrity.summary}
            </p>

            {expertMode && (hashIntegrity.expectedDigest || hashIntegrity.actualDigest) && (
              <div className="p-2 rounded bg-[#070D14]/80 border border-slate-700/60 font-mono text-[10px] space-y-1 tabular-nums">
                {hashIntegrity.expectedDigest && (
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-slate-400 shrink-0">Expected:</span>
                    <span className="text-slate-200 break-all text-right">
                      {hashIntegrity.expectedDigest}
                    </span>
                  </div>
                )}
                <div className="flex items-start justify-between gap-2">
                  <span className="text-slate-400 shrink-0">Observed:</span>
                  <span
                    className={`break-all text-right ${
                      hashIntegrity.state === 'mismatch' ? 'text-red-300' : 'text-amber-200'
                    }`}
                  >
                    {hashIntegrity.actualDigest || 'Not published before download'}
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
                  className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-[#070D14] accent-amber-400 cursor-pointer shrink-0"
                />
                <span className="text-xs text-slate-200 leading-snug">
                  {hashIntegrity.state === 'mismatch'
                    ? 'I understand this file failed the safety check and accept the risk of continuing.'
                    : 'I understand this driver will be checked during download, and I want to continue.'}
                </span>
              </label>
            )}
          </div>
        )}

        {/* Related Hardware Links */}
        {hasBusRelations && (
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-400 flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5 text-slate-400" />
              <span>Related Hardware</span>
            </div>
            <div className="bg-[#070D14] border border-slate-700/70 rounded-lg p-3 space-y-1.5 text-xs">
              {parentDriver && (
                <button
                  type="button"
                  onClick={() => onSelectDriver(parentDriver.id)}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded pb-btn-secondary text-left cursor-pointer"
                >
                  <span className="text-slate-400 shrink-0">Connected to:</span>
                  <span className="text-slate-200 truncate">{parentDriver.name}</span>
                </button>
              )}
              {childDrivers.map((child) => (
                <button
                  key={child.id}
                  type="button"
                  onClick={() => onSelectDriver(child.id)}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded pb-btn-secondary text-left cursor-pointer"
                >
                  <span className="text-slate-400 shrink-0">Controls:</span>
                  <span className="text-slate-200 truncate">{child.name}</span>
                </button>
              ))}
              {peerItems.map((peer) => (
                <button
                  key={`${peer.driver.id}-${peer.label}`}
                  type="button"
                  onClick={() => onSelectDriver(peer.driver.id)}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded pb-btn-secondary text-left cursor-pointer"
                >
                  <span className="text-teal-300 shrink-0">{peer.label}:</span>
                  <span className="text-slate-200 truncate">{peer.driver.name}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Release Notes */}
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-400">
            {isOutdated ? "What's New in This Update" : 'About This Driver'}
          </div>
          <ul className="space-y-2 bg-[#070D14] border border-slate-700/70 rounded-lg p-3.5">
            {node.releaseNotes.map((note, idx) => (
              <li key={idx} className="flex items-start gap-2 text-xs text-slate-300 leading-relaxed">
                <span className="text-slate-500 font-bold shrink-0">&bull;</span>
                <span>{note}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Advanced Details: SDIO DriverPack & HWID Info */}
        {expertMode && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400" />
                <span>Advanced Details</span>
              </div>
              {isElectron && sdioStatus?.installed && (
                <button
                  type="button"
                  onClick={async () => {
                    setSdioLaunchError(null);
                    const res = await window.electronAPI?.launchSdioExpert();
                    if (res && typeof res === 'object' && !res.success) {
                      setSdioLaunchError(res.error || "Couldn't open the SDIO app.");
                    } else if (res === false) {
                      setSdioLaunchError("Couldn't open the SDIO app.");
                    }
                  }}
                  className="px-2 py-1 rounded pb-btn-secondary text-xs inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>Open SDIO App</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </div>

            {sdioLaunchError && (
              <div role="alert" className="p-2.5 rounded pb-alert-critical text-xs text-red-200">
                {sdioLaunchError}
              </div>
            )}

            <div className="bg-[#070D14] border border-slate-700/70 rounded-lg p-3.5 space-y-3 text-xs">
              {/* Driver Library Setup Prompt if Indexes Aren't Synced Yet */}
              {isElectron && (!sdioStatus?.installed || (sdioStatus.indexCount || 0) === 0) && (
                <div className="p-3 rounded pb-alert-warning space-y-2">
                  <div className="text-xs text-amber-200 font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {sdioStatus?.installed
                        ? 'Extra Driver Library ready — refresh catalogs to check for more updates'
                        : 'Extra Driver Library not set up yet'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-200 leading-relaxed">
                    Download the Extra Driver Library (SDIO) to find newer graphics, audio, and motherboard updates that Windows Update sometimes misses.
                  </p>
                  <button
                    type="button"
                    onClick={onOpenSdioModal}
                    className="px-3 py-1.5 rounded pb-btn-action text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <PackageCheck className="w-3.5 h-3.5" />
                    <span>{sdioStatus?.installed ? 'Refresh Driver Library' : 'Set Up Driver Library'}</span>
                  </button>
                </div>
              )}

              {!isElectron && (
                <div className="p-2 rounded bg-[#0A131F] border border-slate-700/60 text-[11px] text-slate-400">
                  The Extra Driver Library runs inside the PatchBay Windows desktop app.
                </div>
              )}

              {/* Source & Signature */}
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <div className="text-[11px] text-slate-500">Update Source</div>
                  <div className="text-slate-200 font-semibold truncate">
                    {node.installSource === 'sdio_pack'
                      ? 'Extra Driver Library'
                      : node.installSource === 'windows_update'
                      ? 'Windows Update'
                      : node.installSource === 'ms_catalog'
                      ? 'Microsoft Catalog'
                      : 'Installed on PC'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Signature</div>
                  <div className="font-mono text-[11px] text-slate-200 truncate">
                    {node.sdioExpert?.scoreHex || (node.whqlCertified ? 'Microsoft Signed' : 'Unsigned')}
                    {node.sdioExpert?.signature ? ` · ${node.sdioExpert.signature}` : ''}
                  </div>
                </div>
                {node.sdioExpert?.deviceStatus && (
                  <div className="col-span-2">
                    <div className="text-[11px] text-slate-500">Device Status</div>
                    <div className="font-mono text-[11px] text-slate-300 truncate">{node.sdioExpert.deviceStatus}</div>
                  </div>
                )}
                {node.sdioExpert?.installedInfFull && (
                  <div className="col-span-2">
                    <div className="text-[11px] text-slate-500">Installed Driver Section</div>
                    <div className="font-mono text-[10px] text-slate-300 break-all">{node.sdioExpert.installedInfFull}</div>
                  </div>
                )}
              </div>

              {/* Hardware IDs & Compatible IDs */}
              {((node.sdioExpert?.allHardwareIds && node.sdioExpert.allHardwareIds.length > 0) ||
                node.hardwareId) && (
                <div className="pt-2 border-t border-sky-500/15 space-y-1">
                  <div className="text-[11px] text-slate-500">Hardware IDs</div>
                  <div className="max-h-24 overflow-y-auto space-y-0.5 font-mono text-[10px] text-slate-300">
                    {(node.sdioExpert?.allHardwareIds?.length
                      ? node.sdioExpert.allHardwareIds
                      : [node.hardwareId]
                    ).map((hid, idx) => (
                      <div key={`hid-${idx}`} className="truncate select-all" title={hid}>
                        <span className="text-slate-400 mr-1">HW:</span>
                        {hid}
                      </div>
                    ))}
                    {(node.sdioExpert?.compatibleIds || []).slice(0, 4).map((cid, idx) => (
                      <div key={`cid-${idx}`} className="truncate text-slate-400 select-all" title={cid}>
                        <span className="text-slate-500 mr-1">Compat:</span>
                        {cid}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Driver Library Candidates */}
              {node.sdioExpert && node.sdioExpert.candidates.length > 0 ? (
                <div className="pt-2 border-t border-sky-500/15 space-y-1.5">
                  <div className="text-[11px] text-slate-500">
                    Driver Library Matches ({node.sdioExpert.candidates.length})
                  </div>
                  <div className="space-y-1.5 max-h-36 overflow-y-auto font-mono">
                    {node.sdioExpert.candidates.map((c, idx) => (
                      <div
                        key={`${c.packName}-${c.infName}-${idx}`}
                        className="p-2 rounded bg-[#0A131F] border border-sky-500/15 space-y-0.5 text-[10px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-white font-semibold truncate">{c.packName}</span>
                          <span
                            className={`font-sans text-[11px] shrink-0 font-semibold ${
                              c.verCmp > 0
                                ? 'text-amber-300'
                                : c.verCmp === 0
                                ? 'text-teal-300'
                                : 'text-slate-400'
                            }`}
                          >
                            {c.verCmp > 0 ? 'Newer' : c.verCmp === 0 ? 'Current' : 'Older'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-slate-300">
                          <span>v{c.version} · {c.date}</span>
                          <span className="font-sans text-slate-400">
                            {c.packCached ? 'Downloaded' : 'Online'}
                          </span>
                        </div>
                        <div className="text-slate-400 truncate" title={c.infPath}>
                          File: {c.infPath} {c.catalogFile ? `· ${c.catalogFile}` : ''}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                sdioScanRan && (
                  <div className="pt-2 border-t border-sky-500/15 text-xs text-slate-500">
                    No alternate matches found in the Extra Driver Library.
                  </div>
                )
              )}
            </div>
          </div>
        )}

        {/* Official Download Links */}
        <div className="space-y-1.5">
          <div className="text-xs font-semibold text-slate-400">
            Official Download Links
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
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
              className="px-3 py-2 rounded pb-btn-secondary flex items-center justify-between gap-2"
            >
              <span className="truncate">Manufacturer Website</span>
              <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />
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
              className="px-3 py-2 rounded pb-btn-secondary flex items-center justify-between gap-2"
            >
              <span className="truncate">Microsoft Catalog</span>
              <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            </a>
          </div>
        </div>
      </div>

      {/* Inspector Footer Metadata & Actions */}
      <div className="px-5 py-4 bg-[#0A131F] border-t border-sky-500/25 space-y-3 shrink-0">
        <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
          <span>
            Download size: <strong className="font-mono text-slate-200">{node.fileSize}</strong>
          </span>
          {hashIntegrity.state === 'verified' ? (
            <span className="inline-flex items-center gap-1 text-teal-300 font-semibold">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Verified &amp; Signed</span>
            </span>
          ) : hashIntegrity.state === 'mismatch' ? (
            <span className="inline-flex items-center gap-1 text-red-400 font-semibold">
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>Safety Check Failed</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-amber-300 font-semibold">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>Verified on Download</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handlePatchClick}
            disabled={!isOutdated}
            className={`flex-1 h-9 px-3 rounded text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap ${
              isPatchBlockedByHash
                ? hashIntegrity.state === 'mismatch'
                  ? 'pb-btn-danger-outline'
                  : 'pb-btn-caution-outline'
                : 'pb-btn-positive'
            }`}
          >
            {isPatchBlockedByHash &&
              (hashIntegrity.state === 'mismatch' ? (
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              ))}
            <span>
              {!isOutdated
                ? 'Driver Up to Date'
                : isPatchBlockedByHash
                ? hashIntegrity.state === 'mismatch'
                  ? 'Review Safety Warning'
                  : 'Review Notice & Update'
                : 'Update Driver'}
            </span>
          </button>

          {isElectron && (
            <button
              onClick={onInstallLocalInf}
              title="Install a driver setup file (.inf) you already downloaded"
              className="h-9 px-3 rounded text-xs pb-btn-secondary inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <HardDriveDownload className="w-3.5 h-3.5 text-slate-300" />
              <span>Install File</span>
            </button>
          )}

          <button
            onClick={onOpenRollbackModal}
            className="h-9 px-3 rounded text-xs pb-btn-secondary inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5 text-slate-300" />
            <span>Undo / Restore</span>
          </button>
        </div>
      </div>

      {/* Blocking File Safety Risk Acknowledgment Modal */}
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
                  <ShieldAlert className="w-5 h-5 text-red-400 shrink-0" />
                ) : (
                  <AlertTriangle className="w-5 h-5 text-amber-300 shrink-0" />
                )}
                <div className="min-w-0">
                  <div
                    className={`text-xs font-semibold ${
                      hashIntegrity.state === 'mismatch' ? 'text-red-300' : 'text-amber-200'
                    }`}
                  >
                    {hashIntegrity.state === 'mismatch'
                      ? 'File Safety Check Failed'
                      : 'File Verification Notice'}
                  </div>
                  <h3
                    id="integrity-warning-modal-title"
                    className="text-sm font-bold text-white truncate"
                  >
                    {hashIntegrity.state === 'mismatch'
                      ? 'File May Be Damaged or Altered'
                      : hashIntegrity.title}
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

              <div className="p-3 rounded-lg bg-[#070D14] border border-slate-700/70 text-xs space-y-1.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400">Driver</span>
                  <span className="text-white font-semibold truncate">{node.name}</span>
                </div>
                <details className="pt-1 border-t border-slate-700/60">
                  <summary className="text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer select-none">
                    Show technical fingerprint (SHA-256)
                  </summary>
                  <div className="mt-2 font-mono text-[10px] space-y-1.5 tabular-nums">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-slate-400">Setup file</span>
                      <span className="text-slate-200 truncate">{node.infFile}</span>
                    </div>
                    {hashIntegrity.expectedDigest && (
                      <div>
                        <div className="text-slate-400">Expected SHA-256</div>
                        <div className="text-slate-200 break-all">
                          {hashIntegrity.expectedDigest}
                        </div>
                      </div>
                    )}
                    <div>
                      <div className="text-slate-400">Observed SHA-256</div>
                      <div
                        className={`break-all ${
                          hashIntegrity.state === 'mismatch' ? 'text-red-300' : 'text-amber-200'
                        }`}
                      >
                        {hashIntegrity.actualDigest || 'Not published before download'}
                      </div>
                    </div>
                  </div>
                </details>
              </div>

              <label
                className={`flex items-start gap-2.5 p-3 rounded-lg cursor-pointer select-none ${
                  hashIntegrity.state === 'mismatch' ? 'pb-alert-critical' : 'pb-alert-warning'
                }`}
              >
                <input
                  type="checkbox"
                  checked={modalCheckboxChecked}
                  onChange={(e) => setModalCheckboxChecked(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-[#070D14] accent-amber-400 cursor-pointer shrink-0"
                />
                <span className="text-xs text-slate-100 leading-relaxed">
                  {hashIntegrity.state === 'mismatch'
                    ? 'I understand that installing a damaged or altered driver could cause Windows to crash or fail to start, and I want to continue anyway.'
                    : 'I understand that this file will be checked after it downloads, and I want to continue with this update.'}
                </span>
              </label>
            </div>

            <div className="px-5 py-3.5 bg-[#0A131F] border-t border-sky-500/20 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setShowRiskModal(false)}
                className="h-9 px-4 rounded text-xs pb-btn-secondary cursor-pointer whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!modalCheckboxChecked}
                onClick={handleConfirmRiskModal}
                className={`h-9 px-4 rounded text-xs whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5 ${
                  hashIntegrity.state === 'mismatch' ? 'pb-btn-danger' : 'pb-btn-caution'
                }`}
              >
                {hashIntegrity.state === 'mismatch' ? (
                  <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>
                  {hashIntegrity.state === 'mismatch'
                    ? 'Install Anyway (Not Recommended)'
                    : 'Continue & Update'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
