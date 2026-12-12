/**
 * @fileoverview UI safety-gate tests for `NodeInspectorDrawer`.
 *
 * Verifies that drivers with a verified 64-char SHA-256 digest can patch
 * immediately, whereas mismatched digests block installation behind the
 * explicit risk-acknowledgment modal and disabled confirmation button.
 */

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NodeInspectorDrawer,
  type ExecutionPipelineState,
} from '../../src/components/NodeInspectorDrawer';
import type { DriverItem } from '../../src/types/driver';
import { createMockElectronApi, defaultMockSdioStatus } from '../helpers/mockElectronApi';

const VALID_SHA256 = 'a'.repeat(64);
const MISMATCH_SHA256 = 'b'.repeat(64);

const idlePipeline: ExecutionPipelineState = {
  active: false,
  completed: false,
  step1Restore: 'pending',
  step2Catalog: 'pending',
  stepSha256: 'pending',
  step3Pnputil: 'pending',
  nodes: [],
  logs: [],
};

/** Builds a verified baseline `DriverItem` fixture with optional per-test overrides. */
function makeDriver(overrides: Partial<DriverItem> = {}): DriverItem {
  return {
    id: 'gpu-01',
    name: 'NVIDIA GeForce RTX 4080',
    busLane: 'PCIe x16 Gen4',
    category: 'display',
    manufacturer: 'NVIDIA',
    hardwareId: 'PCI\\VEN_10DE&DEV_2704',
    infFile: 'nv_dispi.inf',
    sha256: VALID_SHA256,
    expectedSha256: VALID_SHA256,
    hashStatus: 'verified',
    installedVersion: '31.0.15.5123',
    shortInstalledVersion: '551.23',
    installedDate: '2024-01-20',
    latestVersion: '32.0.15.6636',
    shortLatestVersion: '566.36',
    latestDate: '2026-10-01',
    severity: 'recommended',
    staged: false,
    whqlCertified: true,
    fileSize: '612 MB',
    releaseType: 'WHQL Certified',
    releaseNotes: ['Stability improvements for DirectX 12 workloads.'],
    downloadUrl: 'https://example.com/driver',
    microsoftCatalogUrl: 'https://www.catalog.update.microsoft.com',
    installSource: 'sdio_pack',
    ...overrides,
  };
}

describe('NodeInspectorDrawer SHA-256 safety gate', () => {
  beforeEach(() => {
    window.electronAPI = createMockElectronApi();
  });

  it('allows immediate patching when SHA-256 is verified', () => {
    const onPatchSingle = vi.fn();
    const driver = makeDriver();

    render(
      <NodeInspectorDrawer
        node={driver}
        allDrivers={[driver]}
        isElectron={true}
        expertMode={true}
        sdioStatus={defaultMockSdioStatus}
        sdioScanRan={true}
        pipeline={idlePipeline}
        onPatchSingle={onPatchSingle}
        onInstallLocalInf={vi.fn()}
        onSelectDriver={vi.fn()}
        onOpenRollbackModal={vi.fn()}
        onOpenSdioModal={vi.fn()}
        onClosePipeline={vi.fn()}
      />
    );

    const patchBtn = screen.getByRole('button', { name: /Update Driver/i });
    fireEvent.click(patchBtn);

    expect(onPatchSingle).toHaveBeenCalledWith('gpu-01');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('blocks patching and opens the risk modal when SHA-256 mismatches', () => {
    const onPatchSingle = vi.fn();
    const driver = makeDriver({
      sha256: MISMATCH_SHA256,
      expectedSha256: VALID_SHA256,
      hashStatus: 'mismatch',
    });

    render(
      <NodeInspectorDrawer
        node={driver}
        allDrivers={[driver]}
        isElectron={true}
        expertMode={true}
        sdioStatus={defaultMockSdioStatus}
        sdioScanRan={true}
        pipeline={idlePipeline}
        onPatchSingle={onPatchSingle}
        onInstallLocalInf={vi.fn()}
        onSelectDriver={vi.fn()}
        onOpenRollbackModal={vi.fn()}
        onOpenSdioModal={vi.fn()}
        onClosePipeline={vi.fn()}
      />
    );

    const riskBtn = screen.getByRole('button', { name: /Review Safety Warning/i });
    fireEvent.click(riskBtn);

    expect(onPatchSingle).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/File May Be Damaged or Altered/i)).toBeInTheDocument();

    // Confirm button remains disabled until the user explicitly checks the risk acknowledgment box.
    const confirmBtn = screen.getByRole('button', { name: /Install Anyway \(Not Recommended\)/i });
    expect(confirmBtn).toBeDisabled();

    const modalCheckboxes = screen.getAllByRole('checkbox');
    fireEvent.click(modalCheckboxes[modalCheckboxes.length - 1]);
    expect(confirmBtn).toBeEnabled();

    fireEvent.click(confirmBtn);
    expect(onPatchSingle).toHaveBeenCalledWith('gpu-01');
  });
});
