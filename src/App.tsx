import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { DriverItem, SystemSpecs } from './types/driver';
import {
  detectBrowserHardware,
  getInitialDrivers,
  parsePowerShellDriverExport,
} from './services/hardwareScanner';
import { TopTelemetryBar } from './components/TopTelemetryBar';
import { TopologyCanvas } from './components/TopologyCanvas';
import {
  NodeInspectorDrawer,
  ExecutionPipelineState,
  ExecutionNodeProgress,
} from './components/NodeInspectorDrawer';
import { RollbackAndWmiModal } from './components/RollbackAndWmiModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { checkLocalAgent, runLiveAgentScan } from './services/localAgent';
import { PatchProgressEvent, InstallTargetSpec } from './types/electron';

const STORAGE_SPECS_KEY = 'patchbay_specs_v2';
const STORAGE_DRIVERS_KEY = 'patchbay_drivers_v4';

const INITIAL_PIPELINE: ExecutionPipelineState = {
  active: false,
  completed: false,
  step1Restore: 'pending',
  step2Catalog: 'pending',
  step3Pnputil: 'pending',
  nodes: [],
  logs: [],
};

export default function App() {
  const isElectron = typeof window !== 'undefined' && !!window.electronAPI?.isElectron;

  const [specs, setSpecs] = useState<SystemSpecs>(() => {
    if (!isElectron) {
      try {
        const saved = localStorage.getItem(STORAGE_SPECS_KEY);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (parsed && parsed.osBuild && parsed.busClockMhz) return parsed;
        }
      } catch {
        // Ignore storage error
      }
    }
    const probed = detectBrowserHardware();
    return {
      osName: probed.osName || 'Windows 11 Pro 64-bit',
      osBuild: probed.osBuild || 'Windows 11 Build 22631',
      cpuName: probed.cpuName || 'AMD Ryzen 7 7800X3D • 16-Thread Host',
      cpuCores: probed.cpuCores || 16,
      busClockMhz: probed.busClockMhz || '100.0 MHz',
      systemMemory: probed.systemMemory || '32 GB DDR5-6000',
      gpuName: probed.gpuName || 'NVIDIA GeForce RTX 3060',
      motherboard: probed.motherboard || 'AM5 X670E PCIe 5.0 Root Complex',
      biosVersion: probed.biosVersion || 'UEFI AGESA 1.2.0.2',
      lastScanDate: probed.lastScanDate || '00:00:00',
      hardwareProbedViaBrowser: true,
      wuaStatus: isElectron ? 'ok' : 'preview',
    };
  });

  const [drivers, setDrivers] = useState<DriverItem[]>(() => {
    if (!isElectron) {
      try {
        const saved = localStorage.getItem(STORAGE_DRIVERS_KEY);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed) && parsed.length > 0 && parsed[0].busLane) return parsed;
        }
      } catch {
        // Ignore storage error
      }
    }
    return isElectron ? [] : getInitialDrivers(specs.gpuName);
  });

  const [selectedNodeId, setSelectedNodeId] = useState<string>(() => drivers[0]?.id || '');
  const [showUpToDate, setShowUpToDate] = useState(false);
  const [autoRestoreArmed, setAutoRestoreArmed] = useState(true);
  const [isScanning, setIsScanning] = useState(isElectron);
  const [pipeline, setPipeline] = useState<ExecutionPipelineState>(INITIAL_PIPELINE);
  const [modalState, setModalState] = useState<{ open: boolean; tab: 'rollback' | 'wmi' }>({
    open: false,
    tab: 'rollback',
  });

  // Persist hardware topology locally in web preview mode
  useEffect(() => {
    if (isElectron) return;
    try {
      localStorage.setItem(STORAGE_SPECS_KEY, JSON.stringify(specs));
      localStorage.setItem(STORAGE_DRIVERS_KEY, JSON.stringify(drivers));
    } catch {
      // Ignore quota errors
    }
  }, [specs, drivers, isElectron]);

  // Ensure selectedNodeId always resolves to an existing node
  const selectedNode = drivers.find((d) => d.id === selectedNodeId) || drivers[0];

  const runNativeElectronScan = useCallback(async () => {
    if (!window.electronAPI?.isElectron) return false;
    setIsScanning(true);
    try {
      const data = await window.electronAPI.scanPcDrivers();
      const parsedDrivers = parsePowerShellDriverExport(
        JSON.stringify(data.drivers || []),
        Array.isArray(data.pendingUpdates) ? data.pendingUpdates : [],
        Array.isArray(data.catalogMatches) ? data.catalogMatches : []
      );
      if (parsedDrivers.length > 0) {
        setDrivers(parsedDrivers);
        setSelectedNodeId((prev) =>
          parsedDrivers.some((d) => d.id === prev) ? prev : parsedDrivers[0].id
        );
      }
      setSpecs((prev) => ({
        ...prev,
        osName: data.os || prev.osName,
        osBuild: data.os || prev.osBuild,
        cpuName: data.cpu ? `${data.cpu} • ${prev.cpuCores}-Thread Host` : prev.cpuName,
        systemMemory: data.memoryGb ? `${data.memoryGb} GB System RAM` : prev.systemMemory,
        gpuName: data.gpu || prev.gpuName,
        motherboard: data.motherboard || prev.motherboard,
        biosVersion: data.bios || prev.biosVersion,
        lastScanDate: new Date().toLocaleTimeString('en-US', { hour12: false }),
        importedCustomFile: `Native WMI + WUA + Catalog (${data.hostname || 'HOST'})`,
        wuaStatus: data.wuaStatus || 'ok',
        wuaError: data.wuaError || undefined,
        catalogStatus: data.catalogStatus || 'ok',
        catalogCheckedCount: data.catalogCheckedCount || 0,
      }));
      return parsedDrivers.length > 0;
    } catch (err) {
      setSpecs((prev) => ({
        ...prev,
        wuaStatus: 'unavailable',
        wuaError: err instanceof Error ? err.message : 'WMI/WUA scan failed.',
      }));
      return false;
    } finally {
      setIsScanning(false);
    }
  }, []);

  // Auto-probe native WMI + Windows Update Agent on Electron .exe startup
  useEffect(() => {
    if (isElectron) {
      runNativeElectronScan();
    }
  }, [isElectron, runNativeElectronScan]);

  const handleRescanBus = async () => {
    if (isElectron) {
      await runNativeElectronScan();
      return;
    }

    setIsScanning(true);
    const health = await checkLocalAgent();
    if (health.connected) {
      try {
        const res = await runLiveAgentScan();
        if (res.drivers.length > 0) {
          setDrivers(res.drivers);
          setSelectedNodeId(res.drivers[0].id);
          setSpecs((prev) => ({ ...prev, ...res.specs }));
          setIsScanning(false);
          return;
        }
      } catch {
        // Fallback to browser hardware probe
      }
    }

    window.setTimeout(() => {
      const probed = detectBrowserHardware();
      setSpecs((prev) => ({
        ...prev,
        ...probed,
      }));
      setIsScanning(false);
    }, 650);
  };

  const handleToggleStage = (id: string) => {
    setDrivers((prev) =>
      prev.map((d) => (d.id === id ? { ...d, staged: !d.staged } : d))
    );
  };

  const startExecutionPipeline = async (targetNodes: DriverItem[]) => {
    if (targetNodes.length === 0) return;

    const queue: ExecutionNodeProgress[] = targetNodes.map((n) => ({
      id: n.id,
      name: n.name,
      busLane: n.busLane,
      infFile: n.infFile,
      wuaUpdateId: n.wuaUpdateId || n.catalogUpdateId,
      status: 'pending',
      downloadUrl: n.downloadUrl,
      wingetCommand: n.wingetCommand,
    }));

    // Honest Browser Sandbox check: NEVER fake driver patching in a web browser
    if (!isElectron || !window.electronAPI?.installWindowsDrivers) {
      setPipeline({
        active: true,
        completed: true,
        isPreviewBlocked: true,
        step1Restore: 'skipped',
        step2Catalog: 'failed',
        step3Pnputil: 'failed',
        nodes: queue.map((n) => ({
          ...n,
          status: 'failed',
          errorMessage: 'Requires Windows .EXE with UAC elevation',
        })),
        logs: [
          'Browser preview sandbox detected.',
          'Browsers cannot invoke Checkpoint-Computer, Windows Update Agent, or pnputil.exe.',
          'Run PatchBay-Setup-1.0.0.exe or PatchBay-Portable-1.0.0.exe on Windows to patch real drivers.',
        ],
        error:
          'Live driver installation cannot run in a web browser sandbox. Download and run the Windows PatchBay .exe so Windows Update Agent and pnputil.exe can request Administrator (UAC) permission.',
      });
      return;
    }

    const installTargets: InstallTargetSpec[] = [];
    targetNodes.forEach((n) => {
      if (n.wuaUpdateId) {
        installTargets.push({
          id: n.id,
          name: n.name,
          source: 'windows_update',
          updateId: n.wuaUpdateId,
        });
      } else if (n.catalogUpdateId) {
        installTargets.push({
          id: n.id,
          name: n.name,
          source: 'ms_catalog',
          updateId: n.catalogUpdateId,
        });
      }
    });

    if (installTargets.length === 0) {
      setPipeline({
        active: true,
        completed: true,
        step1Restore: 'skipped',
        step2Catalog: 'failed',
        step3Pnputil: 'failed',
        nodes: queue.map((n) => ({
          ...n,
          status: 'failed',
          errorMessage: 'Not a Windows Update / MS Catalog package — use Install .INF or OEM Portal',
        })),
        logs: [
          'Selected driver(s) do not have a Windows Update or Microsoft Catalog package ID.',
          'Use "Install .INF" to deploy an extracted OEM driver package via pnputil.exe, or open OEM Portal.',
        ],
        error:
          'No Windows Update or Microsoft Update Catalog package IDs were found for the selected driver(s).',
      });
      return;
    }

    setPipeline({
      active: true,
      completed: false,
      step1Restore: autoRestoreArmed ? 'running' : 'skipped',
      step2Catalog: 'pending',
      step3Pnputil: 'pending',
      nodes: queue,
      logs: [
        'Requesting Windows Administrator (UAC) elevation...',
      ],
    });

    const unsubscribe = window.electronAPI.onPatchProgress((evt: PatchProgressEvent) => {
      setPipeline((prev) => {
        const nextLogs = evt.message ? [...prev.logs, evt.message] : prev.logs;
        let step1Restore = prev.step1Restore;
        let step2Catalog = prev.step2Catalog;
        let step3Pnputil = prev.step3Pnputil;
        let nodes = prev.nodes;

        if (evt.type === 'step' && evt.status) {
          if (evt.target === 'RESTORE') {
            step1Restore = evt.status as ExecutionPipelineState['step1Restore'];
          } else if (evt.target === 'CATALOG') {
            step2Catalog = evt.status as ExecutionPipelineState['step2Catalog'];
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

      setPipeline((prev) => ({
        ...prev,
        completed: true,
        step1Restore:
          result.restorePointStatus === 'created' || result.restorePointStatus === 'recent_exists'
            ? 'done'
            : result.canceledByUser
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
                ? 'UAC permission declined'
                : result.error || 'Not executed',
            };
          }
          return {
            ...n,
            status: outcome.status,
            errorMessage: outcome.status === 'failed' ? outcome.message : undefined,
          };
        }),
        logs:
          result.logs && result.logs.length > 0
            ? [...prev.logs.slice(0, 1), ...result.logs]
            : [...prev.logs, result.error || 'Operation finished.'],
      }));

      // Re-scan actual Windows WMI + WUA state if any driver succeeded
      if (result.results.some((r) => r.status === 'done' || r.status === 'reboot_required')) {
        await runNativeElectronScan();
      }
    } catch (err) {
      unsubscribe();
      const msg = err instanceof Error ? err.message : 'Elevated driver installation failed.';
      setPipeline((prev) => ({
        ...prev,
        completed: true,
        step3Pnputil: 'failed',
        error: msg,
        nodes: prev.nodes.map((n) => ({ ...n, status: 'failed', errorMessage: msg })),
        logs: [...prev.logs, msg],
      }));
    }
  };

  const handleInstallLocalInf = async () => {
    if (!isElectron || !window.electronAPI?.installLocalInf) return;
    const res = await window.electronAPI.installLocalInf();
    if (res.canceledByUser && !res.infPath) {
      return; // User closed file picker
    }

    const fileName = res.infPath ? res.infPath.split(/[/\\]/).pop() || 'driver.inf' : 'driver.inf';
    setPipeline({
      active: true,
      completed: true,
      step1Restore: 'skipped',
      step2Catalog: 'done',
      step3Pnputil: res.success ? 'done' : 'failed',
      error: res.error,
      nodes: [
        {
          id: `inf-${Date.now()}`,
          name: fileName,
          busLane: 'PNPUTIL · LOCAL INF',
          infFile: fileName,
          status: res.success ? 'done' : 'failed',
          downloadUrl: '',
          errorMessage: res.error,
        },
      ],
      logs: [
        `Selected INF: ${res.infPath || fileName}`,
        'Command: pnputil.exe /add-driver "<file>" /install (UAC Elevated)',
        res.output || res.error || 'Completed.',
      ],
    });

    if (res.success) {
      await runNativeElectronScan();
    }
  };

  const outdatedNodes = drivers.filter((d) => d.severity !== 'up_to_date');
  const stagedNodes = outdatedNodes.filter((d) => d.staged);

  const handlePatchAll = () => {
    startExecutionPipeline(stagedNodes);
  };

  const handlePatchSingle = (nodeId: string) => {
    const target = drivers.find((d) => d.id === nodeId);
    if (target && target.severity !== 'up_to_date') {
      startExecutionPipeline([target]);
    }
  };

  const handleImportWmiDrivers = (imported: DriverItem[], sourceLabel: string) => {
    setDrivers(imported);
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
      const firstOutdated = drivers.find((d) => d.severity !== 'up_to_date');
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

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-[#070D14] text-slate-100 font-sans">
      {/* Top Telemetry Header Bar */}
      <TopTelemetryBar
        specs={specs}
        outdatedCount={outdatedNodes.length}
        stagedCount={stagedNodes.length}
        isScanning={isScanning}
        isExecuting={isExecuting}
        isElectron={isElectron}
        onPatchAll={handlePatchAll}
        onRescan={handleRescanBus}
      />

      {/* Full-Height Split-Screen Workstation (Zero Page Scrolling) */}
      <main className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Left/Center Pane: Interactive Motherboard Bus Topology Canvas (65% width) */}
        <TopologyCanvas
          specs={specs}
          drivers={drivers}
          selectedNodeId={selectedNode?.id || ''}
          showUpToDate={showUpToDate}
          keepVisibleIds={keepVisibleIds}
          onToggleShowUpToDate={handleToggleShowUpToDate}
          onSelectNode={(id) => {
            if (!isExecuting) {
              setSelectedNodeId(id);
              if (pipeline.completed) {
                setPipeline(INITIAL_PIPELINE);
              }
            }
          }}
          onToggleStage={handleToggleStage}
          autoRestoreArmed={autoRestoreArmed}
          onToggleAutoRestore={() => setAutoRestoreArmed((prev) => !prev)}
          onOpenWmiModal={() => setModalState({ open: true, tab: 'wmi' })}
          isScanning={isScanning}
        />

        {/* Right Pane: Fixed CAD Driver Inspector Drawer / Live Execution Console (35% width) */}
        {(selectedNode || pipeline.active) && (
          <NodeInspectorDrawer
            node={
              selectedNode ||
              drivers[0] || {
                id: 'placeholder',
                name: 'Scanning Hardware...',
                busLane: 'WMI · WUA',
                category: 'system',
                manufacturer: 'Windows',
                hardwareId: 'Pending WMI enumeration',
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
                releaseNotes: ['Querying local Windows Driver Store and Windows Update Agent...'],
                downloadUrl: '',
                microsoftCatalogUrl: '',
              }
            }
            allDrivers={drivers}
            isElectron={isElectron}
            pipeline={pipeline}
            onPatchSingle={handlePatchSingle}
            onInstallLocalInf={handleInstallLocalInf}
            onSelectDriver={handleSelectLinkedDriver}
            onOpenRollbackModal={() => setModalState({ open: true, tab: 'rollback' })}
            onClosePipeline={() => setPipeline(INITIAL_PIPELINE)}
          />
        )}
      </main>

      {/* Rollback INF & WMI Source Modal */}
      {modalState.open && selectedNode && (
        <RollbackAndWmiModal
          initialTab={modalState.tab}
          node={selectedNode}
          isElectron={isElectron}
          onClose={() => setModalState((prev) => ({ ...prev, open: false }))}
          onImportWmiDrivers={handleImportWmiDrivers}
        />
      )}

      <OfflineIndicator />
    </div>
  );
}
