/**
 * @fileoverview Section 1 view: Driver Updates (hardware bus topology schematic,
 * driver inspector drawer, and SDIO / WMI / rollback modal).
 */

import React from 'react';
import { TopologyCanvas } from '../../components/TopologyCanvas';
import { NodeInspectorDrawer } from '../../components/NodeInspectorDrawer';
import { RollbackAndWmiModal } from '../../components/RollbackAndWmiModal';
import {
  SCANNING_PLACEHOLDER_NODE,
  type useDriverUpdates,
} from '../../hooks/useDriverUpdates';

type DriverUpdatesController = ReturnType<typeof useDriverUpdates>;

/** Props for {@link DriverUpdatesView}, wired to `useDriverUpdates` in `App.tsx`. */
interface DriverUpdatesViewProps {
  controller: DriverUpdatesController;
}

/**
 * Section 01 split-screen workspace pairing the interactive PCIe/bus topology
 * canvas (left) with the CAD driver inspector / live execution console (right)
 * and the SDIO / Rollback / WMI utility modal.
 */
export const DriverUpdatesView: React.FC<DriverUpdatesViewProps> = ({ controller }) => {
  const {
    isElectron,
    specs,
    drivers,
    selectedNode,
    showUpToDate,
    expertMode,
    autoRestoreArmed,
    isScanning,
    isCheckingSdio,
    pipeline,
    keepVisibleIds,
    modalState,
    setModalState,
    setAutoRestoreArmed,
    runNativeElectronScan,
    handleToggleStage,
    handlePatchSingle,
    handleInstallLocalInf,
    handleImportWmiDrivers,
    handleToggleShowUpToDate,
    handleSelectLinkedDriver,
    handleSelectNode,
    handleClosePipeline,
  } = controller;

  return (
    <>
      <main className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Left/Center Pane: Interactive Motherboard Bus Topology Canvas (65% width) */}
        <TopologyCanvas
          specs={specs}
          drivers={drivers}
          selectedNodeId={selectedNode?.id || ''}
          showUpToDate={showUpToDate}
          keepVisibleIds={keepVisibleIds}
          onToggleShowUpToDate={handleToggleShowUpToDate}
          onSelectNode={handleSelectNode}
          onToggleStage={handleToggleStage}
          autoRestoreArmed={autoRestoreArmed}
          onToggleAutoRestore={() => setAutoRestoreArmed((prev) => !prev)}
          onOpenWmiModal={() => setModalState({ open: true, tab: 'wmi' })}
          isScanning={isScanning}
          isCheckingSdio={isCheckingSdio}
          isElectron={isElectron}
          expertMode={expertMode}
        />

        {/* Right Pane: Fixed CAD Driver Inspector Drawer / Live Execution Console (35% width) */}
        {(selectedNode || pipeline.active) && (
          <NodeInspectorDrawer
            node={selectedNode || drivers[0] || SCANNING_PLACEHOLDER_NODE}
            allDrivers={drivers}
            isElectron={isElectron}
            expertMode={expertMode}
            sdioStatus={specs.sdioStatus}
            sdioScanRan={specs.sdioScanRan}
            pipeline={pipeline}
            onPatchSingle={handlePatchSingle}
            onInstallLocalInf={handleInstallLocalInf}
            onSelectDriver={handleSelectLinkedDriver}
            onOpenRollbackModal={() => setModalState({ open: true, tab: 'rollback' })}
            onOpenSdioModal={() => setModalState({ open: true, tab: 'sdio' })}
            onClosePipeline={handleClosePipeline}
          />
        )}
      </main>

      {/* Rollback INF, WMI Source & SDIO Packages Modal */}
      {modalState.open && (selectedNode || drivers[0]) && (
        <RollbackAndWmiModal
          initialTab={modalState.tab}
          node={selectedNode || drivers[0]}
          isElectron={isElectron}
          sdioStatus={specs.sdioStatus}
          onClose={() => setModalState((prev) => ({ ...prev, open: false }))}
          onImportWmiDrivers={handleImportWmiDrivers}
          onSdioSynced={async () => {
            await runNativeElectronScan();
          }}
        />
      )}
    </>
  );
};
