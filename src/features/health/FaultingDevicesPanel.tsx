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

interface FaultingDevicesPanelProps {
  devices: FaultingDevice[];
  isElectron: boolean;
  restartingDeviceId: string | null;
  onRestartDevice: (deviceId: string) => void;
  onJumpToDriver: (driverId: string) => void;
}

export const FaultingDevicesPanel: React.FC<FaultingDevicesPanelProps> = ({
  devices,
  isElectron,
  restartingDeviceId,
  onRestartDevice,
  onJumpToDriver,
}) => {
  if (devices.length === 0) {
    return (
      <div className="rounded-lg border border-[#34D399]/25 bg-[#070D14]/70 px-6 py-10 text-center space-y-2">
        <CheckCircle2 className="w-7 h-7 text-[#34D399] mx-auto" />
        <div className="font-mono text-sm font-semibold text-[#34D399]">
          ZERO PLUG-AND-PLAY DEVICE FAULTS
        </div>
        <p className="text-xs text-slate-400 max-w-md mx-auto">
          Every inspected <code className="font-mono text-sky-300">Win32_PnPEntity</code> device
          currently reports <code className="font-mono text-slate-200">ConfigManagerErrorCode = 0</code>.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {devices.map((device) => {
        const isCritical = device.severity === 'critical';
        const isRestarting = restartingDeviceId === device.deviceId;
        const badgeClass = isCritical
          ? 'border-rose-500/40 bg-rose-500/15 text-rose-400'
          : 'border-[#FBBF24]/40 bg-[#FBBF24]/10 text-[#FBBF24]';

        return (
          <article
            key={device.deviceId}
            className="rounded-lg border border-sky-500/20 bg-[#0B1624]/90 p-4 space-y-3 hover:border-sky-500/35 transition-colors"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {isCritical ? (
                    <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-[#FBBF24] shrink-0" />
                  )}
                  <h3 className="text-sm font-semibold text-white">{device.name}</h3>
                  <span
                    className={`font-mono text-[11px] font-bold px-2 py-0.5 rounded border tabular-nums ${badgeClass}`}
                  >
                    CODE {device.errorCode}
                  </span>
                  <span className="font-mono text-[11px] text-slate-400 bg-[#070D14] border border-sky-500/15 px-2 py-0.5 rounded">
                    {device.pnpClass}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-slate-400 break-all">
                  {device.deviceId}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {device.matchedDriverId && (
                  <button
                    type="button"
                    onClick={() => onJumpToDriver(device.matchedDriverId!)}
                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded border border-[#38BDF8]/40 bg-[#38BDF8]/10 hover:bg-[#38BDF8]/20 text-[#38BDF8] font-mono text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <span>INSPECT IN SECTION 01</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  disabled={restartingDeviceId !== null}
                  onClick={() => onRestartDevice(device.deviceId)}
                  title={
                    isElectron
                      ? 'Requests UAC elevation to run pnputil.exe /restart-device'
                      : 'Requires the Windows desktop app to run UAC-elevated pnputil.exe'
                  }
                  className="h-8 px-3 inline-flex items-center gap-1.5 rounded border border-sky-500/30 bg-[#070D14] hover:border-[#38BDF8] disabled:opacity-50 disabled:cursor-not-allowed text-slate-200 hover:text-white font-mono text-xs font-semibold transition-colors cursor-pointer"
                >
                  <RotateCw className={`w-3.5 h-3.5 ${isRestarting ? 'animate-spin' : ''}`} />
                  <span>{isRestarting ? 'RESTARTING...' : 'RESTART DEVICE (UAC)'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div className="rounded border border-sky-500/15 bg-[#070D14]/75 p-3 space-y-1">
                <div className="font-mono text-[10px] font-semibold tracking-wider text-slate-400">
                  WINDOWS FAULT DIAGNOSTIC
                </div>
                <p className="text-slate-200 leading-relaxed">{device.errorSummary}</p>
              </div>
              <div className="rounded border border-sky-500/15 bg-[#070D14]/75 p-3 space-y-1">
                <div className="font-mono text-[10px] font-semibold tracking-wider text-[#38BDF8]">
                  RECOMMENDED REMEDIATION
                </div>
                <p className="text-slate-300 leading-relaxed">{device.remediationHint}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 pt-2 border-t border-sky-500/10 font-mono text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1">
                <Cpu className="w-3 h-3 text-slate-500" />
                STATUS: <strong className="text-slate-200">{device.status}</strong>
              </span>
              {device.manufacturer && (
                <span>
                  MFG: <strong className="text-slate-200">{device.manufacturer}</strong>
                </span>
              )}
              {device.service && (
                <span>
                  SERVICE: <strong className="text-slate-200">{device.service}</strong>
                </span>
              )}
              {device.infName && (
                <span>
                  INF: <strong className="text-sky-300">{device.infName}</strong>
                </span>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
};
