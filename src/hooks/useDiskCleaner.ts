/**
 * @fileoverview Stateful React hook encapsulating Section 3 (Disk Usage & Safe
 * Cleaner) scanning, allowlisted category & item selection, read-only folder
 * usage analysis, preview-first dry-run calculations, and live cleanup execution.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CleanupCategoryId,
  DiskCleanupResult,
  DiskProgressEvent,
  DiskScanPayload,
  FolderUsageNode,
} from '../types/disk';
import {
  buildCleanupRequest,
  computeCleanupSelectionSummary,
  getDefaultSelectedCategoryIds,
  getDefaultSelectedItemIds,
  getPreviewDiskScanPayload,
  getPreviewFolderUsage,
  runPreviewDiskCleanup,
  type CleanupSelectionSummary,
} from '../services/diskCleanerService';

export interface UseDiskCleanerOptions {
  autoScan?: boolean;
}

export interface DiskCleanerController {
  isElectron: boolean;
  payload: DiskScanPayload | null;
  isScanning: boolean;
  scanError: string | null;
  selectedCategoryIds: CleanupCategoryId[];
  selectedItemIds: Partial<Record<CleanupCategoryId, string[]>>;
  selectionSummary: CleanupSelectionSummary;
  folderUsage: FolderUsageNode | null;
  analyzingFolderPath: string | null;
  isAnalyzingFolder: boolean;
  folderError: string | null;
  isDryRunning: boolean;
  isCleaning: boolean;
  progressEvents: DiskProgressEvent[];
  lastDryRunResult: DiskCleanupResult | null;
  lastCleanupResult: DiskCleanupResult | null;
  runDiskScan: () => Promise<DiskScanPayload | null>;
  toggleCategory: (categoryId: CleanupCategoryId) => void;
  toggleCategoryItem: (categoryId: CleanupCategoryId, itemId: string) => void;
  selectSafeDefaults: () => void;
  clearSelection: () => void;
  analyzeFolder: (rootPath: string, maxDepth?: number) => Promise<FolderUsageNode | null>;
  clearFolderUsage: () => void;
  runDryRun: () => Promise<DiskCleanupResult | null>;
  executeCleanup: () => Promise<DiskCleanupResult | null>;
  clearCleanupResults: () => void;
}

export function useDiskCleaner(options: UseDiskCleanerOptions = {}): DiskCleanerController {
  const { autoScan = true } = options;
  const isElectron = typeof window !== 'undefined' && !!window.electronAPI?.isElectron;

  const [payload, setPayload] = useState<DiskScanPayload | null>(null);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const [selectedCategoryIds, setSelectedCategoryIds] = useState<CleanupCategoryId[]>([]);
  const [selectedItemIds, setSelectedItemIds] = useState<
    Partial<Record<CleanupCategoryId, string[]>>
  >({});

  const [folderUsage, setFolderUsage] = useState<FolderUsageNode | null>(null);
  const [analyzingFolderPath, setAnalyzingFolderPath] = useState<string | null>(null);
  const [isAnalyzingFolder, setIsAnalyzingFolder] = useState<boolean>(false);
  const [folderError, setFolderError] = useState<string | null>(null);

  const [isDryRunning, setIsDryRunning] = useState<boolean>(false);
  const [isCleaning, setIsCleaning] = useState<boolean>(false);
  const [progressEvents, setProgressEvents] = useState<DiskProgressEvent[]>([]);
  const [lastDryRunResult, setLastDryRunResult] = useState<DiskCleanupResult | null>(null);
  const [lastCleanupResult, setLastCleanupResult] = useState<DiskCleanupResult | null>(null);

  const scanSeqRef = useRef(0);
  const folderSeqRef = useRef(0);

  // Subscribe to streaming main-process cleanup progress events.
  useEffect(() => {
    if (!isElectron || !window.electronAPI?.onDiskProgress) return;
    const unsubscribe = window.electronAPI.onDiskProgress((event) => {
      setProgressEvents((prev) => [...prev.slice(-199), event]);
    });
    return unsubscribe;
  }, [isElectron]);

  const runDiskScan = useCallback(async (): Promise<DiskScanPayload | null> => {
    const seq = ++scanSeqRef.current;
    setIsScanning(true);
    setScanError(null);

    try {
      let result: DiskScanPayload;
      if (isElectron && window.electronAPI?.scanDiskUsage) {
        result = await window.electronAPI.scanDiskUsage();
      } else {
        result = getPreviewDiskScanPayload();
      }

      if (seq !== scanSeqRef.current) return null;
      setPayload(result);
      setSelectedCategoryIds(getDefaultSelectedCategoryIds(result.categories));
      setSelectedItemIds(getDefaultSelectedItemIds(result.categories));
      setLastDryRunResult(null);
      if (result.error) {
        setScanError(result.error);
      }
      return result;
    } catch (err) {
      if (seq !== scanSeqRef.current) return null;
      const message = err instanceof Error ? err.message : "Disk scan couldn't complete.";
      setScanError(message);
      return null;
    } finally {
      if (seq === scanSeqRef.current) {
        setIsScanning(false);
      }
    }
  }, [isElectron]);

  const toggleCategory = useCallback((categoryId: CleanupCategoryId) => {
    setLastDryRunResult(null);
    setSelectedCategoryIds((prev) =>
      prev.includes(categoryId) ? prev.filter((id) => id !== categoryId) : [...prev, categoryId]
    );
  }, []);

  const toggleCategoryItem = useCallback(
    (categoryId: CleanupCategoryId, itemId: string) => {
      setLastDryRunResult(null);
      setSelectedItemIds((prev) => {
        const current = prev[categoryId] ?? [];
        const next = current.includes(itemId)
          ? current.filter((id) => id !== itemId)
          : [...current, itemId];
        return { ...prev, [categoryId]: next };
      });
    },
    []
  );

  const selectSafeDefaults = useCallback(() => {
    if (!payload) return;
    setLastDryRunResult(null);
    setSelectedCategoryIds(getDefaultSelectedCategoryIds(payload.categories));
    setSelectedItemIds(getDefaultSelectedItemIds(payload.categories));
  }, [payload]);

  const clearSelection = useCallback(() => {
    setLastDryRunResult(null);
    setSelectedCategoryIds([]);
  }, []);

  const analyzeFolder = useCallback(
    async (rootPath: string, maxDepth = 2): Promise<FolderUsageNode | null> => {
      const trimmed = rootPath.trim();
      if (!trimmed) return null;

      const seq = ++folderSeqRef.current;
      setIsAnalyzingFolder(true);
      setAnalyzingFolderPath(trimmed);
      setFolderError(null);

      try {
        let tree: FolderUsageNode | null;
        if (isElectron && window.electronAPI?.analyzeFolderUsage) {
          tree = await window.electronAPI.analyzeFolderUsage(trimmed, { maxDepth });
        } else {
          tree = getPreviewFolderUsage(trimmed);
        }

        if (seq !== folderSeqRef.current) return null;
        if (!tree) {
          setFolderError(`Couldn't inspect folder "${trimmed}". Make sure the path exists.`);
          setFolderUsage(null);
          return null;
        }
        setFolderUsage(tree);
        return tree;
      } catch (err) {
        if (seq !== folderSeqRef.current) return null;
        const message = err instanceof Error ? err.message : "Couldn't analyze folder size.";
        setFolderError(message);
        setFolderUsage(null);
        return null;
      } finally {
        if (seq === folderSeqRef.current) {
          setIsAnalyzingFolder(false);
        }
      }
    },
    [isElectron]
  );

  const clearFolderUsage = useCallback(() => {
    setFolderUsage(null);
    setAnalyzingFolderPath(null);
    setFolderError(null);
  }, []);

  const runDryRun = useCallback(async (): Promise<DiskCleanupResult | null> => {
    if (!payload) return null;
    const request = buildCleanupRequest(
      payload.categories,
      selectedCategoryIds,
      selectedItemIds,
      true
    );
    if (request.categoryIds.length === 0) return null;

    setIsDryRunning(true);
    setProgressEvents([]);

    try {
      let result: DiskCleanupResult;
      if (isElectron && window.electronAPI?.runDiskCleanup) {
        result = await window.electronAPI.runDiskCleanup(request);
      } else {
        result = runPreviewDiskCleanup(payload, request);
      }
      setLastDryRunResult(result);
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Couldn't calculate cleanup preview.";
      const failed: DiskCleanupResult = {
        success: false,
        dryRun: true,
        totalBytesFreed: 0,
        totalItemsRemoved: 0,
        totalSkippedLocked: 0,
        outcomes: [],
        logs: [message],
        error: message,
      };
      setLastDryRunResult(failed);
      return failed;
    } finally {
      setIsDryRunning(false);
    }
  }, [isElectron, payload, selectedCategoryIds, selectedItemIds]);

  const executeCleanup = useCallback(async (): Promise<DiskCleanupResult | null> => {
    if (!payload) return null;
    const request = buildCleanupRequest(
      payload.categories,
      selectedCategoryIds,
      selectedItemIds,
      false
    );
    if (request.categoryIds.length === 0) return null;

    setIsCleaning(true);
    setProgressEvents([]);
    setLastCleanupResult(null);

    try {
      let result: DiskCleanupResult;
      if (isElectron && window.electronAPI?.runDiskCleanup) {
        result = await window.electronAPI.runDiskCleanup(request);
      } else {
        result = runPreviewDiskCleanup(payload, request);
      }
      setLastCleanupResult(result);
      if (result.success || result.totalItemsRemoved > 0) {
        await runDiskScan();
      }
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Disk cleanup couldn't finish.";
      const failed: DiskCleanupResult = {
        success: false,
        dryRun: false,
        totalBytesFreed: 0,
        totalItemsRemoved: 0,
        totalSkippedLocked: 0,
        outcomes: [],
        logs: [message],
        error: message,
      };
      setLastCleanupResult(failed);
      return failed;
    } finally {
      setIsCleaning(false);
    }
  }, [isElectron, payload, selectedCategoryIds, selectedItemIds, runDiskScan]);

  const clearCleanupResults = useCallback(() => {
    setLastDryRunResult(null);
    setLastCleanupResult(null);
    setProgressEvents([]);
  }, []);

  useEffect(() => {
    if (!autoScan) return;
    void runDiskScan();
    // Run once on mount when autoScan is enabled; manual refreshes call runDiskScan directly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoScan]);

  const selectionSummary = useMemo(
    () =>
      computeCleanupSelectionSummary(
        payload?.categories ?? [],
        selectedCategoryIds,
        selectedItemIds
      ),
    [payload, selectedCategoryIds, selectedItemIds]
  );

  return {
    isElectron,
    payload,
    isScanning,
    scanError,
    selectedCategoryIds,
    selectedItemIds,
    selectionSummary,
    folderUsage,
    analyzingFolderPath,
    isAnalyzingFolder,
    folderError,
    isDryRunning,
    isCleaning,
    progressEvents,
    lastDryRunResult,
    lastCleanupResult,
    runDiskScan,
    toggleCategory,
    toggleCategoryItem,
    selectSafeDefaults,
    clearSelection,
    analyzeFolder,
    clearFolderUsage,
    runDryRun,
    executeCleanup,
    clearCleanupResults,
  };
}
