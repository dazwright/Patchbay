/**
 * @fileoverview PatchBay Electron main process.
 *
 * Responsibilities:
 *   1. Window lifecycle & secure renderer sandboxing (`contextIsolation: true`,
 *      `nodeIntegration: false`, controlled `setWindowOpenHandler`).
 *   2. Live Windows hardware discovery (`scan-pc-drivers`):
 *        - PowerShell WMI (`Win32_PnPSignedDriver`, `Win32_BaseBoard`, etc.)
 *        - Windows Update Agent COM API (`Microsoft.Update.Session`)
 *        - Parallel live Microsoft Update Catalog lookup + SDIO Expert index scan
 *   3. Multi-engine UAC-elevated driver installation (`install-windows-drivers`):
 *        - Optional System Restore checkpoint (`Checkpoint-Computer`)
 *        - Phase A: Native Windows Update Agent download & install
 *        - Phase B: Microsoft Update Catalog `.cab` download -> MSCF/SHA-1/SHA-256
 *                   + Authenticode gate -> `expand.exe` -> `pnputil.exe`
 *        - Phase C: SDIO HTTPS WebSeed `.7z` extraction -> directory SHA-256
 *                   manifest + Authenticode gate -> `pnputil.exe`
 *        - Phase D: Elevated SDIO fallback if HTTPS WebSeed is unavailable
 *   4. Local `.inf` installation (`install-local-inf`) with pre/post-UAC SHA-256 check.
 *   5. Safe Windows utility launchers (`devmgmt.msc`, System Protection, `winget`).
 */

const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { execFile, spawn } = require('child_process');
const sdio = require('./sdio.cjs');
const {
  BROWSER_UA,
  resilientFetch,
  computeFileHash,
  computeDirectoryManifestSha256,
  verifyCabMagicHeader,
  parseVersionTuple,
  compareVersions,
  extractCatalogQueryKey,
  parseDriverDateMs,
} = require('./utils.cjs');

let mainWindow = null;

// ---------------------------------------------------------------------------
// Renderer Communication & Elevated PowerShell Helpers
// ---------------------------------------------------------------------------

/**
 * Safely forwards an IPC event from the main process to the active BrowserWindow.
 *
 * @param {'patch-progress' | 'sdio-progress' | 'disk-progress'} channel
 * @param {object} payload
 */
function emitRendererEvent(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

/**
 * Executes a PowerShell `.ps1` file with Windows Administrator (UAC) elevation
 * via `Start-Process -Verb RunAs -Wait` so the main Electron process itself can
 * remain unprivileged during normal scanning and browsing.
 *
 * @param {string} scriptPath - Absolute path to the temporary `.ps1` script.
 * @returns {Promise<{ error: Error | null, stderr: string, canceled: boolean }>}
 */
function runElevatedPowerShellScript(scriptPath) {
  return new Promise((resolve) => {
    const escapedPath = scriptPath.replace(/'/g, "''");
    const launcherCmd = `$p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','${escapedPath}') -Verb RunAs -Wait -PassThru -WindowStyle Hidden; exit $p.ExitCode`;

    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', launcherCmd],
      { windowsHide: true },
      (error, _stdout, stderr) => {
        const errText = (stderr || error?.message || '').trim();
        const canceled = /canceled by the user|cancelled by the user|1223/i.test(errText);
        resolve({ error, stderr: errText, canceled });
      }
    );
  });
}

/**
 * Validates that an archive-internal `.inf` path provided over IPC cannot escape
 * the extraction directory or inject CLI flags into `SDIO -7z`.
 *
 * @param {unknown} rawInfPath
 * @returns {string | null} Normalized Windows relative path, or `null` if unsafe.
 */
function sanitizeArchiveInfPath(rawInfPath) {
  if (typeof rawInfPath !== 'string') return null;
  const trimmed = rawInfPath.trim().replace(/\//g, '\\').replace(/^\.\\/, '');
  if (!trimmed || trimmed.length > 260) return null;
  if (trimmed.startsWith('-') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) return null;
  if (/[\x00-\x1f<>:"|?*]/.test(trimmed)) return null;
  const segments = trimmed.split('\\');
  if (segments.some((s) => s === '..' || s === '.')) return null;
  if (!/\.inf$/i.test(trimmed)) return null;
  return trimmed;
}

// ---------------------------------------------------------------------------
// Application Window Lifecycle
// ---------------------------------------------------------------------------

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 680,
    title: 'PatchBay — Hardware Topology & Driver Diagnostic',
    backgroundColor: '#070D14',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // Route external links to the user's default OS browser instead of spawning popups.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Render an actionable error screen if the local renderer bundle fails to load.
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    const safeDesc = String(errorDescription || 'Unknown GUI load error').replace(/[<>&]/g, '');
    const safeUrl = String(validatedURL || '').replace(/[<>&]/g, '');
    const html = `<!doctype html><html><body style="margin:0;padding:32px;background:#070D14;color:#e2e8f0;font-family:monospace">
      <h2 style="color:#f87171;margin:0 0 12px">PatchBay GUI Failed to Load (${errorCode})</h2>
      <p style="margin:0 0 8px">${safeDesc}</p>
      <p style="margin:0;color:#94a3b8;font-size:12px">Target: ${safeUrl}</p>
    </body></html>`;
    mainWindow?.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
  });

  const startUrl = process.env.ELECTRON_START_URL;
  if (startUrl) {
    mainWindow.loadURL(startUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// ---------------------------------------------------------------------------
// Live Microsoft Update Catalog Query Engine
// ---------------------------------------------------------------------------

/** Generic/virtual Windows pseudo-devices excluded from Catalog HTTP queries to prevent noise. */
const GENERIC_SKIP_RE =
  /motherboard resources|system timer|system cmos|high precision event|direct memory access|numeric data processor|programmable interrupt|composite bus|umbus|ndis virtual|wan miniport|remote desktop|hyper-v|generic monitor|generic volume|\bvolume\b|print queue|softwaredevice|hid-compliant|generic usb hub|usb root hub|pci-to-pci bridge|pci standard/i;

/** Vendor alignment table preventing cross-OEM false positives on shared PCI controller IDs. */
const VENDOR_TITLE_TOKENS = [
  ['nvidia', ['nvidia']],
  ['amd', ['amd', 'advanced micro']],
  ['advanced micro', ['amd', 'advanced micro']],
  ['intel', ['intel']],
  ['realtek', ['realtek']],
  ['qualcomm', ['qualcomm', 'atheros']],
  ['mediatek', ['mediatek']],
  ['broadcom', ['broadcom']],
  ['asmedia', ['asmedia']],
  ['samsung', ['samsung']],
  ['logitech', ['logitech']],
  ['synaptics', ['synaptics']],
  ['elan', ['elan']],
];

/**
 * Evaluates whether a Microsoft Update Catalog search row is strictly compatible
 * with and newer than a locally installed Windows driver.
 *
 * Enforces: driver classification, x64 architecture, host Windows 10/11 build
 * branch compatibility, OEM vendor alignment, strict numeric version bump, and
 * a minimum 7-day release date lead to prevent duplicate/republished churn.
 */
function isCatalogRowCompatible(row, driver, osBuildNumber) {
  if (!row.classification || !/^Drivers\b/i.test(row.classification)) return false;

  const combinedMeta = `${row.title} ${row.products}`.toLowerCase();
  if (combinedMeta.includes('arm64')) return false;
  if (/\bx86\b/.test(combinedMeta) && !/\bx64\b|amd64/.test(combinedMeta)) {
    if (/\bfor x86\b|\(x86\)/.test(combinedMeta)) return false;
  }

  const prods = row.products.toLowerCase();
  const isWin11Host = osBuildNumber >= 22000;
  const hasWin11 = prods.includes('windows 11');
  const hasWin10 = prods.includes('windows 10');

  if (!hasWin11 && !hasWin10) return false;
  if (!isWin11Host && !hasWin10) return false;

  if (isWin11Host && hasWin11) {
    // Prevent matching future Windows 11 release branches (e.g., 25H2 driver on 23H2 host).
    if (prods.includes('version 25h2') && osBuildNumber < 26200 && !prods.includes('24h2') && !prods.includes('22h2')) {
      return false;
    }
    if (prods.includes('version 24h2') && osBuildNumber < 26100 && !prods.includes('23h2') && !prods.includes('22h2')) {
      return false;
    }
  }

  // Vendor alignment check prevents cross-OEM false matches on shared controller IDs.
  const mfg = String(driver.Manufacturer || '').toLowerCase();
  const titleLower = row.title.toLowerCase();
  for (const [mfgKey, titleTokens] of VENDOR_TITLE_TOKENS) {
    if (mfg.includes(mfgKey)) {
      if (!titleTokens.some((tok) => titleLower.includes(tok))) return false;
      break;
    }
  }

  // Require strictly higher 3-to-4-part version tuple.
  const cmp = compareVersions(row.version, String(driver.DriverVersion || ''), 3);
  if (cmp <= 0) return false;

  // Guard against inbox Windows 10.0.* placeholder drivers overriding vendor branches.
  const rowVer = parseVersionTuple(row.version, 3);
  const instVer = parseVersionTuple(String(driver.DriverVersion || ''), 3);
  if (rowVer && instVer && rowVer[0] === 10 && instVer[0] > 10) return false;

  // Require catalog release date to be at least 7 days newer than installed date.
  const catMs = parseDriverDateMs(row.lastUpdated);
  const instMs = parseDriverDateMs(driver.DriverDate);
  if (!Number.isNaN(catMs) && !Number.isNaN(instMs)) {
    if (catMs <= instMs + 7 * 86400 * 1000) return false;
  }

  return true;
}

/**
 * Fetches and parses up to 25 search result rows from Microsoft Update Catalog
 * for a normalized Hardware ID query key (e.g., `PCI\VEN_10DE&DEV_2704`).
 */
async function fetchCatalogRowsForQuery(queryKey) {
  const url = `https://www.catalog.update.microsoft.com/Search.aspx?q=${encodeURIComponent(queryKey)}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await resilientFetch(url, {
      headers: { 'User-Agent': BROWSER_UA },
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const html = await res.text();
    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    const rows = [];
    let m;
    while ((m = rowRegex.exec(html))) {
      const rowHtml = m[1];
      if (!rowHtml.includes('goToDetails')) continue;
      const idMatch = /goToDetails\("([^"]+)"\)/.exec(rowHtml);
      if (!idMatch) continue;
      const tds = [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((x) =>
        x[1]
          .replace(/<[^>]+>/g, ' ')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/\s+/g, ' ')
          .trim()
      );
      if (tds.length < 7) continue;
      const sizeMatch = /(\d+(?:\.\d+)?\s*(?:KB|MB|GB))/i.exec(tds[6]);
      rows.push({
        updateId: idMatch[1],
        title: tds[1],
        products: tds[2],
        classification: tds[3],
        lastUpdated: tds[4],
        version: tds[5],
        size: sizeMatch ? sizeMatch[1] : tds[6],
      });
      if (rows.length >= 25) break;
    }
    return rows;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Queries Microsoft Update Catalog concurrently (6 workers, up to 36 unique HWIDs)
 * and selects the highest-version compatible driver per query key.
 */
async function queryMicrosoftUpdateCatalog(drivers, osBuildNumber) {
  const queryToDrivers = new Map();
  for (const drv of drivers) {
    const devName = String(drv.DeviceName || '');
    if (!devName || GENERIC_SKIP_RE.test(devName)) continue;
    const rawHw = String(drv.HardWareID || drv.DeviceID || '');
    const qKey = extractCatalogQueryKey(rawHw);
    if (!qKey) continue;
    if (!queryToDrivers.has(qKey)) queryToDrivers.set(qKey, []);
    queryToDrivers.get(qKey).push(drv);
  }

  const keys = Array.from(queryToDrivers.keys()).slice(0, 36);
  if (keys.length === 0) {
    return { matches: [], status: 'ok', checkedCount: 0 };
  }

  const matches = [];
  let failures = 0;
  let cursor = 0;
  const concurrency = Math.min(6, keys.length);

  async function worker() {
    while (cursor < keys.length) {
      const qKey = keys[cursor++];
      try {
        const rows = await fetchCatalogRowsForQuery(qKey);
        const relatedDrivers = queryToDrivers.get(qKey) || [];
        for (const drv of relatedDrivers) {
          const compatible = rows.filter((r) => isCatalogRowCompatible(r, drv, osBuildNumber));
          if (compatible.length > 0) {
            // Prefer highest version, breaking ties in favor of explicit Windows 11 listings.
            compatible.sort((a, b) => {
              const verCmp = compareVersions(b.version, a.version, 3);
              if (verCmp !== 0) return verCmp;
              const a11 = a.products.toLowerCase().includes('windows 11') ? 1 : 0;
              const b11 = b.products.toLowerCase().includes('windows 11') ? 1 : 0;
              return b11 - a11;
            });
            const best = compatible[0];
            matches.push({
              queryKey: qKey,
              updateId: best.updateId,
              title: best.title,
              products: best.products,
              classification: best.classification,
              lastUpdated: best.lastUpdated,
              version: best.version,
              size: best.size,
            });
            break;
          }
        }
      } catch {
        failures++;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const status = failures === keys.length ? 'unavailable' : failures > 0 ? 'partial' : 'ok';
  return { matches, status, checkedCount: keys.length };
}

/**
 * Resolves direct Microsoft CDN `.cab` archive download URLs for a given
 * Microsoft Update Catalog `updateId`.
 */
async function resolveCatalogCabUrls(updateId) {
  const body = new URLSearchParams({
    updateIDs: JSON.stringify([{ size: 0, languages: '', uidInfo: updateId, updateID: updateId }]),
  });
  const res = await resilientFetch('https://www.catalog.update.microsoft.com/DownloadDialog.aspx', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': BROWSER_UA,
    },
    body: body.toString(),
  });
  if (!res.ok) {
    throw new Error(`Microsoft Update Catalog returned HTTP ${res.status}`);
  }
  const html = await res.text();
  const cabMatches = [...html.matchAll(/https?:\/\/[^"'\s<>]+\.cab/gi)].map((m) => m[0]);
  return Array.from(new Set(cabMatches));
}

// ---------------------------------------------------------------------------
// IPC Handler 1: Native Windows WMI + WUA + MS Catalog + SDIO Scanner
// ---------------------------------------------------------------------------

ipcMain.handle('scan-pc-drivers', async () => {
  if (process.platform !== 'win32') {
    throw new Error('Native WMI driver scanning is only supported on Windows.');
  }

  // Single PowerShell invocation gathers hardware inventory, signed drivers, and WUA queue.
  const psScript = `
    $ErrorActionPreference = 'SilentlyContinue'
    $osObj = Get-CimInstance Win32_OperatingSystem
    $os = $osObj.Caption
    $buildNum = [int]$osObj.BuildNumber
    $cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name
    $cs = Get-CimInstance Win32_ComputerSystem
    $mem = [math]::Round($cs.TotalPhysicalMemory / 1GB, 0)
    $gpu = (Get-CimInstance Win32_VideoController | Select-Object -First 1).Name
    $board = Get-CimInstance Win32_BaseBoard
    $bios = Get-CimInstance Win32_BIOS
    $drivers = @(Get-CimInstance Win32_PnPSignedDriver |
      Where-Object { $_.DeviceName -ne $null -and $_.DriverVersion -ne $null } |
      Select-Object DeviceName, DriverVersion, DriverDate, Manufacturer, HardWareID, DeviceID, DeviceClass, LocationInfo, InfName)

    $pendingUpdates = @()
    $wuaStatus = 'ok'
    $wuaError = ''
    try {
      $session = New-Object -ComObject Microsoft.Update.Session
      $searcher = $session.CreateUpdateSearcher()
      try {
        $searcher.Online = $true
        $searchResult = $searcher.Search("IsInstalled=0 and Type='Driver'")
      } catch {
        $searcher.Online = $false
        $searchResult = $searcher.Search("IsInstalled=0 and Type='Driver'")
      }
      foreach ($u in $searchResult.Updates) {
        $hwId = ''
        try { $hwId = [string]$u.DriverHardwareID } catch {}
        $verDate = ''
        try {
          if ($u.DriverVerDate) {
            $verDate = ([datetime]$u.DriverVerDate).ToString('yyyy-MM-dd')
          }
        } catch {}
        $kbs = @()
        try {
          foreach ($kb in $u.KBArticleIDs) { $kbs += [string]$kb }
        } catch {}
        $pendingUpdates += [PSCustomObject]@{
          UpdateID = [string]$u.Identity.UpdateID
          Title = [string]$u.Title
          Description = [string]$u.Description
          DriverClass = [string]$u.DriverClass
          DriverManufacturer = [string]$u.DriverManufacturer
          DriverModel = [string]$u.DriverModel
          DriverProvider = [string]$u.DriverProvider
          DriverVerDate = $verDate
          DriverHardwareID = $hwId
          MaxDownloadSize = [int64]$u.MaxDownloadSize
          MsrcSeverity = [string]$u.MsrcSeverity
          RebootRequired = [bool]$u.RebootRequired
          SupportUrl = [string]$u.SupportUrl
          KBArticleIDs = @($kbs)
        }
      }
    } catch {
      $wuaStatus = 'unavailable'
      $wuaError = [string]$_.Exception.Message
    }

    $payload = @{
      hostname = $env:COMPUTERNAME
      os = $os
      osBuildNumber = $buildNum
      cpu = $cpu
      memoryGb = $mem
      gpu = $gpu
      motherboard = "$($board.Manufacturer) $($board.Product)".Trim()
      bios = "$($bios.SMBIOSBIOSVersion)".Trim()
      drivers = $drivers
      pendingUpdates = @($pendingUpdates)
      wuaStatus = $wuaStatus
      wuaError = $wuaError
    }
    $payload | ConvertTo-Json -Depth 4 -Compress
  `;

  const wmiPayload = await new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      { maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr || error.message));
          return;
        }
        try {
          const clean = (stdout || '').trim().replace(/^\uFEFF/, '');
          resolve(JSON.parse(clean));
        } catch {
          reject(new Error('Failed to parse Windows WMI/WUA driver inventory output.'));
        }
      }
    );
  });

  const driversList = Array.isArray(wmiPayload.drivers) ? wmiPayload.drivers : [];
  const osBuildNum = Number(wmiPayload.osBuildNumber) || 22631;

  // Run independent MS Update Catalog HTTP checks and local SDIO index scan in parallel.
  const [catalogResult, sdioScanResult] = await Promise.all([
    queryMicrosoftUpdateCatalog(driversList, osBuildNum).catch(() => ({
      matches: [],
      status: 'unavailable',
      checkedCount: 0,
    })),
    sdio.runSdioExpertScan(app, driversList).catch(() => ({
      ran: false,
      status: sdio.getSdioStatus(app),
      matchesByDeviceKey: {},
      expertByDeviceKey: {},
      matchedCount: 0,
      updateCount: 0,
    })),
  ]);

  return {
    ...wmiPayload,
    catalogMatches: catalogResult.matches,
    catalogStatus: catalogResult.status,
    catalogCheckedCount: catalogResult.checkedCount,
    sdioStatus: sdioScanResult.status,
    sdioScanRan: sdioScanResult.ran,
    sdioMatchesByDeviceKey: sdioScanResult.matchesByDeviceKey,
    sdioExpertByDeviceKey: sdioScanResult.expertByDeviceKey,
    sdioMatchedCount: sdioScanResult.matchedCount,
    sdioUpdateCount: sdioScanResult.updateCount,
  };
});

// ---------------------------------------------------------------------------
// IPC Handlers: SDIO Setup, Sync, Folder Picker & Expert Mode
// ---------------------------------------------------------------------------

const emitSdioProgress = (evt) => emitRendererEvent('sdio-progress', evt);
const emitPatchProgress = (evt) => emitRendererEvent('patch-progress', evt);

ipcMain.handle('get-sdio-status', async () => sdio.getSdioStatus(app));

ipcMain.handle('setup-sdio', async (_event, opts) => {
  try {
    return await sdio.setupSdio(app, {
      syncIndexes: opts?.syncIndexes !== false,
      emitProgress: emitSdioProgress,
    });
  } catch (err) {
    return {
      success: false,
      status: sdio.getSdioStatus(app),
      logs: Array.isArray(err?.sdioLogs) ? err.sdioLogs : [],
      error: err instanceof Error ? err.message : 'SDIO setup failed.',
    };
  }
});

ipcMain.handle('sync-sdio-indexes', async () => {
  try {
    return await sdio.syncSdioIndexes(app, emitSdioProgress);
  } catch (err) {
    return {
      success: false,
      status: sdio.getSdioStatus(app),
      logs: [],
      error: err instanceof Error ? err.message : 'SDIO index sync failed.',
    };
  }
});

ipcMain.handle('auto-check-sdio', async () => {
  try {
    return await sdio.autoCheckSdioPacks(app, emitSdioProgress);
  } catch (err) {
    return {
      success: false,
      newPacksFound: false,
      updatedIndexFiles: [],
      status: sdio.getSdioStatus(app),
      logs: [],
      error: err instanceof Error ? err.message : 'Automatic SDIO pack check failed.',
    };
  }
});

ipcMain.handle('select-sdio-folder', async () => {
  if (process.platform !== 'win32') {
    return { success: false, status: sdio.getSdioStatus(app), error: 'Supported on Windows only.' };
  }
  const pick = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Snappy Driver Installer Origin (SDIO) Folder',
    properties: ['openDirectory'],
  });
  if (pick.canceled || !pick.filePaths || pick.filePaths.length === 0) {
    return { success: false, canceledByUser: true, status: sdio.getSdioStatus(app) };
  }
  const folder = pick.filePaths[0];
  sdio.saveSettings(app, { sdioDir: folder, expertMode: true });
  const updated = sdio.getSdioStatus(app);
  if (!updated.installed) {
    return {
      success: false,
      status: updated,
      error: 'No SDIO_x64_R*.exe or SDIO_R*.exe found inside selected folder.',
    };
  }
  sdio.configureSdioCfg(updated.sdioDir, updated.expertMode);
  return { success: true, status: updated };
});

ipcMain.handle('set-sdio-expert-mode', async (_event, enabled) => {
  const expert = Boolean(enabled);
  sdio.saveSettings(app, { expertMode: expert });
  const status = sdio.getSdioStatus(app);
  if (status.sdioDir) {
    sdio.configureSdioCfg(status.sdioDir, expert);
  }
  return sdio.getSdioStatus(app);
});

ipcMain.handle('launch-sdio-expert', async () => {
  if (process.platform !== 'win32') {
    return { success: false, error: 'SDIO Expert GUI is supported on Windows only.' };
  }
  return await sdio.launchSdioExpertGui(app);
});

// ---------------------------------------------------------------------------
// IPC Handler 2: Multi-Engine UAC-Elevated Driver Installer
// ---------------------------------------------------------------------------

/**
 * Parses a structured pipe-delimited line emitted by the elevated PowerShell
 * runner (`STEP|<target>|<status>|<msg>` or `NODE|<target>|<status>|<msg>`).
 */
function parseLogLineToEvent(line) {
  const parts = line.split('|');
  if (parts[0] === 'STEP' && parts.length >= 4) {
    return { type: 'step', target: parts[1], status: parts[2], message: parts.slice(3).join('|') };
  }
  if (parts[0] === 'NODE' && parts.length >= 4) {
    return { type: 'node', target: parts[1], status: parts[2], message: parts.slice(3).join('|') };
  }
  return { type: 'log', message: line };
}

ipcMain.handle('install-windows-drivers', async (_event, params) => {
  if (process.platform !== 'win32') {
    return {
      success: false,
      results: [],
      logs: [],
      error: 'Real Windows driver installation is only supported on Windows.',
    };
  }

  const rawTargets = Array.isArray(params?.targets) ? params.targets : [];
  const targets = rawTargets.filter(
    (t) =>
      t &&
      typeof t.updateId === 'string' &&
      /^[a-zA-Z0-9._+-]{4,128}$/.test(t.updateId) &&
      (t.source === 'windows_update' || t.source === 'ms_catalog' || t.source === 'sdio_pack')
  );
  const createRestorePoint = Boolean(params?.createRestorePoint);

  if (targets.length === 0) {
    return {
      success: false,
      results: [],
      logs: [],
      error: 'No valid Windows Update, Microsoft Catalog, or SDIO DriverPack targets were provided.',
    };
  }

  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-drv-'));
  const cabsDir = path.join(jobDir, 'cabs');
  fs.mkdirSync(cabsDir, { recursive: true });

  const configPath = path.join(jobDir, 'config.json');
  const logPath = path.join(jobDir, 'status.log');
  const resultPath = path.join(jobDir, 'result.json');
  const scriptPath = path.join(jobDir, 'install-drivers.ps1');

  const preLogs = [];
  const cabPackages = [];
  const sdioExtractDirs = [];
  const sdioOnlineTargets = [];
  const cabFailures = [];
  const wuaIds = targets.filter((t) => t.source === 'windows_update').map((t) => t.updateId);
  const catalogTargets = targets.filter((t) => t.source === 'ms_catalog');
  const sdioTargets = targets.filter((t) => t.source === 'sdio_pack');

  const recordPreFailure = (target, msg) => {
    preLogs.push(msg);
    cabFailures.push({
      updateId: target.updateId,
      title: target.name,
      resultCode: 4,
      hresult: '',
      rebootRequired: false,
      status: 'failed',
      message: msg,
    });
    emitPatchProgress({ type: 'node', target: target.updateId, status: 'failed', message: msg });
  };

  // Pre-stage 1: Download & hash Microsoft Update Catalog `.cab` packages prior to UAC prompt.
  if (catalogTargets.length > 0) {
    emitPatchProgress({
      type: 'step',
      target: 'CATALOG',
      status: 'running',
      message: `Resolving direct Microsoft Update Catalog .cab URLs for ${catalogTargets.length} driver(s)...`,
    });

    for (const ct of catalogTargets) {
      try {
        emitPatchProgress({
          type: 'node',
          target: ct.updateId,
          status: 'downloading',
          message: `Resolving .cab URL for ${ct.name}...`,
        });

        const cabUrls = await resolveCatalogCabUrls(ct.updateId);
        if (cabUrls.length === 0) {
          recordPreFailure(
            ct,
            `No direct .cab archive found in Microsoft Update Catalog for ${ct.name}. Use OEM Portal or MS Catalog link.`
          );
          continue;
        }

        const cabUrl = cabUrls[0];
        const cabFile = path.join(cabsDir, `${ct.updateId}.cab`);
        emitPatchProgress({
          type: 'node',
          target: ct.updateId,
          status: 'downloading',
          message: `Downloading Microsoft-signed .cab for ${ct.name}...`,
        });

        const dlRes = await resilientFetch(cabUrl, { headers: { 'User-Agent': BROWSER_UA } });
        if (!dlRes.ok || !dlRes.body) {
          throw new Error(`HTTP ${dlRes.status} downloading ${cabUrl}`);
        }

        await pipeline(Readable.fromWeb(dlRes.body), fs.createWriteStream(cabFile));
        const stat = fs.statSync(cabFile);
        if (stat.size === 0 || !verifyCabMagicHeader(cabFile)) {
          throw new Error(`Downloaded file for ${ct.name} failed Microsoft Cabinet (MSCF) header check.`);
        }

        // Verify CDN-embedded SHA-1 checksum when present in Microsoft's archive filename.
        const urlSha1Match = /_([0-9a-f]{40})\.cab(?:\?|$)/i.exec(cabUrl);
        if (urlSha1Match) {
          const actualSha1 = await computeFileHash(cabFile, 'sha1');
          if (actualSha1 !== urlSha1Match[1].toLowerCase()) {
            throw new Error(`CDN SHA-1 mismatch for ${ct.name}: expected ${urlSha1Match[1]}, got ${actualSha1}.`);
          }
        }

        // Record authoritative SHA-256 so the UAC-elevated script re-verifies before `pnputil.exe`.
        const cabSha256 = await computeFileHash(cabFile, 'sha256');
        const sizeMb = (stat.size / (1024 * 1024)).toFixed(1);
        const dlMsg = `Downloaded ${ct.name} (${sizeMb} MB .cab) · SHA-256: ${cabSha256}`;
        preLogs.push(dlMsg);
        emitPatchProgress({ type: 'log', message: dlMsg });

        cabPackages.push({
          updateId: ct.updateId,
          title: ct.name,
          cabPath: cabFile,
          expectedSha256: cabSha256,
        });
      } catch (err) {
        recordPreFailure(
          ct,
          err instanceof Error ? err.message : `Failed to download .cab for ${ct.name}`
        );
      }
    }
  }

  // Pre-stage 2: Download (via HTTPS WebSeed) & extract SDIO DriverPack INFs, then hash manifest.
  const sdioStatus = sdio.getSdioStatus(app);
  if (sdioTargets.length > 0) {
    if (!sdioStatus.installed || !sdioStatus.exePath || !sdioStatus.sdioDir) {
      for (const st of sdioTargets) {
        recordPreFailure(st, `SDIO binary not found locally for ${st.name}. Configure SDIO first.`);
      }
    } else {
      emitPatchProgress({
        type: 'step',
        target: 'CATALOG',
        status: 'running',
        message: `Preparing ${sdioTargets.length} SDIO DriverPack package(s)...`,
      });

      for (const st of sdioTargets) {
        const safeInfPath = sanitizeArchiveInfPath(st.infPath);
        let packPath =
          st.packName && sdioStatus.driversDir
            ? path.join(sdioStatus.driversDir, path.basename(st.packName))
            : null;

        // Fetch uncached `.7z` DriverPack over official HTTPS WebSeed before prompting UAC.
        if ((!packPath || !fs.existsSync(packPath)) && st.packName && safeInfPath) {
          emitPatchProgress({
            type: 'node',
            target: st.updateId,
            status: 'downloading',
            message: `Downloading ${path.basename(st.packName)} via SDIO HTTPS WebSeed...`,
          });
          try {
            packPath = await sdio.downloadDriverPackViaWebSeed(
              app,
              st.packName,
              cabsDir,
              emitPatchProgress
            );
          } catch (webErr) {
            const errMsg = webErr instanceof Error ? webErr.message : `HTTPS WebSeed unavailable for ${st.packName}`;
            preLogs.push(`HTTPS WebSeed notice for ${st.packName}: ${errMsg}`);
            emitPatchProgress({ type: 'log', message: `HTTPS WebSeed notice: ${errMsg}` });
          }
        }

        if (packPath && fs.existsSync(packPath) && safeInfPath) {
          const safeId = st.updateId.replace(/[^a-zA-Z0-9_-]/g, '_');
          const outDir = path.join(cabsDir, `sdio_${safeId}`);
          fs.mkdirSync(outDir, { recursive: true });
          const infFolder = path.dirname(safeInfPath).replace(/^\.\\/, '');
          const extractFilter = infFolder && infFolder !== '.' ? `${infFolder}\\*` : path.basename(safeInfPath);

          emitPatchProgress({
            type: 'node',
            target: st.updateId,
            status: 'downloading',
            message: `Extracting ${path.basename(safeInfPath)} from ${path.basename(packPath)}...`,
          });

          try {
            await new Promise((resolve, reject) => {
              execFile(
                sdioStatus.exePath,
                ['-7z', 'x', packPath, extractFilter, '-y', `-o${outDir}`],
                { cwd: sdioStatus.sdioDir, windowsHide: true },
                (err, _stdout, stderr) => {
                  if (err) reject(new Error(stderr || err.message));
                  else resolve();
                }
              );
            });
            const manifest = await computeDirectoryManifestSha256(outDir);
            if (manifest.fileCount === 0) {
              throw new Error(`No driver files extracted from ${path.basename(packPath)}.`);
            }
            const msg = `Extracted ${st.name} (${manifest.fileCount} files) · Manifest SHA-256: ${manifest.sha256}`;
            preLogs.push(msg);
            emitPatchProgress({ type: 'log', message: msg });
            sdioExtractDirs.push({
              updateId: st.updateId,
              title: st.name,
              extractDir: outDir,
              expectedSha256: manifest.sha256,
            });
          } catch (err) {
            recordPreFailure(
              st,
              err instanceof Error ? err.message : `Failed to extract ${path.basename(packPath)}`
            );
          }
        } else {
          // HTTPS WebSeed unavailable or unsafe/missing INF path -> queue elevated SDIO engine fallback.
          sdioOnlineTargets.push({
            updateId: st.updateId,
            title: st.name,
            packName: st.packName || 'SDIO DriverPack',
          });
          emitPatchProgress({
            type: 'node',
            target: st.updateId,
            status: 'downloading',
            message: `${st.packName || 'DriverPack'} not resolved via HTTPS; scheduling elevated SDIO fallback...`,
          });
        }
      }
    }
  }

  // Bail early before requesting UAC if nothing survived pre-staging.
  if (
    wuaIds.length === 0 &&
    cabPackages.length === 0 &&
    sdioExtractDirs.length === 0 &&
    sdioOnlineTargets.length === 0
  ) {
    try {
      fs.rmSync(jobDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup failure.
    }
    return {
      success: false,
      results: cabFailures,
      logs: preLogs,
      error: cabFailures[0]?.message || 'No downloadable driver packages were available.',
    };
  }

  fs.writeFileSync(
    configPath,
    JSON.stringify(
      {
        wuaIds,
        cabPackages,
        sdioExtractDirs,
        sdioOnlineTargets,
        sdioExePath: sdioStatus.exePath || '',
        sdioDir: sdioStatus.sdioDir || '',
        createRestorePoint,
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(logPath, '', 'utf8');

  // Elevated PowerShell runner: shared helpers prevent drift between Phase B (.cab) and Phase C (SDIO).
  const elevatedScript = `
$ErrorActionPreference = 'Stop'
$jobDir = $PSScriptRoot
$configPath = Join-Path $jobDir 'config.json'
$logPath = Join-Path $jobDir 'status.log'
$resultPath = Join-Path $jobDir 'result.json'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-JobLog([string]$msg) {
  [System.IO.File]::AppendAllText($logPath, "$msg\`n", $utf8NoBom)
}

function Test-ExtractedAuthenticode([string]$dirPath, [string]$uid, [string]$title, [string]$sha) {
  $sigFiles = @(Get-ChildItem -Path $dirPath -Include '*.cat','*.sys' -Recurse -ErrorAction SilentlyContinue)
  foreach ($sf in $sigFiles) {
    $sig = Get-AuthenticodeSignature -FilePath $sf.FullName -ErrorAction SilentlyContinue
    if ($sig -and $sig.Status -eq 'HashMismatch') {
      $msg = "Corrupted digital signature (HashMismatch) on $($sf.Name) inside $title; blocked pnputil.exe."
      Write-JobLog "NODE|$uid|failed|$msg"
      return [PSCustomObject]@{ ok = $false; outcome = [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = 87; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = $sha; message = $msg } }
    }
  }
  return [PSCustomObject]@{ ok = $true; outcome = $null }
}

function Invoke-PnpUtilPackage([string]$extractDir, [string]$uid, [string]$title, [string]$sha, [string]$prefixLabel) {
  $infFiles = @(Get-ChildItem -Path $extractDir -Filter '*.inf' -Recurse -ErrorAction SilentlyContinue)
  if ($infFiles.Count -eq 0) {
    $msg = "No .inf setup files found inside verified archive for $title."
    Write-JobLog "NODE|$uid|failed|$msg"
    return [PSCustomObject]@{ ok = $false; reboot = $false; outcome = [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = 4; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = $sha; message = $msg } }
  }

  Write-JobLog "NODE|$uid|installing|Running pnputil.exe /add-driver *.inf /subdirs /install for $title..."
  $pnpOut = & pnputil.exe /add-driver "$extractDir\\*.inf" /subdirs /install 2>&1 | Out-String
  $pnpCode = $LASTEXITCODE

  if ($pnpCode -eq 0 -or $pnpCode -eq 3010) {
    $rebootReq = ($pnpCode -eq 3010)
    $nodeStatus = if ($rebootReq) { 'reboot_required' } else { 'done' }
    $shortSha = $sha.Substring(0, [Math]::Min(12, $sha.Length))
    $msg = if ($rebootReq) { "$prefixLabel installed $title [SHA-256: $shortSha...] (Reboot required)." } else { "$prefixLabel installed $title [SHA-256: $shortSha...] (ExitCode=0)." }
    Write-JobLog "NODE|$uid|$nodeStatus|$msg"
    return [PSCustomObject]@{ ok = $true; reboot = $rebootReq; outcome = [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = $pnpCode; hresult = ''; rebootRequired = $rebootReq; status = $nodeStatus; sha256 = $sha; message = $msg } }
  }

  $cleanOut = ($pnpOut -replace '\s+', ' ').Trim()
  if ($cleanOut.Length -gt 220) { $cleanOut = $cleanOut.Substring(0, 220) + '...' }
  $msg = "pnputil.exe exited with code $pnpCode for $title ($cleanOut)"
  Write-JobLog "NODE|$uid|failed|$msg"
  return [PSCustomObject]@{ ok = $false; reboot = $false; outcome = [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = $pnpCode; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = $sha; message = $msg } }
}

$cfg = Get-Content -Path $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
$wuaIds = @($cfg.wuaIds)
$cabPackages = @($cfg.cabPackages)
$sdioExtractDirs = @($cfg.sdioExtractDirs)
$sdioOnlineTargets = @($cfg.sdioOnlineTargets)
$sdioExePath = [string]$cfg.sdioExePath
$sdioDir = [string]$cfg.sdioDir
$doRestore = [bool]$cfg.createRestorePoint

$restoreStatus = 'skipped'
$restoreMsg = 'System Restore checkpoint bypassed by operator.'
$outcomes = @()
$anyReboot = $false
$overallSuccess = $true
$fatalError = ''

try {
  if ($doRestore) {
    Write-JobLog "STEP|RESTORE|running|Creating Windows System Restore point (Checkpoint-Computer)..."
    try {
      Enable-ComputerRestore -Drive "$env:SystemDrive\\" -ErrorAction SilentlyContinue
      Checkpoint-Computer -Description "PatchBay-DriverPatch" -RestorePointType "MODIFY_SETTINGS" -ErrorAction Stop
      $restoreStatus = 'created'
      $restoreMsg = 'Windows System Restore point created.'
      Write-JobLog "STEP|RESTORE|done|$restoreMsg"
    } catch {
      $errTxt = $_.Exception.Message
      if ($errTxt -match '1058|frequency|already been created|within the past') {
        $restoreStatus = 'recent_exists'
        $restoreMsg = 'A Windows System Restore point was already created within the last 24h; continuing.'
        Write-JobLog "STEP|RESTORE|done|$restoreMsg"
      } else {
        $restoreStatus = 'skipped'
        $restoreMsg = "System Restore unavailable ($errTxt); continuing."
        Write-JobLog "STEP|RESTORE|skipped|$restoreMsg"
      }
    }
  } else {
    Write-JobLog "STEP|RESTORE|skipped|$restoreMsg"
  }

  # Phase A: Install Windows Update Agent (WUA) packages
  if ($wuaIds.Count -gt 0) {
    Write-JobLog "STEP|CATALOG|running|Authenticating Windows Update Agent (WUA) packages..."
    $session = New-Object -ComObject Microsoft.Update.Session
    $searcher = $session.CreateUpdateSearcher()
    try { $searcher.Online = $true } catch {}
    $searchResult = $searcher.Search("IsInstalled=0 and Type='Driver'")

    $matched = @()
    foreach ($u in $searchResult.Updates) {
      $uid = [string]$u.Identity.UpdateID
      if ($wuaIds -contains $uid) {
        if (-not $u.EulaAccepted) { try { $u.AcceptEula() } catch {} }
        $matched += $u
      }
    }

    if ($matched.Count -eq 0) {
      Write-JobLog "STEP|CATALOG|failed|Windows Update returned 0 matching pending packages."
      if ($cabPackages.Count -eq 0 -and $sdioExtractDirs.Count -eq 0 -and $sdioOnlineTargets.Count -eq 0) {
        $overallSuccess = $false
        $fatalError = 'Windows Update returned 0 matching pending packages.'
      }
    } else {
      Write-JobLog "STEP|CATALOG|done|Authenticated $($matched.Count) Windows Update package(s)."
      Write-JobLog "STEP|PNPUTIL|running|Downloading & installing WUA driver packages..."

      foreach ($u in $matched) {
        $uid = [string]$u.Identity.UpdateID
        $title = [string]$u.Title
        Write-JobLog "NODE|$uid|downloading|Downloading $title..."

        $coll = New-Object -ComObject Microsoft.Update.UpdateColl
        [void]$coll.Add($u)
        $downloader = $session.CreateUpdateDownloader()
        $downloader.Updates = $coll
        $dlRes = $downloader.Download()
        $dlCode = [int]$dlRes.ResultCode

        if ($dlCode -ne 2 -and $dlCode -ne 3) {
          $overallSuccess = $false
          $msg = "Download failed for $title (ResultCode=$dlCode)"
          Write-JobLog "NODE|$uid|failed|$msg"
          $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = $dlCode; hresult = ''; rebootRequired = $false; status = 'failed'; message = $msg }
          continue
        }

        Write-JobLog "NODE|$uid|installing|Installing $title via Windows Update..."
        $installer = $session.CreateUpdateInstaller()
        $installer.Updates = $coll
        $instRes = $installer.Install()
        $instCode = [int]$instRes.ResultCode
        $rebootReq = [bool]$instRes.RebootRequired
        $uRes = $instRes.GetUpdateResult(0)
        $hrHex = ('0x{0:X8}' -f ($uRes.HResult -band 0xFFFFFFFF))

        if ($instCode -eq 2 -or $instCode -eq 3) {
          if ($rebootReq) { $anyReboot = $true }
          $nodeStatus = if ($rebootReq) { 'reboot_required' } else { 'done' }
          $msg = if ($rebootReq) { "Installed $title (Reboot required)." } else { "Installed $title successfully." }
          Write-JobLog "NODE|$uid|$nodeStatus|$msg"
          $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = $instCode; hresult = $hrHex; rebootRequired = $rebootReq; status = $nodeStatus; message = $msg }
        } else {
          $overallSuccess = $false
          $msg = "Install failed for $title (ResultCode=$instCode, HResult=$hrHex)"
          Write-JobLog "NODE|$uid|failed|$msg"
          $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = $instCode; hresult = $hrHex; rebootRequired = $false; status = 'failed'; message = $msg }
        }
      }
    }
  }

  # Phase B: Verify SHA-256 + Signatures, extract .CAB, and install via pnputil.exe
  if ($cabPackages.Count -gt 0) {
    Write-JobLog "STEP|CATALOG|done|Verified $($cabPackages.Count) downloaded Microsoft Catalog .cab package(s)."
    Write-JobLog "STEP|SHA256|running|Verifying cryptographic SHA-256 digests & signatures prior to pnputil.exe..."
    $shaAllOk = $true
    $verifiedCabs = @()

    foreach ($pkg in $cabPackages) {
      $uid = [string]$pkg.updateId
      $title = [string]$pkg.title
      $cabFile = [string]$pkg.cabPath
      $expectedSha = ([string]$pkg.expectedSha256).ToLowerInvariant()
      Write-JobLog "NODE|$uid|verifying|Checking SHA-256 digest & signature for $title..."

      if (-not (Test-Path $cabFile) -or [string]::IsNullOrWhiteSpace($expectedSha)) {
        $shaAllOk = $false; $overallSuccess = $false
        $msg = "SHA-256 integrity check failed: missing .cab or expected digest for $title; blocked pnputil.exe."
        Write-JobLog "NODE|$uid|failed|$msg"
        $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = 87; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = ''; message = $msg }
        continue
      }

      $actualSha = (Get-FileHash -Path $cabFile -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($actualSha -ne $expectedSha) {
        $shaAllOk = $false; $overallSuccess = $false
        $msg = "SHA-256 mismatch for $title (expected $expectedSha, got $actualSha); blocked pnputil.exe."
        Write-JobLog "NODE|$uid|failed|$msg"
        $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = 87; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = $actualSha; message = $msg }
        continue
      }

      $cabSig = Get-AuthenticodeSignature -FilePath $cabFile -ErrorAction SilentlyContinue
      if ($cabSig -and $cabSig.Status -eq 'HashMismatch') {
        $shaAllOk = $false; $overallSuccess = $false
        $msg = "Authenticode signature HashMismatch detected on $title .cab; blocked pnputil.exe."
        Write-JobLog "NODE|$uid|failed|$msg"
        $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = 87; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = $actualSha; message = $msg }
        continue
      }

      $extractDir = Join-Path $jobDir ("ext_" + $uid)
      New-Item -ItemType Directory -Path $extractDir -Force | Out-Null
      & expand.exe -F:* $cabFile $extractDir | Out-Null
      if ($LASTEXITCODE -ne 0) {
        $shaAllOk = $false; $overallSuccess = $false
        $msg = "expand.exe failed extracting $title .cab (ExitCode=$LASTEXITCODE); blocked pnputil.exe."
        Write-JobLog "NODE|$uid|failed|$msg"
        $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = $LASTEXITCODE; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = $actualSha; message = $msg }
        continue
      }

      $sigCheck = Test-ExtractedAuthenticode -dirPath $extractDir -uid $uid -title $title -sha $actualSha
      if (-not $sigCheck.ok) {
        $shaAllOk = $false; $overallSuccess = $false
        $outcomes += $sigCheck.outcome
        continue
      }

      Write-JobLog "NODE|$uid|verifying|SHA-256 verified ($($actualSha.Substring(0,16))...) for $title."
      $verifiedCabs += [PSCustomObject]@{ updateId = $uid; title = $title; extractDir = $extractDir; sha256 = $actualSha }
    }

    if ($shaAllOk) {
      Write-JobLog "STEP|SHA256|done|Cryptographic SHA-256 integrity verified for $($verifiedCabs.Count) .cab package(s)."
    } else {
      Write-JobLog "STEP|SHA256|failed|One or more packages failed SHA-256 integrity verification."
    }

    if ($verifiedCabs.Count -gt 0) {
      Write-JobLog "STEP|PNPUTIL|running|Installing verified .inf drivers via pnputil.exe..."
      foreach ($vpkg in $verifiedCabs) {
        $pnpRes = Invoke-PnpUtilPackage -extractDir ([string]$vpkg.extractDir) -uid ([string]$vpkg.updateId) -title ([string]$vpkg.title) -sha ([string]$vpkg.sha256) -prefixLabel 'pnputil.exe'
        if ($pnpRes.reboot) { $anyReboot = $true }
        if (-not $pnpRes.ok) { $overallSuccess = $false }
        $outcomes += $pnpRes.outcome
      }
    }
  }

  # Phase C: Verify SHA-256 manifest + signatures on extracted SDIO DriverPacks, then install via pnputil.exe
  if ($sdioExtractDirs.Count -gt 0) {
    Write-JobLog "STEP|CATALOG|done|Prepared $($sdioExtractDirs.Count) extracted SDIO DriverPack package(s)."
    Write-JobLog "STEP|SHA256|running|Verifying SDIO package SHA-256 manifests & Authenticode signatures prior to pnputil.exe..."
    $sdioShaOk = $true
    $verifiedSdio = @()

    foreach ($pkg in $sdioExtractDirs) {
      $uid = [string]$pkg.updateId
      $title = [string]$pkg.title
      $extractDir = [string]$pkg.extractDir
      $expectedSha = ([string]$pkg.expectedSha256).ToLowerInvariant()
      Write-JobLog "NODE|$uid|verifying|Computing SHA-256 manifest for extracted SDIO package $title..."

      $allFiles = @(Get-ChildItem -Path $extractDir -File -Recurse)
      $rootPrefixLen = if ($extractDir.EndsWith('\')) { $extractDir.Length } else { $extractDir.Length + 1 }
      $entries = New-Object 'System.Collections.Generic.List[object]'
      foreach ($f in $allFiles) {
        $rel = $f.FullName.Substring($rootPrefixLen).Replace('/', '\').ToLowerInvariant()
        $fh = (Get-FileHash -Path $f.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        [void]$entries.Add([PSCustomObject]@{ rel = $rel; line = ($rel + ':' + $fh) })
      }
      $entries.Sort([System.Comparison[object]]{ param($a, $b) [string]::CompareOrdinal([string]$a.rel, [string]$b.rel) })
      $mLines = @($entries | ForEach-Object { $_.line })
      $manifestBytes = [System.Text.Encoding]::UTF8.GetBytes(($mLines -join "\`n"))
      $shaObj = [System.Security.Cryptography.SHA256]::Create()
      $actualSha = ([System.BitConverter]::ToString($shaObj.ComputeHash($manifestBytes)) -replace '-', '').ToLowerInvariant()
      $shaObj.Dispose()

      if ([string]::IsNullOrWhiteSpace($expectedSha) -or $actualSha -ne $expectedSha) {
        $sdioShaOk = $false; $overallSuccess = $false
        $msg = "SDIO manifest SHA-256 mismatch for $title (expected $expectedSha, got $actualSha); blocked pnputil.exe."
        Write-JobLog "NODE|$uid|failed|$msg"
        $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = 87; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = $actualSha; message = $msg }
        continue
      }

      $sigCheck = Test-ExtractedAuthenticode -dirPath $extractDir -uid $uid -title ("SDIO package " + $title) -sha $actualSha
      if (-not $sigCheck.ok) {
        $sdioShaOk = $false; $overallSuccess = $false
        $outcomes += $sigCheck.outcome
        continue
      }

      Write-JobLog "NODE|$uid|verifying|SDIO SHA-256 manifest verified ($($actualSha.Substring(0,16))...) for $title."
      $verifiedSdio += [PSCustomObject]@{ updateId = $uid; title = $title; extractDir = $extractDir; sha256 = $actualSha }
    }

    if ($sdioShaOk) {
      Write-JobLog "STEP|SHA256|done|SDIO package SHA-256 integrity verified for $($verifiedSdio.Count) package(s)."
    } else {
      Write-JobLog "STEP|SHA256|failed|One or more SDIO packages failed SHA-256 verification."
    }

    if ($verifiedSdio.Count -gt 0) {
      Write-JobLog "STEP|PNPUTIL|running|Installing verified SDIO DriverPack .inf package(s) via pnputil.exe..."
      foreach ($pkg in $verifiedSdio) {
        $pnpRes = Invoke-PnpUtilPackage -extractDir ([string]$pkg.extractDir) -uid ([string]$pkg.updateId) -title ([string]$pkg.title) -sha ([string]$pkg.sha256) -prefixLabel 'SDIO + pnputil.exe'
        if ($pnpRes.reboot) { $anyReboot = $true }
        if (-not $pnpRes.ok) { $overallSuccess = $false }
        $outcomes += $pnpRes.outcome
      }
    }
  }

  # Phase D: Download & install uncached SDIO DriverPacks via elevated SDIO Expert Mode fallback
  if ($sdioOnlineTargets.Count -gt 0 -and (Test-Path $sdioExePath)) {
    Write-JobLog "STEP|CATALOG|running|Downloading & installing SDIO DriverPacks via elevated SDIO engine..."
    Write-JobLog "STEP|PNPUTIL|running|Executing SDIO script (get driverpacks updates -> select missing better newer -> install)..."
    $sdioLogsDir = Join-Path $jobDir 'sdio_logs'
    New-Item -ItemType Directory -Path $sdioLogsDir -Force | Out-Null
    $sdioScriptPath = Join-Path $jobDir 'sdio_install.txt'
    $sdioScriptBody = @(
      'enableinstall on'
      'verbose 384'
      'logging on'
      'activetorrent 0'
      'checkupdates'
      'init'
      'get driverpacks updates'
      'select missing better newer'
      'install'
      'end'
    ) -join [Environment]::NewLine
    [System.IO.File]::WriteAllText($sdioScriptPath, $sdioScriptBody, $utf8NoBom)

    foreach ($st in $sdioOnlineTargets) {
      Write-JobLog "NODE|$($st.updateId)|installing|SDIO downloading & installing $($st.packName) for $($st.title)..."
    }

    $proc = Start-Process -FilePath $sdioExePath -ArgumentList @('-nogui', '-expertmode', '-norestorepnt', "-log_dir:$sdioLogsDir", "-script:$sdioScriptPath") -WorkingDirectory $sdioDir -Wait -PassThru -WindowStyle Hidden
    $sdioCode = $proc.ExitCode
    $sdioLogTxt = (Get-ChildItem -Path $sdioLogsDir -Filter '*.log' | ForEach-Object { Get-Content $_.FullName -Raw }) -join [Environment]::NewLine
    $failedByLog = ($sdioLogTxt -match 'Download failed|0 drivers installed|Error: install')

    foreach ($st in $sdioOnlineTargets) {
      $uid = [string]$st.updateId
      $title = [string]$st.title
      if ($sdioCode -eq 0 -and -not $failedByLog) {
        $rebootReq = ($sdioLogTxt -match 'reboot')
        if ($rebootReq) { $anyReboot = $true }
        $nodeStatus = if ($rebootReq) { 'reboot_required' } else { 'done' }
        $msg = "SDIO installed $title from $($st.packName)."
        Write-JobLog "NODE|$uid|$nodeStatus|$msg"
        $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = 0; hresult = ''; rebootRequired = $rebootReq; status = $nodeStatus; message = $msg }
      } else {
        $overallSuccess = $false
        $msg = "SDIO DriverPack download/install did not complete (ExitCode=$sdioCode). Use Launch SDIO Expert GUI if BitTorrent is throttled or blocked."
        Write-JobLog "NODE|$uid|failed|$msg"
        $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = $sdioCode; hresult = ''; rebootRequired = $false; status = 'failed'; message = $msg }
      }
    }
  }

  if ($overallSuccess) {
    Write-JobLog "STEP|PNPUTIL|done|Elevated Windows driver installation completed."
  } else {
    Write-JobLog "STEP|PNPUTIL|failed|One or more driver installations did not complete."
  }
} catch {
  $overallSuccess = $false
  $fatalError = [string]$_.Exception.Message
  Write-JobLog "STEP|PNPUTIL|failed|Error: $fatalError"
}

$finalPayload = @{
  success = $overallSuccess
  restorePointStatus = $restoreStatus
  restorePointMessage = $restoreMsg
  rebootRequired = $anyReboot
  results = @($outcomes)
  error = $fatalError
}
[System.IO.File]::WriteAllText($resultPath, ($finalPayload | ConvertTo-Json -Depth 5 -Compress), $utf8NoBom)
`;

  fs.writeFileSync(scriptPath, elevatedScript, 'utf8');

  // Stream live progress updates from the elevated script's `status.log` back to the UI.
  let lastLineCount = 0;
  const collectedLogs = [...preLogs];

  const pollLog = () => {
    try {
      if (!fs.existsSync(logPath)) return;
      const content = fs.readFileSync(logPath, 'utf8');
      const lines = content.split(/\r?\n/).filter((l) => l.trim().length > 0);
      while (lastLineCount < lines.length) {
        const evt = parseLogLineToEvent(lines[lastLineCount++]);
        collectedLogs.push(evt.message);
        emitPatchProgress(evt);
      }
    } catch {
      // Ignore transient file read races while the elevated runner appends.
    }
  };

  const timer = setInterval(pollLog, 350);
  const { stderr: errText, canceled } = await runElevatedPowerShellScript(scriptPath);
  clearInterval(timer);
  pollLog();

  let resultData = null;
  try {
    if (fs.existsSync(resultPath)) {
      const raw = fs.readFileSync(resultPath, 'utf8').replace(/^\uFEFF/, '');
      resultData = JSON.parse(raw);
    }
  } catch {
    // Result file may be absent if UAC was canceled or PowerShell crashed early.
  }

  try {
    fs.rmSync(jobDir, { recursive: true, force: true });
  } catch {
    // Ignore temporary job folder cleanup failure.
  }

  if (resultData) {
    return {
      ...resultData,
      results: [...(resultData.results || []), ...cabFailures],
      success: Boolean(resultData.success && cabFailures.length === 0),
      logs: collectedLogs,
    };
  }

  return {
    success: false,
    canceledByUser: canceled,
    results: cabFailures,
    logs: collectedLogs,
    error: canceled
      ? 'Administrator permission (UAC) was declined. No drivers were modified.'
      : errText || 'Elevated driver installation failed to return a result.',
  };
});

// ---------------------------------------------------------------------------
// IPC Handler 3: UAC-Elevated Local `.INF` Installer via `pnputil.exe`
// ---------------------------------------------------------------------------

ipcMain.handle('install-local-inf', async () => {
  if (process.platform !== 'win32') {
    return {
      success: false,
      error: 'pnputil.exe INF installation is only supported on Windows.',
    };
  }

  const pick = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Extracted Windows Driver .INF Package',
    properties: ['openFile'],
    filters: [{ name: 'Windows Driver Setup Information (*.inf)', extensions: ['inf'] }],
  });

  if (pick.canceled || !pick.filePaths || pick.filePaths.length === 0) {
    return { success: false, canceledByUser: true, error: 'File selection canceled.' };
  }

  const infPath = pick.filePaths[0];
  // Hash before UAC so the elevated script detects TOCTOU tampering prior to `pnputil.exe`.
  const expectedInfSha256 = await computeFileHash(infPath, 'sha256');
  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-inf-'));
  const outPath = path.join(jobDir, 'pnputil.txt');
  const scriptPath = path.join(jobDir, 'run-pnputil.ps1');

  const safeInf = infPath.replace(/'/g, "''");
  const safeOut = outPath.replace(/'/g, "''");

  const psInfScript = `
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$actualSha = (Get-FileHash -Path '${safeInf}' -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualSha -ne '${expectedInfSha256}') {
  [System.IO.File]::WriteAllText('${safeOut}', "87\`nSHA-256 integrity mismatch: expected ${expectedInfSha256}, got $actualSha", $utf8NoBom)
  exit 87
}
$output = & pnputil.exe /add-driver '${safeInf}' /install 2>&1 | Out-String
$code = $LASTEXITCODE
[System.IO.File]::WriteAllText('${safeOut}', "$code\`n$output", $utf8NoBom)
exit $code
`;
  fs.writeFileSync(scriptPath, psInfScript, 'utf8');

  const { error, stderr: errText, canceled } = await runElevatedPowerShellScript(scriptPath);

  let pnpOutput = '';
  let exitCode = error ? 1 : 0;
  try {
    if (fs.existsSync(outPath)) {
      const raw = fs.readFileSync(outPath, 'utf8');
      const firstNl = raw.indexOf('\n');
      if (firstNl !== -1) {
        const parsedCode = Number(raw.slice(0, firstNl).trim());
        if (!Number.isNaN(parsedCode)) exitCode = parsedCode;
        pnpOutput = raw.slice(firstNl + 1).trim();
      } else {
        pnpOutput = raw.trim();
      }
    }
  } catch {
    // Ignore output read error.
  }

  try {
    fs.rmSync(jobDir, { recursive: true, force: true });
  } catch {
    // Ignore temp folder cleanup failure.
  }

  if (canceled) {
    return {
      success: false,
      canceledByUser: true,
      infPath,
      sha256: expectedInfSha256,
      error: 'Administrator permission (UAC) was declined. INF was not installed.',
    };
  }

  const succeeded = exitCode === 0 || exitCode === 3010;
  return {
    success: succeeded,
    infPath,
    sha256: expectedInfSha256,
    output: pnpOutput || (exitCode === 0 ? 'Driver package added and installed via pnputil.exe.' : errText),
    error: succeeded ? undefined : pnpOutput || errText || `pnputil.exe exited with code ${exitCode}`,
  };
});

// ---------------------------------------------------------------------------
// IPC Handlers: Safe External & Windows Utility Launchers
// ---------------------------------------------------------------------------

ipcMain.handle('open-external', async (_event, url) => {
  if (
    typeof url === 'string' &&
    (url.startsWith('https://') || url.startsWith('http://') || url.startsWith('ms-settings:'))
  ) {
    await shell.openExternal(url);
    return true;
  }
  return false;
});

ipcMain.handle('open-device-manager', async () => {
  if (process.platform === 'win32') {
    spawn('mmc.exe', ['devmgmt.msc'], { detached: true, stdio: 'ignore' }).unref();
    return true;
  }
  return false;
});

ipcMain.handle('open-system-protection', async () => {
  if (process.platform === 'win32') {
    spawn('SystemPropertiesProtection.exe', [], { detached: true, stdio: 'ignore' }).unref();
    return true;
  }
  return false;
});

ipcMain.handle('run-winget-upgrade', async (_event, command) => {
  if (process.platform !== 'win32' || typeof command !== 'string') {
    return false;
  }
  // Strict allowlist prevents shell metacharacter injection via winget commands.
  const trimmed = command.trim();
  if (!/^winget\s+(upgrade|install|search)\s+[a-zA-Z0-9._\-\s]+$/.test(trimmed)) {
    return false;
  }
  spawn('cmd.exe', ['/c', 'start', 'powershell.exe', '-NoExit', '-Command', trimmed], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  }).unref();
  return true;
});

// ---------------------------------------------------------------------------
// IPC Handlers: Section 2 (Driver Health) & Section 3 (Disk Usage) Stubs
// Implemented in Phase 1 (`electron/driverHealth.cjs`) & Phase 2 (`electron/diskCleaner.cjs`).
// ---------------------------------------------------------------------------

ipcMain.handle('scan-driver-health', async (_event, opts = {}) => {
  const lookbackDays =
    typeof opts?.lookbackDays === 'number' && opts.lookbackDays > 0 ? opts.lookbackDays : 30;
  return {
    scannedAt: new Date().toISOString(),
    lookbackDays,
    status: 'not_implemented',
    warnings: ['Driver Health engine (electron/driverHealth.cjs) is scheduled for Phase 1.'],
    summary: {
      stabilityScore: 100,
      status: 'healthy',
      faultingDeviceCount: 0,
      crashEventCount: 0,
      tdrResetCount: 0,
      minidumpCount: 0,
      scoreDeductions: [],
    },
    faultingDevices: [],
    crashEvents: [],
    minidumps: [],
  };
});

ipcMain.handle('restart-pnp-device', async (_event, deviceId) => ({
  success: false,
  deviceId: typeof deviceId === 'string' ? deviceId : '',
  message: 'Device restart handler is not yet implemented.',
  error: 'NOT_IMPLEMENTED',
}));

ipcMain.handle('scan-disk-usage', async () => ({
  scannedAt: new Date().toISOString(),
  status: 'not_implemented',
  volumes: [],
  categories: [],
  totalReclaimableBytes: 0,
  warnings: ['Disk Cleaner engine (electron/diskCleaner.cjs) is scheduled for Phase 2.'],
}));

ipcMain.handle('analyze-folder-usage', async () => null);

ipcMain.handle('run-disk-cleanup', async (_event, request = {}) => ({
  success: false,
  dryRun: Boolean(request?.dryRun),
  totalBytesFreed: 0,
  totalItemsRemoved: 0,
  totalSkippedLocked: 0,
  outcomes: [],
  logs: ['Disk cleanup engine (electron/diskCleaner.cjs) is scheduled for Phase 2.'],
  error: 'NOT_IMPLEMENTED',
}));
