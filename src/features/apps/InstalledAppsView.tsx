/**
 * @fileoverview Section 04 placeholder view for Installed Apps Manager (Phase 4.0).
 *
 * Replaced in Phase 4B with the full searchable/filterable Installed Apps table,
 * right-hand App Inspector Drawer, Uninstall Confirmation Modal, and Leftover
 * Review Modal.
 */

import React from 'react';
import { AppWindow } from 'lucide-react';
import type { SystemSpecs } from '../../types/driver';

interface InstalledAppsViewProps {
  specs: SystemSpecs;
  onJumpToUpdates: () => void;
  onJumpToDisk: () => void;
}

export const InstalledAppsView: React.FC<InstalledAppsViewProps> = ({ specs }) => {
  return (
    <main className="flex-1 min-h-0 overflow-y-auto cad-grid-bg p-6">
      <div className="max-w-5xl mx-auto rounded-lg border border-sky-500/25 bg-[#0A131F]/95 p-6 space-y-3">
        <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#38BDF8] bg-[#070D14] border border-sky-500/30 px-2.5 py-1 rounded">
          <AppWindow className="w-3.5 h-3.5" />
          <span>Installed Apps</span>
        </div>
        <h1 className="text-xl font-bold tracking-tight text-white">Installed Apps Manager</h1>
        <p className="text-sm text-slate-300">
          Inspect installed desktop and Microsoft Store apps on {specs.osBuild}, read plain-English
          explanations, and cleanly remove unwanted programs and leftover files.
        </p>
      </div>
    </main>
  );
};
