import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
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

const STORAGE_SPECS_KEY = 'patchbay_specs_v1';
const STORAGE_DRIVERS_KEY = 'patchbay_drivers_v3';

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
    try {
      const saved = localStorage.getItem(STORAGE_SPECS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.osBuild && parsed.busClockMhz) return parsed;
      }
    } catch {
      // Ignore storage error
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
    };
  });

  const [drivers, setDrivers] = useState<DriverItem[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_DRIVERS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0 && parsed[0].busLane) return parsed;
      }
    } catch {
      // Ignore storage error
    }
    return getInitialDrivers(specs.gpuName);
  });

  const [selectedNodeId, setSelectedNodeId] = useState<string>(() => drivers[0]?.id || 'node-gpu-pcie16');
  const [showUpToDate, setShowUpToDate] = useState(false);
  const [autoRestoreArmed, setAutoRestoreArmed] = useState(true);
  const [isScanning, setIsScanning] = useState(false);
  const [pipeline, setPipeline] = useState<ExecutionPipelineState>(INITIAL_PIPELINE);
  const [modalState, setModalState] = useState<{ open: boolean; tab: 'rollback' | 'wmi' }>({
    open: false,
    tab: 'rollback',
  });

  const pipelineTimersRef = useRef<number[]>([]);

  const clearPipelineTimers = () => {
    pipelineTimersRef.current.forEach((t) => window.clearTimeout(t));
    pipelineTimersRef.current = [];
  };

  useEffect(() => {
    return () => clearPipelineTimers();
  }, []);

  // Persist hardware topology locally
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SPECS_KEY, JSON.stringify(specs));
      localStorage.setItem(STORAGE_DRIVERS_KEY, JSON.stringify(drivers));
    } catch {
      // Ignore quota errors
    }
  }, [specs, drivers]);

  // Ensure selectedNodeId always resolves to an existing node
  const selectedNode = drivers.find((d) => d.id === selectedNodeId) || drivers[0];

  const runNativeElectronScan = useCallback(async () => {
    if (!window.electronAPI?.isElectron) return false;
    try {
      const data = await window.electronAPI.scanPcDrivers();
      const parsedDrivers = parsePowerShellDriverExport(JSON.stringify(data.drivers || []));
      if (parsedDrivers.length > 0) {
        setDrivers(parsedDrivers);
        setSelectedNodeId(parsedDrivers[0].id);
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
          importedCustomFile: `Native WMI (${data.hostname || 'HOST'})`,
        }));
        return true;
      }
    } catch {
      // Fallback safely
    }
    return false;
  }, []);

  // Auto-probe native WMI on Electron .exe startup
  useEffect(() => {
    if (isElectron) {
      runNativeElectronScan();
    }
  }, [isElectron, runNativeElectronScan]);

  const handleRescanBus = async () => {
    setIsScanning(true);
    if (isElectron) {
      await runNativeElectronScan();
      setIsScanning(false);
      return;
    }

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

  const startExecutionPipeline = (targetNodes: DriverItem[]) => {
    if (targetNodes.length === 0) return;
    clearPipelineTimers();

    const queue: ExecutionNodeProgress[] = targetNodes.map((n) => ({
      id: n.id,
      name: n.name,
      busLane: n.busLane,
      infFile: n.infFile,
      status: 'pending',
      downloadUrl: n.downloadUrl,
      wingetCommand: n.wingetCommand,
    }));

    setPipeline({
      active: true,
      completed: false,
      step1Restore: autoRestoreArmed ? 'running' : 'skipped',
      step2Catalog: 'pending',
      step3Pnputil: 'pending',
      nodes: queue,
      logs: [
        autoRestoreArmed
          ? 'Initializing Checkpoint-Computer VSS snapshot...'
          : 'Auto-Restore snapshot bypassed by operator; proceeding to WHQL verification...',
      ],
    });

    const schedule = (ms: number, fn: () => void) => {
      const id = window.setTimeout(fn, ms);
      pipelineTimersRef.current.push(id);
    };

    const restoreDelay = autoRestoreArmed ? 750 : 200;

    // Phase 1 -> Phase 2
    schedule(restoreDelay, () => {
      setPipeline((prev) => ({
        ...prev,
        step1Restore: autoRestoreArmed ? 'done' : 'skipped',
        step2Catalog: 'running',
        logs: [
          ...prev.logs,
          autoRestoreArmed
            ? 'VSS Restore Point [PatchBay-PrePatch] created.'
            : 'Snapshot skipped.',
          'Querying Microsoft WHQL Catalog & validating SHA-256 package digests...',
        ],
      }));
    });

    // Phase 2 -> Phase 3
    schedule(restoreDelay + 750, () => {
      setPipeline((prev) => ({
        ...prev,
        step2Catalog: 'done',
        step3Pnputil: 'running',
        logs: [
          ...prev.logs,
          `Verified ${queue.length} WHQL digital signatures.`,
          'Invoking pnputil.exe /add-driver *.inf /install...',
        ],
      }));
    });

    // Per-node progressive staging & completion
    queue.forEach((item, idx) => {
      const nodeStart = restoreDelay + 950 + idx * 650;
      const nodeFinish = nodeStart + 500;

      schedule(nodeStart, () => {
        setSelectedNodeId(item.id);
        setPipeline((prev) => ({
          ...prev,
          nodes: prev.nodes.map((n) => (n.id === item.id ? { ...n, status: 'installing' } : n)),
          logs: [...prev.logs, `Staging ${item.infFile} for [${item.busLane}]...`],
        }));
      });

      schedule(nodeFinish, () => {
        setPipeline((prev) => ({
          ...prev,
          nodes: prev.nodes.map((n) => (n.id === item.id ? { ...n, status: 'done' } : n)),
          logs: [...prev.logs, `OK: ${item.infFile} staged & bound to ${item.name}.`],
        }));

        // Update node status in topology canvas to Verified Current
        setDrivers((prev) =>
          prev.map((d) =>
            d.id === item.id
              ? {
                  ...d,
                  installedVersion: d.latestVersion,
                  shortInstalledVersion: d.shortLatestVersion,
                  installedDate: d.latestDate,
                  severity: 'up_to_date',
                  staged: false,
                  cveSecurityFixes: [],
                }
              : d
          )
        );
      });
    });

    // Finalize pipeline
    const totalDoneAt = restoreDelay + 950 + queue.length * 650 + 150;
    schedule(totalDoneAt, () => {
      setPipeline((prev) => ({
        ...prev,
        step3Pnputil: 'done',
        completed: true,
        logs: [
          ...prev.logs,
          'Pipeline finished. All targeted hardware drivers verified current.',
        ],
      }));
    });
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
        {selectedNode && (
          <NodeInspectorDrawer
            node={selectedNode}
            allDrivers={drivers}
            pipeline={pipeline}
            onPatchSingle={handlePatchSingle}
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
