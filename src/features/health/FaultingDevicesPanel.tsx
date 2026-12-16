/**
 * @fileoverview Plug-and-Play faulting device diagnostics panel for Section 02.
 *
 * Displays devices reporting a non-zero `ConfigManagerErrorCode`, their
 * remediation hints, cross-links into Section 01 (Driver Updates), and an
 * optional UAC-elevated `pnputil.exe /restart-device` trigger.
 */

import React from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Cpu,
  RotateCw,
  ShieldAlert,
} from 'lucide-react';
import type { FaultingDevice } from '../../types/health';

/** Props for {@link FaultingDevicesPanel}. */
interface FaultingDevicesPanelProps {
  devices: FaultingDevice[];
  isElectron: boolean;
  /** Device instance ID currently executing an elevated restart, or `null` when idle. */
  restartingDeviceId: string | null;
  onRestartDevice: (deviceId: string) => void;
  onJumpToDriver: (driverId: string) => void;
}

/**
 * Renders every Plug-and-Play device reporting a non-zero `ConfigManagerErrorCode`
 * with plain-English explanation, remediation steps, expandable technical details,
 * Section 01 driver cross-link, and UAC-elevated device restart trigger.
 */
export const FaultingDevicesPanel: React.FC<FaultingDevicesPanelProps> = ({
  devices,
  isElectron,
  restartingDeviceId,
  onRestartDevice,
  onJumpToDriver,
}) => {
  if (devices.length === 0) {
    return (
      <div className="rounded-lg pb-alert-ok px-6 py-10 text-center space-y-2">
        <CheckCircle2 className="w-7 h-7 text-teal-300 mx-auto" />
        <div className="text-sm font-semibold text-teal-200">
          No Hardware Errors Found
        </div>
        <p className="text-xs text-slate-300 max-w-md mx-auto">
          All detected devices on your PC are working normally.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {devices.map((device) => {
        const isCritical = device.severity === 'critical';
        const isRestarting = restartingDeviceId === device.deviceId;
        const badgeClass = isCritical ? 'pb-badge-critical' : 'pb-badge-warning';

        return (
          <article
            key={device.deviceId}
            className={`rounded-lg border bg-[#0B1624]/90 p-4 space-y-3 transition-colors ${
              isCritical
                ? 'border-red-500/35 border-l-4 border-l-red-500'
                : 'border-amber-400/35 border-l-4 border-l-amber-400'
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {isCritical ? (
                    <ShieldAlert className="w-4 h-4 text-red-400 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
                  )}
                  <h3 className="text-sm font-semibold text-white">{device.name}</h3>
                  <span
                    className={`font-mono text-[11px] font-semibold px-2 py-0.5 rounded tabular-nums ${badgeClass}`}
                  >
                    Code {device.errorCode}
                  </span>
                  <span className="text-xs pb-badge-neutral px-2 py-0.5 rounded">
                    {device.pnpClass}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {device.matchedDriverId && (
                  <button
                    type="button"
                    onClick={() => onJumpToDriver(device.matchedDriverId!)}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded pb-btn-action text-xs cursor-pointer"
                  >
                    <span>View Driver</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  disabled={restartingDeviceId !== null}
                  onClick={() => onRestartDevice(device.deviceId)}
                  title={
                    isElectron
                      ? 'Restart this device using Windows administrator permission'
                      : 'Requires the PatchBay Windows desktop app'
                  }
                  className="h-8 px-3 inline-flex items-center gap-1.5 rounded pb-btn-secondary text-xs cursor-pointer"
                >
                  <RotateCw className={`w-3.5 h-3.5 ${isRestarting ? 'animate-spin' : ''}`} />
                  <span>{isRestarting ? 'Restarting...' : 'Restart Device'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div className="rounded border border-slate-700/60 bg-[#070D14]/75 p-3 space-y-1">
                <div className="text-[11px] font-semibold text-slate-400">
                  What&apos;s Wrong
                </div>
                <p className="text-slate-200 leading-relaxed">{device.errorSummary}</p>
              </div>
              <div className="rounded border border-slate-700/60 bg-[#070D14]/75 p-3 space-y-1">
                <div className="text-[11px] font-semibold text-slate-200">
                  How to Fix It
                </div>
                <p className="text-slate-300 leading-relaxed">{device.remediationHint}</p>
              </div>
            </div>

            <details className="pt-2 border-t border-slate-700/50 text-xs text-slate-400">
              <summary className="cursor-pointer hover:text-slate-200 select-none inline-flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-slate-500" />
                <span>Technical details</span>
              </summary>
              <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 font-mono text-[11px] text-slate-400">
                <span>
                  Status: <strong className="text-slate-200">{device.status}</strong>
                </span>
                {device.manufacturer && (
                  <span>
                    Manufacturer: <strong className="text-slate-200">{device.manufacturer}</strong>
                  </span>
                )}
                {device.service && (
                  <span>
                    Service: <strong className="text-slate-200">{device.service}</strong>
                  </span>
                )}
                {device.infName && (
                  <span>
                    Driver file: <strong className="text-slate-200">{device.infName}</strong>
                  </span>
                )}
                <div className="w-full break-all text-slate-500">
                  Device ID: {device.deviceId}
                </div>
              </div>
            </details>
          </article>
        );
      })}
    </div>
  );
};
