/**
 * @fileoverview Stateful hook encapsulating Section 1 (Driver Updates) discovery,
 * SDIO index auto-sync, staging, and elevated installation pipeline orchestration.
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { DriverItem, SystemSpecs } from '../types/driver';
import {
  detectBrowserHardware,
  getInitialDrivers,
  parsePowerShellDriverExport,
  resolveDriverInstallTarget,
} from '../services/hardwareScanner';
import {
  ExecutionPipelineState,
  ExecutionNodeProgress,
} from '../components/NodeInspectorDrawer';
import { checkLocalAgent, runLiveAgentScan } from '../services/localAgent';
import { PatchProgressEvent, InstallTargetSpec } from '../types/electron';

const STORAGE_SPECS_KEY = 'patchbay_specs_v3';
const STORAGE_DRIVERS_KEY = 'patchbay_drivers_v5';

export const INITIAL_PIPELINE: ExecutionPipelineState = {
  active: false,
  completed: false,
  step1Restore: 'pending',
  step2Catalog: 'pending',
  stepSha256: 'pending',
  step3Pnputil: 'pending',
  nodes: [],
  logs: [],
};

/** Fallback placeholder shown in the inspector while the initial WMI scan is running. */
export const SCANNING_PLACEHOLDER_NODE: DriverItem = {
  id: 'placeholder',
  name: 'Scanning your PC...',
  busLane: 'Scanning',
  category: 'system',
  manufacturer: 'Windows',
  hardwareId: 'Scanning hardware...',
  infFile: 'pending.inf',
  sha256: '—',
  installedVersion: '—',
  shortInstalledVersion: '—',
  installedDate: '—',
  latestVersion: '—',
  shortLatestVersion: '—',
  latestDate: '—',
  severity: 'up_to_date',
  staged: false,
  whqlCertified: true,
  fileSize: '—',
  releaseType: 'WHQL Certified',
  releaseNotes: ['Checking your installed drivers and looking for available updates...'],
  downloadUrl: '',
  microsoftCatalogUrl: '',
};

export interface DriverUpdatesModalState {
  open: boolean;
  tab: 'rollback' | 'wmi' | 'sdio';
}

export function useDriverUpdates() {
  const isElectron = typeof window !== 'undefined' && !!window.electronAPI?.isElectron;
  const allowBrowserPreview = !__ELECTRON_BUILD__ && !isElectron;

  const [specs, setSpecs] = useState<SystemSpecs>(() => {
    if (!allowBrowserPreview) {
      return {
        osName: 'Windows',
        osBuild: isElectron ? 'Detecting Windows...' : 'Windows (Desktop bridge unavailable)',
        cpuName: isElectron ? 'Detecting processor...' : 'Desktop bridge unavailable',
        cpuCores: 0,
        busClockMhz: '—',
        systemMemory: '—',
        gpuName: '—',
        motherboard: isElectron ? 'Detecting motherboard...' : '—',
        biosVersion: '—',
        lastScanDate: '—',
        hardwareProbedViaBrowser: false,
        wuaStatus: isElectron ? 'ok' : 'unavailable',
        catalogStatus: isElectron ? undefined : 'unavailable',
        wuaError: isElectron
          ? undefined
          : 'Desktop bridge unavailable. Restart the PatchBay Windows app to scan your PC.',
      };
    }

    try {
      const saved = localStorage.getItem(STORAGE_SPECS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.osBuild && parsed.busClockMhz) return parsed;
      }
    } catch {
      // Ignore corrupt/restricted localStorage entries.
    }
    const probed = detectBrowserHardware();
    return {
      osName: probed.osName || 'Windows 11 Pro 64-bit',
      osBuild: probed.osBuild || 'Windows 11 Build 22631',
      cpuName: probed.cpuName || 'AMD Ryzen 7 7800X3D (16 threads)',
      cpuCores: probed.cpuCores || 16,
      busClockMhz: probed.busClockMhz || '100.0 MHz',
      systemMemory: probed.systemMemory || '32 GB RAM',
      gpuName: probed.gpuName || 'NVIDIA GeForce RTX 3060',
      motherboard: probed.motherboard || 'AM5 X670E Motherboard',
      biosVersion: probed.biosVersion || 'BIOS 1.2.0.2',
      lastScanDate: probed.lastScanDate || '00:00:00',
      hardwareProbedViaBrowser: true,
      wuaStatus: 'preview',
    };
  });

  const [drivers, setDrivers] = useState<DriverItem[]>(() => {
    if (!allowBrowserPreview) {
      return [];
    }
    try {
      const saved = localStorage.getItem(STORAGE_DRIVERS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0 && parsed[0].busLane) return parsed;
      }
    } catch {
      // Ignore storage errors in web preview.
    }
    return getInitialDrivers(specs.gpuName);
  });

  const [selectedNodeId, setSelectedNodeId] = useState<string>(() => drivers[0]?.id || '');
  const [showUpToDate, setShowUpToDate] = useState(false);
  const [expertMode, setExpertMode] = useState(false);
  const [autoRestoreArmed, setAutoRestoreArmed] = useState(true);
  const [isScanning, setIsScanning] = useState(isElectron);
  const [isCheckingSdio, setIsCheckingSdio] = useState(isElectron);
  const [pipeline, setPipeline] = useState<ExecutionPipelineState>(INITIAL_PIPELINE);
  const [modalState, setModalState] = useState<DriverUpdatesModalState>({
    open: false,
    tab: 'rollback',
  });
  // Stable reference for cross-section consumers (PC Health & Installed Apps):
  // only updated on real scans/imports, never on staging checkbox toggles.
  const [correlationDrivers, setCorrelationDrivers] = useState<DriverItem[]>(() => drivers);
  const rescanTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (rescanTimerRef.current !== null) {
        window.clearTimeout(rescanTimerRef.current);
      }
    };
  }, []);

  // Persist hardware topology locally only in browser preview mode.
  useEffect(() => {
    if (!allowBrowserPreview) return;
    try {
      localStorage.setItem(STORAGE_SPECS_KEY, JSON.stringify(specs));
      localStorage.setItem(STORAGE_DRIVERS_KEY, JSON.stringify(drivers));
    } catch {
      // Ignore storage quota errors.
    }
  }, [specs, drivers, allowBrowserPreview]);

  // Always resolve `selectedNode` to an active driver entry when available.
  const selectedNode = useMemo(
    () => drivers.find((d) => d.id === selectedNodeId) || drivers[0],
    [drivers, selectedNodeId]
  );

  /**
   * Invokes the Electron main process `scan-pc-drivers` IPC handler to enumerate
   * local WMI drivers and cross-check WUA, MS Update Catalog, and SDIO indexes.
   */
  const runNativeElectronScan = useCallback(async () => {
    if (!window.electronAPI?.isElectron) return false;
    setIsScanning(true);
    try {
      const data = await window.electronAPI.scanPcDrivers();
      const parsedDrivers = parsePowerShellDriverExport(
        Array.isArray(data.drivers) ? data.drivers : [],
        Array.isArray(data.pendingUpdates) ? data.pendingUpdates : [],
        Array.isArray(data.catalogMatches) ? data.catalogMatches : [],
        data.sdioMatchesByDeviceKey || {},
        data.sdioExpertByDeviceKey || {}
      );
      setDrivers(parsedDrivers);
      setCorrelationDrivers(parsedDrivers);
      setSelectedNodeId((prev) =>
        parsedDrivers.some((d) => d.id === prev) ? prev : parsedDrivers[0]?.id || ''
      );
      if (data.sdioStatus) {
        setExpertMode(data.sdioStatus.expertMode);
      }
      setSpecs((prev) => ({
        ...prev,
        osName: data.os || 'Windows',
        osBuild: data.os || 'Windows',
        cpuName: data.cpu || 'Unknown Processor',
        systemMemory: data.memoryGb ? `${data.memoryGb} GB RAM` : 'Unknown RAM',
        gpuName: data.gpu || 'Unknown Graphics Adapter',
        motherboard: data.motherboard || 'Unknown Motherboard',
        biosVersion: data.bios || 'Unknown BIOS',
        lastScanDate: new Date().toLocaleTimeString('en-US', { hour12: false }),
        hardwareProbedViaBrowser: false,
        importedCustomFile: `Windows Scan (${data.hostname || 'This PC'})`,
        wuaStatus: data.wuaStatus || 'ok',
        wuaError: data.wuaError || undefined,
        catalogStatus: data.catalogStatus || 'ok',
        catalogCheckedCount: data.catalogCheckedCount || 0,
        sdioStatus: data.sdioStatus,
        sdioScanRan: Boolean(data.sdioScanRan),
        sdioMatchedCount: data.sdioMatchedCount || 0,
        sdioUpdateCount: data.sdioUpdateCount || 0,
      }));
      return parsedDrivers.length > 0;
    } catch (err) {
      setSpecs((prev) => ({
        ...prev,
        osBuild: prev.osBuild === 'Detecting Windows...' ? 'Windows' : prev.osBuild,
        cpuName: prev.cpuName === 'Detecting processor...' ? 'Hardware scan failed' : prev.cpuName,
        motherboard:
          prev.motherboard === 'Detecting motherboard...' ? 'Unable to read motherboard info' : prev.motherboard,
        hardwareProbedViaBrowser: false,
        wuaStatus: 'unavailable',
        catalogStatus: 'unavailable',
        wuaError: err instanceof Error ? err.message : "Couldn't complete the driver scan.",
      }));
      return false;
    } finally {
      setIsScanning(false);
    }
  }, []);

  /**
   * Checks for new SDIO DriverPack indexes via HTTPS WebSeed in the background,
   * triggering a fresh scan only if newer index files were downloaded.
   */
  const runAutoSdioCheck = useCallback(async () => {
    if (!window.electronAPI?.isElectron || !window.electronAPI?.autoCheckSdio) return;
    setIsCheckingSdio(true);
    try {
      const sdioRes = await window.electronAPI.autoCheckSdio();
      if (sdioRes.status) {
        setSpecs((prev) => ({
          ...prev,
          sdioStatus: sdioRes.status,
        }));
      }
      if (sdioRes.success && sdioRes.newPacksFound) {
        await runNativeElectronScan();
      }
    } catch {
      // Non-fatal if offline or upstream mirror is unreachable.
    } finally {
      setIsCheckingSdio(false);
    }
  }, [runNativeElectronScan]);

  // On Electron startup: scan hardware immediately, then auto-sync SDIO indexes.
  useEffect(() => {
    if (!isElectron) return;
    let cancelled = false;
    (async () => {
      await runNativeElectronScan();
      if (!cancelled) {
        await runAutoSdioCheck();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isElectron, runNativeElectronScan, runAutoSdioCheck]);

  const handleRescanBus = async () => {
    if (isElectron) {
      await runNativeElectronScan();
      await runAutoSdioCheck();
      return;
    }

    if (__ELECTRON_BUILD__) {
      setSpecs((prev) => ({
        ...prev,
        wuaStatus: 'unavailable',
        catalogStatus: 'unavailable',
        wuaError: 'Desktop bridge unavailable. Restart the PatchBay Windows app to scan your PC.',
      }));
      return;
    }

    setIsScanning(true);
    const health = await checkLocalAgent();
    if (health.connected) {
      try {
        const res = await runLiveAgentScan();
        if (res.drivers.length > 0) {
          setDrivers(res.drivers);
          setCorrelationDrivers(res.drivers);
          setSelectedNodeId(res.drivers[0].id);
          setSpecs((prev) => ({ ...prev, ...res.specs }));
          setIsScanning(false);
          return;
        }
      } catch {
        // Fall back to browser hardware probe when local agent scan fails.
      }
    }

    if (rescanTimerRef.current !== null) {
      window.clearTimeout(rescanTimerRef.current);
    }
    rescanTimerRef.current = window.setTimeout(() => {
      rescanTimerRef.current = null;
      const probed = detectBrowserHardware();
      setSpecs((prev) => ({ ...prev, ...probed }));
      setIsScanning(false);
    }, 650);
  };

  const handleToggleStage = (id: string) => {
    setDrivers((prev) =>
      prev.map((d) => (d.id === id ? { ...d, staged: !d.staged } : d))
    );
  };

  /**
   * Executes the multi-phase elevated driver installation pipeline for one or more
   * selected driver nodes and streams live step/node progress into the console drawer.
   */
  const startExecutionPipeline = async (targetNodes: DriverItem[]) => {
    if (targetNodes.length === 0) return;

    const resolvedPairs = targetNodes.map((node) => ({
      node,
      target: resolveDriverInstallTarget(node),
    }));

    const queue: ExecutionNodeProgress[] = resolvedPairs.map(({ node, target }) => ({
      id: node.id,
      name: node.name,
      busLane: node.busLane,
      infFile: node.infFile,
      wuaUpdateId: target?.updateId,
      status: 'pending',
      downloadUrl: node.downloadUrl,
      wingetCommand: node.wingetCommand,
    }));

    // Honest Browser Sandbox check: never simulate driver patching in a web browser.
    if (!isElectron || !window.electronAPI?.installWindowsDrivers) {
      setPipeline({
        active: true,
        completed: true,
        isPreviewBlocked: true,
        step1Restore: 'skipped',
        step2Catalog: 'failed',
        stepSha256: 'skipped',
        step3Pnputil: 'failed',
        nodes: queue.map((n) => ({
          ...n,
          status: 'failed',
          errorMessage: 'Requires the PatchBay Windows desktop app',
        })),
        logs: [
          'Web preview mode detected.',
          "Web browsers can't install Windows drivers or create restore points.",
          'Download and open the PatchBay Windows app to install driver updates on your PC.',
        ],
        error:
          "Driver updates can't be installed from a web browser. Open the PatchBay Windows app to install updates safely with Windows administrator permission.",
      });
      return;
    }

    const installTargets: InstallTargetSpec[] = resolvedPairs
      .map((pair) => pair.target)
      .filter((t): t is InstallTargetSpec => t !== null);

    if (installTargets.length === 0) {
      setPipeline({
        active: true,
        completed: true,
        step1Restore: 'skipped',
        step2Catalog: 'failed',
        stepSha256: 'skipped',
        step3Pnputil: 'failed',
        nodes: queue.map((n) => ({
          ...n,
          status: 'failed',
          errorMessage: 'No automatic download available — use Manufacturer Website or Install from File',
        })),
        logs: [
          'No automatic download source was found for the selected driver(s).',
          'Visit the Manufacturer Website to download the installer, or use "Install from File" if you already downloaded a driver.',
        ],
        error:
          'No automatic download was found for the selected driver(s). Try the Manufacturer Website link instead.',
      });
      return;
    }

    setPipeline({
      active: true,
      completed: false,
      step1Restore: autoRestoreArmed ? 'running' : 'skipped',
      step2Catalog: 'pending',
      stepSha256: 'pending',
      step3Pnputil: 'pending',
      nodes: queue,
      logs: ['Asking Windows for permission — click Yes on the Windows prompt to continue...'],
    });

    const unsubscribe = window.electronAPI.onPatchProgress((evt: PatchProgressEvent) => {
      setPipeline((prev) => {
        const nextLogs = evt.message ? [...prev.logs.slice(-299), evt.message] : prev.logs;
        let step1Restore = prev.step1Restore;
        let step2Catalog = prev.step2Catalog;
        let stepSha256 = prev.stepSha256;
        let step3Pnputil = prev.step3Pnputil;
        let nodes = prev.nodes;

        if (evt.type === 'step' && evt.status) {
          if (evt.target === 'RESTORE') {
            step1Restore = evt.status as ExecutionPipelineState['step1Restore'];
          } else if (evt.target === 'CATALOG') {
            step2Catalog = evt.status as ExecutionPipelineState['step2Catalog'];
          } else if (evt.target === 'SHA256') {
            stepSha256 = evt.status as ExecutionPipelineState['stepSha256'];
          } else if (evt.target === 'PNPUTIL') {
            step3Pnputil = evt.status as ExecutionPipelineState['step3Pnputil'];
          }
        } else if (evt.type === 'node' && evt.target && evt.status) {
          nodes = prev.nodes.map((n) =>
            n.wuaUpdateId === evt.target
              ? {
                  ...n,
                  status: evt.status as ExecutionNodeProgress['status'],
                  errorMessage: evt.status === 'failed' ? evt.message : n.errorMessage,
                }
              : n
          );
        }

        return {
          ...prev,
          step1Restore,
          step2Catalog,
          stepSha256,
          step3Pnputil,
          nodes,
          logs: nextLogs,
        };
      });
    });

    try {
      const result = await window.electronAPI.installWindowsDrivers({
        targets: installTargets,
        createRestorePoint: autoRestoreArmed,
      });

      unsubscribe();

      const outcomeByUpdateId = new Map(
        (result.results || []).map((r) => [r.updateId, r])
      );
      const anyShaOutcomes = (result.results || []).some((r) => Boolean(r.sha256));
      const anyShaFailure = (result.results || []).some(
        (r) => r.status === 'failed' && /sha-256|hashmismatch/i.test(r.message)
      );

      setPipeline((prev) => ({
        ...prev,
        completed: true,
        step1Restore:
          result.restorePointStatus === 'created' || result.restorePointStatus === 'recent_exists'
            ? 'done'
            : result.restorePointStatus === 'failed' || result.canceledByUser
            ? 'failed'
            : prev.step1Restore === 'running'
            ? 'skipped'
            : prev.step1Restore,
        step2Catalog:
          result.results.length > 0
            ? 'done'
            : result.canceledByUser || !result.success
            ? 'failed'
            : prev.step2Catalog,
        stepSha256:
          prev.stepSha256 === 'done' || prev.stepSha256 === 'failed'
            ? prev.stepSha256
            : anyShaFailure
            ? 'failed'
            : anyShaOutcomes
            ? 'done'
            : result.canceledByUser
            ? 'failed'
            : 'skipped',
        step3Pnputil:
          result.success
            ? 'done'
            : result.results.some((r) => r.status !== 'failed')
            ? 'done'
            : 'failed',
        rebootRequired: result.rebootRequired,
        error: result.error || undefined,
        nodes: prev.nodes.map((n) => {
          const outcome = n.wuaUpdateId ? outcomeByUpdateId.get(n.wuaUpdateId) : undefined;
          if (!outcome) {
            return {
              ...n,
              status: 'failed',
              errorMessage: result.canceledByUser
                ? 'Permission canceled'
                : result.error || 'Did not run',
            };
          }
          return {
            ...n,
            status: outcome.status,
            sha256: outcome.sha256 || n.sha256,
            errorMessage: outcome.status === 'failed' ? outcome.message : undefined,
          };
        }),
        logs:
          result.logs && result.logs.length > 0
            ? [...prev.logs.slice(0, 1), ...result.logs]
            : [...prev.logs, result.error || 'Operation finished.'],
      }));

      // Persist observed SHA-256 verification / mismatch status onto driver entries.
      const hashOverrideByUpdateId = new Map<
        string,
        { hashStatus: 'verified' | 'mismatch'; sha256?: string; reason?: string }
      >();
      (result.results || []).forEach((r) => {
        const isHashErr =
          r.status === 'failed' &&
          /sha-256|mismatch|hashmismatch|corrupted|magic header/i.test(r.message || '');
        if (isHashErr) {
          hashOverrideByUpdateId.set(r.updateId, {
            hashStatus: 'mismatch',
            sha256: r.sha256,
            reason: r.message,
          });
        } else if ((r.status === 'done' || r.status === 'reboot_required') && r.sha256) {
          hashOverrideByUpdateId.set(r.updateId, {
            hashStatus: 'verified',
            sha256: r.sha256,
          });
        }
      });

      const applyHashOverrides = (list: DriverItem[]) =>
        list.map((d) => {
          const matchKey = resolveDriverInstallTarget(d)?.updateId || '';
          const ov = matchKey ? hashOverrideByUpdateId.get(matchKey) : undefined;
          if (!ov) return d;
          return {
            ...d,
            sha256: ov.sha256 || d.sha256,
            hashStatus: ov.hashStatus,
            hashWarningReason: ov.reason,
          };
        });

      if (hashOverrideByUpdateId.size > 0) {
        setDrivers((prev) => applyHashOverrides(prev));
      }

      if (result.results.some((r) => r.status === 'done' || r.status === 'reboot_required')) {
        await runNativeElectronScan();
        if (hashOverrideByUpdateId.size > 0) {
          setDrivers((prev) => applyHashOverrides(prev));
        }
      }
    } catch (err) {
      unsubscribe();
      const msg = err instanceof Error ? err.message : "Driver installation couldn't finish.";
      setPipeline((prev) => ({
        ...prev,
        completed: true,
        stepSha256: prev.stepSha256 === 'running' ? 'failed' : prev.stepSha256,
        step3Pnputil: 'failed',
        error: msg,
        nodes: prev.nodes.map((n) => ({ ...n, status: 'failed', errorMessage: msg })),
        logs: [...prev.logs, msg],
      }));
    }
  };

  /** Opens a native file dialog to install an extracted `.inf` via elevated `pnputil.exe`. */
  const handleInstallLocalInf = async () => {
    if (!isElectron || !window.electronAPI?.installLocalInf) return;
    const res = await window.electronAPI.installLocalInf({
      createRestorePoint: autoRestoreArmed,
    });
    if (res.canceledByUser && !res.infPath) {
      return;
    }

    const fileName = res.infPath ? res.infPath.split(/[/\\]/).pop() || 'driver.inf' : 'driver.inf';
    const shaFailed = Boolean(res.error && /sha-256|digital signature|unsigned/i.test(res.error));
    setPipeline({
      active: true,
      completed: true,
      step1Restore: autoRestoreArmed && res.success ? 'done' : 'skipped',
      step2Catalog: 'done',
      stepSha256: res.canceledByUser ? 'failed' : shaFailed ? 'failed' : res.sha256 ? 'done' : 'skipped',
      step3Pnputil: res.success ? 'done' : 'failed',
      error: res.error,
      nodes: [
        {
          id: `inf-${Date.now()}`,
          name: fileName,
          busLane: 'Local Driver File',
          infFile: fileName,
          status: res.success ? 'done' : 'failed',
          downloadUrl: '',
          sha256: res.sha256,
          errorMessage: res.error,
        },
      ],
      logs: [
        `Selected file: ${res.infPath || fileName}`,
        ...(res.sha256 ? [`Verified file fingerprint (SHA-256): ${res.sha256}`] : []),
        res.output || res.error || 'Done.',
      ],
    });

    if (res.success) {
      await runNativeElectronScan();
    }
  };

  const outdatedNodes = useMemo(
    () => drivers.filter((d) => d.severity !== 'up_to_date'),
    [drivers]
  );

  const stagedNodes = useMemo(
    () => outdatedNodes.filter((d) => d.staged),
    [outdatedNodes]
  );

  /**
   * Batch-patches staged drivers while refusing to silently execute any driver
   * previously flagged with a cryptographic SHA-256 mismatch.
   */
  const handlePatchAll = () => {
    const safeStaged = stagedNodes.filter((d) => d.hashStatus !== 'mismatch');
    if (safeStaged.length === 0 && stagedNodes.length > 0) {
      setSelectedNodeId(stagedNodes[0].id);
      setPipeline({
        active: true,
        completed: true,
        step1Restore: 'skipped',
        step2Catalog: 'failed',
        stepSha256: 'failed',
        step3Pnputil: 'failed',
        nodes: stagedNodes.map((n) => ({
          id: n.id,
          name: n.name,
          busLane: n.busLane,
          infFile: n.infFile,
          status: 'failed',
          downloadUrl: n.downloadUrl,
          errorMessage: 'Paused: file safety check failed — review this driver individually in Driver Details.',
        })),
        logs: [
          'Update paused: one or more selected drivers failed a previous file safety check.',
          'Open each flagged driver individually to review the warning before continuing.',
        ],
        error:
          'Update paused because the selected driver(s) failed a file safety check. Open each driver to review the warning.',
      });
      return;
    }
    startExecutionPipeline(safeStaged);
  };

  const handlePatchSingle = (nodeId: string) => {
    const target = drivers.find((d) => d.id === nodeId);
    if (target && target.severity !== 'up_to_date') {
      startExecutionPipeline([target]);
    }
  };

  const handleImportWmiDrivers = (imported: DriverItem[], sourceLabel: string) => {
    setDrivers(imported);
    setCorrelationDrivers(imported);
    setSelectedNodeId(imported[0]?.id || '');
    setSpecs((prev) => ({
      ...prev,
      importedCustomFile: sourceLabel,
      lastScanDate: new Date().toLocaleTimeString('en-US', { hour12: false }),
    }));
  };

  const isExecuting = pipeline.active && !pipeline.completed;

  const keepVisibleIds = useMemo(
    () => new Set(pipeline.active ? pipeline.nodes.map((n) => n.id) : []),
    [pipeline.active, pipeline.nodes]
  );

  const handleToggleShowUpToDate = (show: boolean) => {
    setShowUpToDate(show);
    if (!show && selectedNode && selectedNode.severity === 'up_to_date' && !keepVisibleIds.has(selectedNode.id)) {
      const firstOutdated = outdatedNodes[0];
      if (firstOutdated) {
        setSelectedNodeId(firstOutdated.id);
      }
    }
  };

  const handleSelectLinkedDriver = (targetId: string) => {
    const target = drivers.find((d) => d.id === targetId);
    if (!target) return;
    if (target.severity === 'up_to_date' && !showUpToDate) {
      setShowUpToDate(true);
    }
    setSelectedNodeId(targetId);
  };

  const handleToggleExpertMode = async () => {
    const next = !expertMode;
    setExpertMode(next);
    if (isElectron && window.electronAPI?.setSdioExpertMode) {
      const updated = await window.electronAPI.setSdioExpertMode(next);
      setSpecs((prev) => ({ ...prev, sdioStatus: updated }));
    }
  };

  const handleSelectNode = (id: string) => {
    if (!isExecuting) {
      setSelectedNodeId(id);
      if (pipeline.completed) {
        setPipeline(INITIAL_PIPELINE);
      }
    }
  };

  const handleClosePipeline = () => setPipeline(INITIAL_PIPELINE);

  return {
    isElectron,
    specs,
    drivers,
    correlationDrivers,
    selectedNode,
    outdatedNodes,
    stagedNodes,
    showUpToDate,
    expertMode,
    autoRestoreArmed,
    isScanning,
    isCheckingSdio,
    isExecuting,
    pipeline,
    keepVisibleIds,
    modalState,
    setModalState,
    setAutoRestoreArmed,
    runNativeElectronScan,
    handleRescanBus,
    handleToggleStage,
    handlePatchAll,
    handlePatchSingle,
    handleInstallLocalInf,
    handleImportWmiDrivers,
    handleToggleShowUpToDate,
    handleSelectLinkedDriver,
    handleToggleExpertMode,
    handleSelectNode,
    handleClosePipeline,
  };
}
