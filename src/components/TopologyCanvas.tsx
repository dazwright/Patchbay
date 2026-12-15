/**
 * @fileoverview Interactive CAD motherboard bus topology canvas.
 *
 * Arranges detected drivers into up to 3 topological tiers below the PCIe Root
 * Complex / CPU Host hub (Tier 1: CPU Direct, Tier 2: Chipset/PCH, Tier 3:
 * Downstream USB/peripheral hubs) and dynamically renders orthogonal Manhattan
 * SVG bus traces plus dashed inter-driver protocol links.
 *
 * Performance notes:
 *   - Uses O(1) `Set`/`Map` lookups (`driverById`, `visibleIdSet`) inside the
 *     node grid so 150+ real Windows drivers render smoothly.
 *   - Throttles `getBoundingClientRect()` trace recalculation on scroll via
 *     `requestAnimationFrame` to avoid synchronous layout thrashing.
 */

import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  Cpu,
  Check,
  CheckCircle2,
  Terminal,
  Link2,
  AlertTriangle,
  ShieldAlert,
  ShieldCheck,
  RotateCw,
} from 'lucide-react';
import { DriverItem, SystemSpecs } from '../types/driver';
import { getPlainCategoryLabel } from '../services/hardwareScanner';

interface TopologyCanvasProps {
  specs: SystemSpecs;
  drivers: DriverItem[];
  selectedNodeId: string;
  showUpToDate: boolean;
  keepVisibleIds: Set<string>;
  onToggleShowUpToDate: (show: boolean) => void;
  onSelectNode: (id: string) => void;
  onToggleStage: (id: string) => void;
  autoRestoreArmed: boolean;
  onToggleAutoRestore: () => void;
  onOpenWmiModal: () => void;
  isScanning: boolean;
  isCheckingSdio?: boolean;
  isElectron?: boolean;
  expertMode: boolean;
}

interface BusTrace {
  id: string;
  d: string;
  active: boolean;
  kind: 'bus' | 'peer';
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  midX?: number;
  midY?: number;
  label?: string;
}

/** Removes bare color-only dot helper in favor of color-blind-safe icon + text indicators. */

export const TopologyCanvas: React.FC<TopologyCanvasProps> = ({
  specs,
  drivers,
  selectedNodeId,
  showUpToDate,
  keepVisibleIds,
  onToggleShowUpToDate,
  onSelectNode,
  onToggleStage,
  autoRestoreArmed,
  onToggleAutoRestore,
  onOpenWmiModal,
  isScanning,
  isCheckingSdio,
  isElectron = false,
  expertMode,
}) => {
  const canvasRef = useRef<HTMLDivElement>(null);
  const hubRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const scrollRafRef = useRef<number | null>(null);
  const [traces, setTraces] = useState<BusTrace[]>([]);

  const outdatedCount = useMemo(
    () => drivers.filter((d) => d.severity !== 'up_to_date').length,
    [drivers]
  );
  const upToDateCount = drivers.length - outdatedCount;

  const visibleDrivers = useMemo(
    () =>
      drivers.filter(
        (d) => showUpToDate || d.severity !== 'up_to_date' || keepVisibleIds.has(d.id)
      ),
    [drivers, showUpToDate, keepVisibleIds]
  );

  const visibleIdSet = useMemo(
    () => new Set(visibleDrivers.map((d) => d.id)),
    [visibleDrivers]
  );

  const driverById = useMemo(() => {
    const map = new Map<string, DriverItem>();
    drivers.forEach((d) => map.set(d.id, d));
    return map;
  }, [drivers]);

  // Organize visible drivers into motherboard topological bus tiers (Tier 1 -> Tier 3).
  const tiers = useMemo(() => {
    const depthCache = new Map<string, number>();

    const getDepth = (id: string, visited = new Set<string>()): number => {
      if (depthCache.has(id)) return depthCache.get(id)!;
      if (visited.has(id)) return 1;
      visited.add(id);

      const drv = driverById.get(id);
      if (!drv || !drv.parentId || !visibleIdSet.has(drv.parentId)) {
        depthCache.set(id, 1);
        return 1;
      }
      const d = Math.min(3, getDepth(drv.parentId, visited) + 1);
      depthCache.set(id, d);
      return d;
    };

    const t1: DriverItem[] = [];
    const t2: DriverItem[] = [];
    const t3: DriverItem[] = [];

    visibleDrivers.forEach((d) => {
      const depth = getDepth(d.id);
      if (depth === 1) t1.push(d);
      else if (depth === 2) t2.push(d);
      else t3.push(d);
    });

    return [t1, t2, t3].filter((tier) => tier.length > 0);
  }, [visibleDrivers, visibleIdSet, driverById]);

  /** Measures rendered DOM boxes and computes orthogonal SVG bus & peer traces. */
  const computeTraces = useCallback(() => {
    const container = canvasRef.current;
    const hub = hubRef.current;
    if (!container || !hub) return;

    const cRect = container.getBoundingClientRect();
    const hRect = hub.getBoundingClientRect();
    const scrollTop = container.scrollTop;
    const scrollLeft = container.scrollLeft;

    const toLocal = (rect: DOMRect) => ({
      left: rect.left - cRect.left + scrollLeft,
      right: rect.right - cRect.left + scrollLeft,
      top: rect.top - cRect.top + scrollTop,
      bottom: rect.bottom - cRect.top + scrollTop,
      cx: rect.left - cRect.left + scrollLeft + rect.width / 2,
      cy: rect.top - cRect.top + scrollTop + rect.height / 2,
      width: rect.width,
      height: rect.height,
    });

    const hubBox = toLocal(hRect);
    const nextTraces: BusTrace[] = [];

    // 1. Hierarchical parent -> child bus traces (Root Complex -> Tier 1 -> Tier 2 -> Tier 3).
    visibleDrivers.forEach((drv, idx) => {
      const childEl = nodeRefs.current[drv.id];
      if (!childEl) return;
      const childBox = toLocal(childEl.getBoundingClientRect());

      const hasVisibleParent = !!(drv.parentId && visibleIdSet.has(drv.parentId));
      const parentEl = hasVisibleParent ? nodeRefs.current[drv.parentId!] : null;
      const parentBox = parentEl ? toLocal(parentEl.getBoundingClientRect()) : hubBox;

      const startX = parentBox.cx;
      const startY = parentBox.bottom;
      const endX = childBox.cx;
      const endY = childBox.top;

      // Orthogonal Manhattan bus routing channel placed in the gap between tiers.
      const rawGap = endY - startY;
      const railOffset = hasVisibleParent ? 16 : 18 + (idx % 2) * 3;
      const midY = rawGap > 12 ? startY + Math.min(rawGap * 0.5, railOffset) : startY + 10;

      const d = `M ${startX.toFixed(1)} ${startY.toFixed(1)} V ${midY.toFixed(1)} H ${endX.toFixed(1)} V ${endY.toFixed(1)}`;
      const isHighlighted =
        drv.id === selectedNodeId || (hasVisibleParent && drv.parentId === selectedNodeId);

      nextTraces.push({
        id: `bus-${drv.id}`,
        d,
        active: isHighlighted,
        kind: 'bus',
        startX,
        startY,
        endX,
        endY,
      });
    });

    // 2. Deduplicated undirected peer protocol links (e.g., GPU <-> HD Audio).
    const seenPairs = new Set<string>();
    visibleDrivers.forEach((drv) => {
      if (!drv.peerLinks) return;
      const srcEl = nodeRefs.current[drv.id];
      if (!srcEl) return;
      const srcBox = toLocal(srcEl.getBoundingClientRect());

      drv.peerLinks.forEach((link) => {
        if (!visibleIdSet.has(link.targetId)) return;
        const pairKey = [drv.id, link.targetId].sort().join('--');
        if (seenPairs.has(pairKey)) return;
        seenPairs.add(pairKey);

        const dstEl = nodeRefs.current[link.targetId];
        if (!dstEl) return;
        const dstBox = toLocal(dstEl.getBoundingClientRect());

        let startX: number;
        let startY: number;
        let endX: number;
        let endY: number;
        let d: string;

        const sameRow = Math.abs(srcBox.cy - dstBox.cy) < 40;
        if (sameRow) {
          const leftToRight = srcBox.cx < dstBox.cx;
          startX = leftToRight ? srcBox.right : srcBox.left;
          startY = srcBox.cy + 14;
          endX = leftToRight ? dstBox.left : dstBox.right;
          endY = dstBox.cy + 14;
          const midX = (startX + endX) / 2;
          d = `M ${startX.toFixed(1)} ${startY.toFixed(1)} H ${midX.toFixed(1)} V ${endY.toFixed(1)} H ${endX.toFixed(1)}`;
        } else {
          const srcLeftOfDst = srcBox.cx <= dstBox.cx;
          startX = srcLeftOfDst ? srcBox.right - 14 : srcBox.left + 14;
          startY = srcBox.bottom;
          endX = srcLeftOfDst ? dstBox.left + 14 : dstBox.right - 14;
          endY = dstBox.top;

          if (srcBox.top > dstBox.bottom) {
            startY = srcBox.top;
            endY = dstBox.bottom;
          }
          const midY = (startY + endY) / 2;
          d = `M ${startX.toFixed(1)} ${startY.toFixed(1)} V ${midY.toFixed(1)} H ${endX.toFixed(1)} V ${endY.toFixed(1)}`;
        }

        nextTraces.push({
          id: `peer-${pairKey}`,
          d,
          active: drv.id === selectedNodeId || link.targetId === selectedNodeId,
          kind: 'peer',
          startX,
          startY,
          endX,
          endY,
          midX: (startX + endX) / 2,
          midY: (startY + endY) / 2,
          label: link.label,
        });
      });
    });

    setTraces(nextTraces);
  }, [visibleDrivers, visibleIdSet, selectedNodeId]);

  /** Schedules at most one trace recalculation per animation frame during scroll/resize. */
  const scheduleComputeTraces = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      computeTraces();
    });
  }, [computeTraces]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => computeTraces());
    const observer = new ResizeObserver(() => scheduleComputeTraces());
    if (canvasRef.current) observer.observe(canvasRef.current);
    window.addEventListener('resize', scheduleComputeTraces);
    return () => {
      window.cancelAnimationFrame(raf);
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      observer.disconnect();
      window.removeEventListener('resize', scheduleComputeTraces);
    };
  }, [computeTraces, scheduleComputeTraces, showUpToDate]);

  // Partition traces in a single pass so inactive lines render underneath active highlights.
  const groupedTraces = useMemo(() => {
    const inactiveBus: BusTrace[] = [];
    const inactivePeer: BusTrace[] = [];
    const activeBus: BusTrace[] = [];
    const activePeer: BusTrace[] = [];
    const activePeerLabels: BusTrace[] = [];

    for (const t of traces) {
      if (t.kind === 'bus') {
        if (t.active) activeBus.push(t);
        else inactiveBus.push(t);
      } else if (t.active) {
        activePeer.push(t);
        if (t.label && t.midX !== undefined && t.midY !== undefined) {
          activePeerLabels.push(t);
        }
      } else {
        inactivePeer.push(t);
      }
    }
    return { inactiveBus, inactivePeer, activeBus, activePeer, activePeerLabels };
  }, [traces]);

  return (
    <section className="flex-1 min-w-0 flex flex-col cad-grid-bg relative overflow-hidden">
      {/* Slim Map Filter & Link Legend Bar */}
      <div className="shrink-0 px-5 lg:px-7 py-2 bg-[#08101A]/90 border-b border-sky-500/15 flex flex-wrap items-center justify-between gap-3 select-none z-20">
        <div className="flex items-center gap-4 text-xs text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-0.5 bg-sky-400/50 inline-block" />
            <span>Hardware connection</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 border-t border-dashed border-teal-400/70 inline-block" />
            <span>Related devices</span>
          </span>
        </div>

        {/* Toggle visibility of verified up-to-date nodes (OFF by default to focus on updates) */}
        <label className="inline-flex items-center gap-2 px-2.5 py-1 rounded bg-[#0A131F] border border-sky-500/25 hover:border-[#38BDF8]/60 cursor-pointer transition-colors">
          <input
            type="checkbox"
            checked={showUpToDate}
            onChange={(e) => onToggleShowUpToDate(e.target.checked)}
            className="sr-only"
          />
          <span
            className={`w-3.5 h-3.5 rounded-sm border flex items-center justify-center transition-colors shrink-0 ${
              showUpToDate
                ? 'border-[#38BDF8] bg-[#38BDF8] text-[#070D14]'
                : 'border-slate-600 bg-[#070D14]'
            }`}
          >
            {showUpToDate && <Check className="w-2.5 h-2.5 stroke-[3]" />}
          </span>
          <span className="text-xs text-slate-200">
            Show up-to-date devices ({upToDateCount})
          </span>
        </label>
      </div>

      {/* Main Topology Workspace */}
      <div
        ref={canvasRef}
        onScroll={scheduleComputeTraces}
        className="flex-1 relative overflow-y-auto px-5 lg:px-7 py-4 flex flex-col justify-between gap-6"
      >
        {/* Dynamic SVG Bus & Inter-Driver Trace Layer */}
        <svg
          className="pointer-events-none absolute inset-0 w-full h-full z-0"
          style={{ minHeight: '100%' }}
          aria-hidden="true"
        >
          {groupedTraces.inactiveBus.map((t) => (
            <g key={t.id}>
              <path
                d={t.d}
                fill="none"
                stroke="rgba(56, 189, 248, 0.22)"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
              <circle cx={t.endX} cy={t.endY} r="2.5" fill="rgba(56, 189, 248, 0.45)" />
            </g>
          ))}

          {groupedTraces.inactivePeer.map((t) => (
            <g key={t.id}>
              <path
                d={t.d}
                fill="none"
                stroke="rgba(45, 212, 191, 0.3)"
                strokeWidth="1.25"
                strokeDasharray="4 3"
                strokeLinejoin="round"
              />
              <circle cx={t.startX} cy={t.startY} r="2.2" fill="rgba(45, 212, 191, 0.55)" />
              <circle cx={t.endX} cy={t.endY} r="2.2" fill="rgba(45, 212, 191, 0.55)" />
            </g>
          ))}

          {groupedTraces.activeBus.map((t) => (
            <g key={t.id}>
              <path
                d={t.d}
                fill="none"
                stroke="rgba(56, 189, 248, 0.25)"
                strokeWidth="5"
                strokeLinejoin="round"
              />
              <path
                d={t.d}
                fill="none"
                stroke="#38BDF8"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <circle cx={t.startX} cy={t.startY} r="3" fill="#38BDF8" />
              <circle cx={t.endX} cy={t.endY} r="3" fill="#38BDF8" />
            </g>
          ))}

          {groupedTraces.activePeer.map((t) => (
            <g key={t.id}>
              <path
                d={t.d}
                fill="none"
                stroke="rgba(45, 212, 191, 0.25)"
                strokeWidth="4.5"
                strokeLinejoin="round"
              />
              <path
                d={t.d}
                fill="none"
                stroke="#2DD4BF"
                strokeWidth="1.75"
                strokeDasharray="5 3"
                strokeLinejoin="round"
              />
              <circle cx={t.startX} cy={t.startY} r="3" fill="#2DD4BF" />
              <circle cx={t.endX} cy={t.endY} r="3" fill="#2DD4BF" />
            </g>
          ))}
        </svg>

        {/* Active Peer Link Midpoint Badges */}
        {groupedTraces.activePeerLabels.map((t) => (
          <div
            key={`badge-${t.id}`}
            style={{ left: `${t.midX}px`, top: `${t.midY}px` }}
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 z-20 px-2 py-0.5 rounded bg-[#070D14]/95 border border-teal-400/50 text-[10px] font-medium text-teal-200 whitespace-nowrap shadow"
          >
            {t.label}
          </div>
        ))}

        {/* Central PCIe Root Complex / CPU Host Hub */}
        <div className="relative z-10 flex justify-center pt-1">
          <div
            ref={hubRef}
            className="w-full max-w-lg bg-[#0A131F] border border-slate-700/80 rounded-lg px-5 py-3 shadow-[0_0_24px_rgba(14,165,233,0.06)]"
          >
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded bg-[#070D14] border border-slate-700/80 flex items-center justify-center text-slate-300 shrink-0">
                  <Cpu className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                    Your PC · Processor
                  </div>
                  <div className="text-sm font-semibold text-white truncate">
                    {specs.cpuName}
                  </div>
                </div>
              </div>

              <div className="text-right font-mono text-[11px] tabular-nums shrink-0 hidden sm:block">
                <div className="text-slate-300">{specs.systemMemory}</div>
                {expertMode && <div className="text-[10px] text-slate-400">{specs.biosVersion}</div>}
              </div>
            </div>

            <div className="mt-2 pt-2 border-t border-slate-700/60 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
              <span className="truncate">{specs.motherboard}</span>
              <span
                className={`inline-flex items-center gap-1.5 font-semibold ${
                  isScanning || isCheckingSdio
                    ? 'text-slate-200'
                    : outdatedCount > 0 ||
                      (specs.wuaStatus === 'unavailable' &&
                        specs.catalogStatus === 'unavailable' &&
                        !specs.sdioScanRan)
                    ? 'text-amber-300'
                    : 'text-teal-300'
                }`}
              >
                {isScanning || isCheckingSdio ? (
                  <RotateCw className="w-3 h-3 animate-spin text-slate-400 shrink-0" />
                ) : outdatedCount > 0 ||
                  (specs.wuaStatus === 'unavailable' &&
                    specs.catalogStatus === 'unavailable' &&
                    !specs.sdioScanRan) ? (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>
                  {isScanning
                    ? 'Checking your devices for updates...'
                    : isCheckingSdio
                    ? 'Checking driver library...'
                    : specs.wuaStatus === 'unavailable' && specs.catalogStatus === 'unavailable' && !specs.sdioScanRan
                    ? "Couldn't reach update servers"
                    : outdatedCount > 0
                    ? `${outdatedCount} ${outdatedCount === 1 ? 'driver has an update' : 'drivers have updates'}`
                    : 'All drivers are up to date'}
                </span>
              </span>
            </div>
          </div>
        </div>

        {/* Tiered Hardware Bus Topology Grid */}
        {visibleDrivers.length === 0 ? (
          isScanning && drivers.length === 0 ? (
            <div className="relative z-10 my-auto flex flex-col items-center justify-center text-center py-10 px-6 bg-[#0A131F]/90 border border-slate-700/80 rounded-lg max-w-md mx-auto">
              <div className="w-10 h-10 rounded-full bg-slate-800 border border-slate-600/70 flex items-center justify-center text-slate-200 mb-3">
                <RotateCw className="w-5 h-5 animate-spin" />
              </div>
              <div className="text-sm font-semibold text-white">
                Scanning Your PC Hardware...
              </div>
              <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                Reading your installed Windows drivers and checking Microsoft Update and the driver library for newer versions.
              </p>
            </div>
          ) : drivers.length === 0 ? (
            <div
              role="alert"
              className="relative z-10 my-auto flex flex-col items-center justify-center text-center py-10 px-6 pb-alert-critical rounded-lg max-w-md mx-auto"
            >
              <div className="w-10 h-10 rounded-full bg-red-950/60 border border-red-500/50 flex items-center justify-center text-red-300 mb-3">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div className="text-sm font-semibold text-red-200">
                {specs.wuaStatus === 'unavailable' || specs.wuaError
                  ? "Driver Scan Couldn't Complete"
                  : 'No Drivers Detected'}
              </div>
              <p className="text-xs text-slate-300 mt-1.5 leading-relaxed">
                {specs.wuaError ||
                  "Windows didn't return any installed driver records. Try clicking the rescan button in the top bar."}
              </p>
            </div>
          ) : (
            <div className="relative z-10 my-auto flex flex-col items-center justify-center text-center py-10 px-6 pb-alert-ok rounded-lg max-w-md mx-auto">
              <div className="w-10 h-10 rounded-full bg-teal-950/60 border border-teal-400/45 flex items-center justify-center text-teal-300 mb-3">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div className="text-sm font-semibold text-teal-200">
                {specs.wuaStatus === 'unavailable' && specs.catalogStatus === 'unavailable' && !specs.sdioScanRan
                  ? `Found ${drivers.length} Installed Drivers`
                  : `All ${drivers.length} Drivers Are Up to Date`}
              </div>
              <p className="text-xs text-slate-300 mt-1.5 leading-relaxed">
                {specs.wuaStatus === 'unavailable' && specs.catalogStatus === 'unavailable' && !specs.sdioScanRan
                  ? `We couldn't reach Microsoft's update servers right now (${specs.wuaError || 'offline'}). Check your internet connection or click below to view your installed devices.`
                  : 'Everything looks good — no newer driver updates were found for your PC. You can view all installed devices below.'}
              </p>
              <button
                type="button"
                onClick={() => onToggleShowUpToDate(true)}
                className="mt-4 px-3.5 py-1.5 rounded text-xs pb-btn-action cursor-pointer"
              >
                Show all {drivers.length} devices
              </button>
            </div>
          )
        ) : (
          <div className="relative z-10 flex flex-col gap-7 my-auto py-1">
            {tiers.map((tierDrivers, tierIdx) => (
              <div
                key={`tier-${tierIdx}`}
                className={`grid gap-3.5 ${
                  tierDrivers.length === 1
                    ? 'grid-cols-1 max-w-sm mx-auto w-full'
                    : tierDrivers.length === 2
                    ? 'grid-cols-1 md:grid-cols-2 max-w-3xl mx-auto w-full'
                    : 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3 w-full'
                }`}
              >
                {tierDrivers.map((node) => {
                  const isSelected = node.id === selectedNodeId;
                  const isOutdated = node.severity !== 'up_to_date';
                  const isCritical = node.severity === 'critical';
                  const parentDriver = node.parentId ? driverById.get(node.parentId) : undefined;
                  const visibleParentName =
                    parentDriver && visibleIdSet.has(parentDriver.id) ? parentDriver.busLane : null;

                  return (
                    <div
                      key={node.id}
                      ref={(el) => {
                        nodeRefs.current[node.id] = el;
                      }}
                      onClick={() => onSelectNode(node.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectNode(node.id);
                        }
                      }}
                      className={`group relative rounded-lg p-3.5 transition-all cursor-pointer select-none border ${
                        isSelected
                          ? 'bg-[#0B1624] border-[#38BDF8] shadow-[0_0_18px_rgba(56,189,248,0.16)]'
                          : isCritical
                          ? 'bg-[#0A131F]/95 border-red-500/40 border-l-4 border-l-red-500 hover:border-red-400/70 hover:bg-[#0B1624]'
                          : 'bg-[#0A131F]/95 border-sky-500/25 hover:border-sky-400/50 hover:bg-[#0B1624]'
                      }`}
                    >
                      {/* Top Row: Color-blind-safe status icon + category + staging toggle checkbox */}
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {isCritical ? (
                            <ShieldAlert
                              className="w-3.5 h-3.5 text-red-400 shrink-0"
                              aria-label="Security update"
                            />
                          ) : isOutdated ? (
                            <AlertTriangle
                              className="w-3.5 h-3.5 text-amber-300 shrink-0"
                              aria-label="Update available"
                            />
                          ) : (
                            <CheckCircle2
                              className="w-3.5 h-3.5 text-teal-300 shrink-0"
                              aria-label="Up to date"
                            />
                          )}
                          <span className={`${expertMode ? 'font-mono text-[11px]' : 'text-xs'} font-semibold text-slate-300 truncate`}>
                            {expertMode ? node.busLane : getPlainCategoryLabel(node.category, node.name)}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {isCritical && (
                            <span className="px-1.5 py-0.5 rounded pb-badge-critical text-[10px] font-semibold leading-none">
                              Security
                            </span>
                          )}
                          <button
                            type="button"
                            disabled={!isOutdated}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (isOutdated) onToggleStage(node.id);
                            }}
                            title={
                              !isOutdated
                                ? 'Already up to date'
                                : node.staged
                                ? 'Selected to update (click to deselect)'
                                : 'Not selected (click to include in update)'
                            }
                            aria-label={`Select ${node.name} to update`}
                            className={`w-4 h-4 rounded-sm border flex items-center justify-center transition-colors shrink-0 ${
                              !isOutdated
                                ? 'border-teal-500/35 bg-teal-950/40 cursor-default text-teal-300'
                                : node.staged
                                ? 'border-[#38BDF8] bg-[#38BDF8] text-[#070D14] cursor-pointer'
                                : 'border-slate-500 bg-[#070D14] hover:border-slate-300 cursor-pointer'
                            }`}
                          >
                            {(!isOutdated || node.staged) && <Check className="w-3 h-3 stroke-[3]" />}
                          </button>
                        </div>
                      </div>

                      {/* Human-readable Hardware Name */}
                      <div
                        className="text-[13px] font-semibold text-white truncate mb-1"
                        title={node.name}
                      >
                        {node.name}
                      </div>

                      {/* Upstream Bus Link Caption (Advanced mode only) */}
                      {expertMode && (
                        <div className="flex items-center gap-1.5 font-mono text-[10px] text-slate-400 mb-2 truncate">
                          <Link2 className="w-3 h-3 text-slate-500 shrink-0" />
                          <span className="truncate">
                            {visibleParentName ? `Connected via ${visibleParentName}` : 'Direct CPU connection'}
                          </span>
                        </div>
                      )}

                      {/* Monospace Version Delta */}
                      <div className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums pt-2 border-t border-slate-700/50">
                        {isOutdated ? (
                          <div className="flex items-center gap-1.5 truncate">
                            <span className="text-slate-400">{node.shortInstalledVersion}</span>
                            <span className="text-slate-500">&rarr;</span>
                            <span
                              className={`font-semibold ${
                                isCritical ? 'text-red-300' : 'text-amber-200'
                              }`}
                            >
                              {node.shortLatestVersion}
                            </span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 text-teal-300">
                            <span>{node.shortInstalledVersion}</span>
                            <span className="font-sans text-[11px] font-medium opacity-90">Up to date</span>
                          </div>
                        )}

                        {expertMode && (
                          <span className="text-[10px] text-slate-500 shrink-0">{node.infFile}</span>
                        )}
                      </div>

                      {expertMode && (
                        <div className="mt-1.5 pt-1.5 border-t border-slate-700/40 flex items-center justify-between gap-2 font-mono text-[9px] text-slate-400">
                          <span className="truncate">
                            {node.sdioBestMatch
                              ? node.sdioBestMatch.packName
                              : node.sdioExpert?.candidates?.[0]?.packName || node.hardwareId}
                          </span>
                          <span className="shrink-0 text-slate-300">
                            {node.installSource === 'sdio_pack'
                              ? 'Driver Library'
                              : node.installSource === 'windows_update'
                              ? 'Windows Update'
                              : node.installSource === 'ms_catalog'
                              ? 'MS Catalog'
                              : 'Installed'}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Bottom Legend Bar (Color-blind-safe icons + labels) */}
      <footer className="h-11 shrink-0 px-5 bg-[#0A131F] border-t border-sky-500/25 flex items-center justify-between gap-4 text-xs select-none">
        <div className="flex items-center gap-5 overflow-x-auto">
          <div className="flex items-center gap-1.5 whitespace-nowrap">
            <ShieldAlert className="w-3.5 h-3.5 text-red-400 shrink-0" />
            <span className="text-slate-200">Security Update</span>
          </div>
          <div className="flex items-center gap-1.5 whitespace-nowrap">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
            <span className="text-slate-200">Update Available</span>
          </div>
          <div className="flex items-center gap-1.5 whitespace-nowrap">
            <CheckCircle2 className="w-3.5 h-3.5 text-teal-300 shrink-0" />
            <span className="text-slate-200">Up to Date</span>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {!isElectron && (
            <button
              type="button"
              onClick={onOpenWmiModal}
              className="hidden sm:inline-flex h-7 px-2.5 items-center gap-1.5 rounded pb-btn-secondary text-xs cursor-pointer"
              title="Import a saved PC driver list"
            >
              <Terminal className="w-3.5 h-3.5" />
              <span>Manual Import</span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleAutoRestore}
            aria-pressed={autoRestoreArmed}
            className={`h-7 px-2.5 inline-flex items-center gap-1.5 rounded text-xs cursor-pointer ${
              autoRestoreArmed ? 'pb-btn-secondary' : 'pb-btn-caution-outline'
            }`}
            title="Save a Windows System Restore point before updating so you can undo changes if needed"
          >
            {autoRestoreArmed ? (
              <ShieldCheck className="w-3.5 h-3.5 text-teal-300 shrink-0" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>Safety Restore Point:</span>
            <span className={autoRestoreArmed ? 'text-teal-300 font-semibold' : 'font-semibold'}>
              {autoRestoreArmed ? 'On' : 'Off'}
            </span>
          </button>
        </div>
      </footer>
    </section>
  );
};
