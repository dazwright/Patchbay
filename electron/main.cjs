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

const { app, BrowserWindow, ipcMain, shell, dialog, session } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { execFile, spawn } = require('child_process');
const sdio = require('./sdio.cjs');
const driverHealth = require('./driverHealth.cjs');
const diskCleaner = require('./diskCleaner.cjs');
const appManager = require('./appManager.cjs');
const cookieCleaner = require('./cookieCleaner.cjs');
const {
  BROWSER_UA,
  resilientFetch,
  computeFileHash,
  computeDirectoryManifestSha256,
  verifyCabMagicHeader,
  isSafeExternalUrl,
  normalizeTrustedMicrosoftCatalogCabUrl,
  parseSafeWingetCommand,
  buildVerifiedElevatedBootstrapScript,
  parseVersionTuple,
  compareVersions,
  extractCatalogQueryKey,
  parseDriverDateMs,
  readFileDeltaUtf8,
} = require('./utils.cjs');

let mainWindow = null;

// ---------------------------------------------------------------------------
// Renderer Communication & Elevated PowerShell Helpers
// ---------------------------------------------------------------------------

/**
 * Safely forwards an IPC event from the main process to the active BrowserWindow.
 *
 * @param {'patch-progress' | 'sdio-progress' | 'disk-progress' | 'app-progress' | 'cookie-progress'} channel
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
 * Security (TOCTOU mitigation): computes SHA-256 digests of `scriptPath` and any
 * companion files (such as `config.json`) prior to UAC and launches an immutable
 * `-EncodedCommand` bootstrapper that verifies those hashes under Administrator
 * privileges before running the script.
 *
 * @param {string} scriptPath - Absolute path to the temporary `.ps1` script.
 * @param {string[]} [companionPaths=[]] - Additional files whose SHA-256 must not change across UAC.
 * @returns {Promise<{ error: Error | null, stderr: string, canceled: boolean }>}
 */
async function runElevatedPowerShellScript(scriptPath, companionPaths = []) {
  const scriptSha256 = await computeFileHash(scriptPath, 'sha256');
  const companionHashes = [];
  for (const cp of companionPaths) {
    if (cp && fs.existsSync(cp)) {
      companionHashes.push({
        path: cp,
        sha256: await computeFileHash(cp, 'sha256'),
      });
    }
  }

  const bootstrapScript = buildVerifiedElevatedBootstrapScript(
    scriptPath,
    scriptSha256,
    companionHashes
  );
  const encodedBootstrap = Buffer.from(bootstrapScript, 'utf16le').toString('base64');

  return new Promise((resolve) => {
    const launcherCmd = `$p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${encodedBootstrap}') -Verb RunAs -Wait -PassThru -WindowStyle Hidden; exit $p.ExitCode`;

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
    title: 'PatchBay — PC Driver Updater & Health Check',
    backgroundColor: '#070D14',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const startUrl = process.env.ELECTRON_START_URL;
  let allowedOrigin = null;
  if (startUrl) {
    try {
      allowedOrigin = new URL(startUrl).origin;
    } catch {
      allowedOrigin = null;
    }
  }

  // Defense-in-depth CSP header for Electron renderer responses when not in dev server mode.
  if (!startUrl && session?.defaultSession?.webRequest) {
    const electronCsp =
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none';";
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [electronCsp],
        },
      });
    });
  }

  // Block unexpected in-window navigation away from the bundled app or configured dev origin.
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (allowedOrigin) {
      try {
        if (new URL(targetUrl).origin === allowedOrigin) return;
      } catch {
        // Fall through and block malformed navigation target.
      }
    } else if (targetUrl.startsWith('file://') || targetUrl.startsWith('data:text/html')) {
      return;
    }
    event.preventDefault();
    if (isSafeExternalUrl(targetUrl)) {
      shell.openExternal(targetUrl);
    }
  });

  // Route external HTTPS links to the user's default OS browser instead of spawning popups.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Render an actionable error screen if the local renderer bundle fails to load.
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    const safeDesc = String(errorDescription || 'Unknown GUI load error').replace(/[<>&]/g, '');
    const safeUrl = String(validatedURL || '').replace(/[<>&]/g, '');
    const html = `<!doctype html><html><body style="margin:0;padding:32px;background:#070D14;color:#e2e8f0;font-family:monospace">
      <h2 style="color:#f87171;margin:0 0 12px">PatchBay couldn&apos;t load properly (${errorCode})</h2>
      <p style="margin:0 0 8px">${safeDesc}</p>
      <p style="margin:0;color:#94a3b8;font-size:12px">Target: ${safeUrl}</p>
    </body></html>`;
    mainWindow?.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
  });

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
  const rawCabMatches = [...html.matchAll(/https?:\/\/[^"'\s<>]+\.cab/gi)].map((m) => m[0]);
  const trustedHttpsUrls = [];
  for (const rawUrl of rawCabMatches) {
    const normalized = normalizeTrustedMicrosoftCatalogCabUrl(rawUrl);
    if (normalized.valid && normalized.httpsUrl) {
      trustedHttpsUrls.push(normalized.httpsUrl);
    }
  }
  return Array.from(new Set(trustedHttpsUrls));
}

// ---------------------------------------------------------------------------
// IPC Handler 1: Native Windows WMI + WUA + MS Catalog + SDIO Scanner
// ---------------------------------------------------------------------------

ipcMain.handle('scan-pc-drivers', async () => {
  if (process.platform !== 'win32') {
    throw new Error('Scanning your PC drivers is only supported on Windows.');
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
          reject(new Error("Couldn't read the driver scan results from Windows."));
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
      error: err instanceof Error ? err.message : "Couldn't set up the Extra Driver Library.",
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
      error: err instanceof Error ? err.message : "Couldn't refresh the Extra Driver Library.",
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
      error: err instanceof Error ? err.message : "Couldn't check for Extra Driver Library updates.",
    };
  }
});

ipcMain.handle('select-sdio-folder', async () => {
  if (process.platform !== 'win32') {
    return { success: false, status: sdio.getSdioStatus(app), error: 'Supported on Windows only.' };
  }
  const pick = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose Your Extra Driver Library (SDIO) Folder',
    properties: ['openDirectory'],
  });
  if (pick.canceled || !pick.filePaths || pick.filePaths.length === 0) {
    return { success: false, canceledByUser: true, status: sdio.getSdioStatus(app) };
  }
  const folder = pick.filePaths[0];
  sdio.saveSettings(app, { sdioDir: folder });
  const updated = sdio.getSdioStatus(app);
  if (!updated.installed) {
    return {
      success: false,
      status: updated,
      error: 'No SDIO program file (SDIO_x64_R*.exe or SDIO_R*.exe) was found in that folder.',
    };
  }
  sdio.configureSdioCfg(updated.sdioDir, updated.expertMode);
  return { success: true, status: updated };
});

ipcMain.handle('set-sdio-expert-mode', async (_event, enabled) => {
  const expert = Boolean(enabled);
  sdio.saveSettings(app, { expertMode: expert, advancedDetails: expert });
  const status = sdio.getSdioStatus(app);
  if (status.sdioDir) {
    sdio.configureSdioCfg(status.sdioDir, expert);
  }
  return sdio.getSdioStatus(app);
});

ipcMain.handle('launch-sdio-expert', async () => {
  if (process.platform !== 'win32') {
    return { success: false, error: 'The SDIO app can only be opened on Windows.' };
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
      error: 'Installing drivers is only supported on Windows.',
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
      error: 'No downloadable driver updates were selected.',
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
      message: `Finding Microsoft download links for ${catalogTargets.length} driver(s)...`,
    });

    for (const ct of catalogTargets) {
      try {
        emitPatchProgress({
          type: 'node',
          target: ct.updateId,
          status: 'downloading',
          message: `Looking up download for ${ct.name}...`,
        });

        const cabUrls = await resolveCatalogCabUrls(ct.updateId);
        if (cabUrls.length === 0) {
          recordPreFailure(
            ct,
            `No direct download was found on Microsoft Update Catalog for ${ct.name}. Try the Manufacturer Website link instead.`
          );
          continue;
        }

        const cabUrl = cabUrls[0];
        const cabFile = path.join(cabsDir, `${ct.updateId}.cab`);
        emitPatchProgress({
          type: 'node',
          target: ct.updateId,
          status: 'downloading',
          message: `Downloading official update for ${ct.name}...`,
        });

        const dlRes = await resilientFetch(cabUrl, { headers: { 'User-Agent': BROWSER_UA } });
        if (!dlRes.ok || !dlRes.body) {
          throw new Error(`Couldn't download update (server returned ${dlRes.status}).`);
        }

        await pipeline(Readable.fromWeb(dlRes.body), fs.createWriteStream(cabFile));
        const stat = fs.statSync(cabFile);
        if (stat.size === 0 || !verifyCabMagicHeader(cabFile)) {
          throw new Error(`Downloaded file for ${ct.name} appears corrupted (invalid package header).`);
        }

        // Verify CDN-embedded SHA-1 checksum when present in Microsoft's archive filename.
        const urlSha1Match = /_([0-9a-f]{40})\.cab(?:\?|$)/i.exec(cabUrl);
        if (urlSha1Match) {
          const actualSha1 = await computeFileHash(cabFile, 'sha1');
          if (actualSha1 !== urlSha1Match[1].toLowerCase()) {
            throw new Error(`File safety check failed (checksum mismatch) for ${ct.name}.`);
          }
        }

        // Record authoritative SHA-256 so the UAC-elevated script re-verifies before `pnputil.exe`.
        const cabSha256 = await computeFileHash(cabFile, 'sha256');
        const sizeMb = (stat.size / (1024 * 1024)).toFixed(1);
        const dlMsg = `Downloaded ${ct.name} (${sizeMb} MB) and verified file fingerprint.`;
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
          err instanceof Error ? err.message : `Couldn't download update for ${ct.name}.`
        );
      }
    }
  }

  // Pre-stage 2: Download (via HTTPS WebSeed) & extract SDIO DriverPack INFs, then hash manifest.
  const sdioStatus = sdio.getSdioStatus(app);
  if (sdioTargets.length > 0) {
    if (!sdioStatus.installed || !sdioStatus.exePath || !sdioStatus.sdioDir) {
      for (const st of sdioTargets) {
        recordPreFailure(st, `The Extra Driver Library isn't set up yet for ${st.name}. Open Driver Library first.`);
      }
    } else {
      emitPatchProgress({
        type: 'step',
        target: 'CATALOG',
        status: 'running',
        message: `Preparing ${sdioTargets.length} driver package(s) from the Extra Driver Library...`,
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
            message: `Downloading driver package for ${st.name}...`,
          });
          try {
            packPath = await sdio.downloadDriverPackViaWebSeed(
              app,
              st.packName,
              cabsDir,
              emitPatchProgress
            );
          } catch (webErr) {
            const errMsg = webErr instanceof Error ? webErr.message : `Direct download unavailable for ${st.packName}`;
            preLogs.push(`Download notice for ${st.packName}: ${errMsg}`);
            emitPatchProgress({ type: 'log', message: `Download notice: ${errMsg}` });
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
            message: `Unpacking driver files for ${st.name}...`,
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
              throw new Error(`No driver files were found inside ${path.basename(packPath)}.`);
            }
            const msg = `Unpacked ${st.name} (${manifest.fileCount} files) and recorded file fingerprint.`;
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
              err instanceof Error ? err.message : `Couldn't unpack ${path.basename(packPath)}.`
            );
          }
        } else {
          // Never run a broad unattended SDIO install that could touch unselected devices.
          recordPreFailure(
            st,
            !safeInfPath
              ? `Couldn't verify the driver file path inside ${st.packName || 'the driver package'} for ${st.name}.`
              : `Couldn't download ${st.packName || 'the driver package'} for ${st.name} over HTTPS. Check your connection or open the SDIO app directly.`
          );
        }
      }
    }
  }

  // Bail early before requesting UAC if nothing survived pre-staging.
  if (wuaIds.length === 0 && cabPackages.length === 0 && sdioExtractDirs.length === 0) {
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
  $validSignatureCount = 0
  foreach ($sf in $sigFiles) {
    $sig = Get-AuthenticodeSignature -FilePath $sf.FullName -ErrorAction SilentlyContinue
    if (-not $sig) { continue }
    if ($sig.Status -eq 'HashMismatch' -or $sig.Status -eq 'NotTrusted' -or $sig.Status -eq 'Incompatible') {
      $msg = "File safety check failed (invalid digital signature $($sig.Status) on $($sf.Name)) for $title; installation blocked."
      Write-JobLog "NODE|$uid|failed|$msg"
      return [PSCustomObject]@{ ok = $false; outcome = [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = 87; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = $sha; message = $msg } }
    }
    if ($sig.Status -eq 'Valid') {
      $validSignatureCount++
    }
  }
  if ($validSignatureCount -eq 0) {
    $msg = "File safety check failed (no valid Windows digital signature found in driver package) for $title; installation blocked."
    Write-JobLog "NODE|$uid|failed|$msg"
    return [PSCustomObject]@{ ok = $false; outcome = [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = 87; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = $sha; message = $msg } }
  }
  return [PSCustomObject]@{ ok = $true; outcome = $null }
}

function Invoke-PnpUtilPackage([string]$extractDir, [string]$uid, [string]$title, [string]$sha, [string]$prefixLabel) {
  $infFiles = @(Get-ChildItem -Path $extractDir -Filter '*.inf' -Recurse -ErrorAction SilentlyContinue)
  if ($infFiles.Count -eq 0) {
    $msg = "No driver setup files (.inf) were found inside the download for $title."
    Write-JobLog "NODE|$uid|failed|$msg"
    return [PSCustomObject]@{ ok = $false; reboot = $false; outcome = [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = 4; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = $sha; message = $msg } }
  }

  Write-JobLog "NODE|$uid|installing|Installing $title..."
  $pnpOut = & pnputil.exe /add-driver "$extractDir\\*.inf" /subdirs /install 2>&1 | Out-String
  $pnpCode = $LASTEXITCODE

  if ($pnpCode -eq 0 -or $pnpCode -eq 3010) {
    $rebootReq = ($pnpCode -eq 3010)
    $nodeStatus = if ($rebootReq) { 'reboot_required' } else { 'done' }
    $msg = if ($rebootReq) { "Installed $title (restart required)." } else { "Installed $title." }
    Write-JobLog "NODE|$uid|$nodeStatus|$msg"
    return [PSCustomObject]@{ ok = $true; reboot = $rebootReq; outcome = [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = $pnpCode; hresult = ''; rebootRequired = $rebootReq; status = $nodeStatus; sha256 = $sha; message = $msg } }
  }

  $cleanOut = ($pnpOut -replace '\s+', ' ').Trim()
  if ($cleanOut.Length -gt 220) { $cleanOut = $cleanOut.Substring(0, 220) + '...' }
  $msg = "Couldn't install $title (error code $($pnpCode): $cleanOut)"
  Write-JobLog "NODE|$uid|failed|$msg"
  return [PSCustomObject]@{ ok = $false; reboot = $false; outcome = [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = $pnpCode; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = $sha; message = $msg } }
}

$cfg = Get-Content -Path $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
$wuaIds = @($cfg.wuaIds)
$cabPackages = @($cfg.cabPackages)
$sdioExtractDirs = @($cfg.sdioExtractDirs)
$doRestore = [bool]$cfg.createRestorePoint

$restoreStatus = 'skipped'
$restoreMsg = 'Safety restore point was turned off.'
$outcomes = @()
$anyReboot = $false
$overallSuccess = $true
$fatalError = ''

try {
  if ($doRestore) {
    Write-JobLog "STEP|RESTORE|running|Saving a Windows System Restore point..."
    try {
      Enable-ComputerRestore -Drive "$env:SystemDrive\\" -ErrorAction SilentlyContinue
      Checkpoint-Computer -Description "PatchBay-DriverUpdate" -RestorePointType "MODIFY_SETTINGS" -ErrorAction Stop
      $restoreStatus = 'created'
      $restoreMsg = 'Windows System Restore point saved.'
      Write-JobLog "STEP|RESTORE|done|$restoreMsg"
    } catch {
      $errTxt = $_.Exception.Message
      if ($errTxt -match '1058|frequency|already been created|within the past') {
        $restoreStatus = 'recent_exists'
        $restoreMsg = 'A Windows System Restore point was already saved recently; continuing.'
        Write-JobLog "STEP|RESTORE|done|$restoreMsg"
      } else {
        $restoreStatus = 'failed'
        $restoreMsg = "Couldn't create a System Restore point ($errTxt). Proceeding without a new checkpoint."
        Write-JobLog "STEP|RESTORE|failed|$restoreMsg"
      }
    }
  } else {
    Write-JobLog "STEP|RESTORE|skipped|$restoreMsg"
  }

  # Phase A: Install Windows Update Agent (WUA) packages
  if ($wuaIds.Count -gt 0) {
    Write-JobLog "STEP|CATALOG|running|Checking Windows Update for selected drivers..."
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
      Write-JobLog "STEP|CATALOG|failed|Windows Update no longer has matching pending updates."
      if ($cabPackages.Count -eq 0 -and $sdioExtractDirs.Count -eq 0) {
        $overallSuccess = $false
        $fatalError = 'Windows Update no longer has matching pending updates.'
      }
    } else {
      Write-JobLog "STEP|CATALOG|done|Found $($matched.Count) Windows Update driver(s)."
      Write-JobLog "STEP|PNPUTIL|running|Downloading and installing Windows Update drivers..."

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
          $msg = "Couldn't download $title (code $dlCode)."
          Write-JobLog "NODE|$uid|failed|$msg"
          $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = $dlCode; hresult = ''; rebootRequired = $false; status = 'failed'; message = $msg }
          continue
        }

        Write-JobLog "NODE|$uid|installing|Installing $title..."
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
          $msg = if ($rebootReq) { "Installed $title (restart required)." } else { "Installed $title." }
          Write-JobLog "NODE|$uid|$nodeStatus|$msg"
          $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = $instCode; hresult = $hrHex; rebootRequired = $rebootReq; status = $nodeStatus; message = $msg }
        } else {
          $overallSuccess = $false
          $msg = "Couldn't install $title (code $instCode, $hrHex)."
          Write-JobLog "NODE|$uid|failed|$msg"
          $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = $instCode; hresult = $hrHex; rebootRequired = $false; status = 'failed'; message = $msg }
        }
      }
    }
  }

  # Phase B: Verify SHA-256 + Signatures, extract .CAB, and install via pnputil.exe
  if ($cabPackages.Count -gt 0) {
    Write-JobLog "STEP|CATALOG|done|Downloaded $($cabPackages.Count) Microsoft driver package(s)."
    Write-JobLog "STEP|SHA256|running|Checking file safety and digital signatures..."
    $shaAllOk = $true
    $verifiedCabs = @()

    foreach ($pkg in $cabPackages) {
      $uid = [string]$pkg.updateId
      $title = [string]$pkg.title
      $cabFile = [string]$pkg.cabPath
      $expectedSha = ([string]$pkg.expectedSha256).ToLowerInvariant()
      Write-JobLog "NODE|$uid|verifying|Checking file safety for $title..."

      if (-not (Test-Path $cabFile) -or [string]::IsNullOrWhiteSpace($expectedSha)) {
        $shaAllOk = $false; $overallSuccess = $false
        $msg = "File safety check failed (SHA-256 fingerprint missing) for $title; installation blocked."
        Write-JobLog "NODE|$uid|failed|$msg"
        $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = 87; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = ''; message = $msg }
        continue
      }

      $actualSha = (Get-FileHash -Path $cabFile -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($actualSha -ne $expectedSha) {
        $shaAllOk = $false; $overallSuccess = $false
        $msg = "File safety check failed (SHA-256 mismatch) for $title; installation blocked."
        Write-JobLog "NODE|$uid|failed|$msg"
        $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = 87; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = $actualSha; message = $msg }
        continue
      }

      $cabSig = Get-AuthenticodeSignature -FilePath $cabFile -ErrorAction SilentlyContinue
      if ($cabSig -and ($cabSig.Status -eq 'HashMismatch' -or $cabSig.Status -eq 'NotTrusted' -or $cabSig.Status -eq 'UnknownError')) {
        $shaAllOk = $false; $overallSuccess = $false
        $msg = "File safety check failed (digital signature $($cabSig.Status)) for $title; installation blocked."
        Write-JobLog "NODE|$uid|failed|$msg"
        $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = 87; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = $actualSha; message = $msg }
        continue
      }

      $extractDir = Join-Path $jobDir ("ext_" + $uid)
      New-Item -ItemType Directory -Path $extractDir -Force | Out-Null
      & expand.exe -F:* $cabFile $extractDir | Out-Null
      if ($LASTEXITCODE -ne 0) {
        $shaAllOk = $false; $overallSuccess = $false
        $msg = "Couldn't unpack the downloaded file for $title (error code $LASTEXITCODE)."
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

      Write-JobLog "NODE|$uid|verifying|File safety check passed for $title."
      $verifiedCabs += [PSCustomObject]@{ updateId = $uid; title = $title; extractDir = $extractDir; sha256 = $actualSha }
    }

    if ($shaAllOk) {
      Write-JobLog "STEP|SHA256|done|File safety check passed for $($verifiedCabs.Count) package(s)."
    } else {
      Write-JobLog "STEP|SHA256|failed|One or more files failed the safety check."
    }

    if ($verifiedCabs.Count -gt 0) {
      Write-JobLog "STEP|PNPUTIL|running|Installing verified driver updates..."
      foreach ($vpkg in $verifiedCabs) {
        $pnpRes = Invoke-PnpUtilPackage -extractDir ([string]$vpkg.extractDir) -uid ([string]$vpkg.updateId) -title ([string]$vpkg.title) -sha ([string]$vpkg.sha256) -prefixLabel 'Windows'
        if ($pnpRes.reboot) { $anyReboot = $true }
        if (-not $pnpRes.ok) { $overallSuccess = $false }
        $outcomes += $pnpRes.outcome
      }
    }
  }

  # Phase C: Verify SHA-256 manifest + signatures on extracted SDIO DriverPacks, then install via pnputil.exe
  if ($sdioExtractDirs.Count -gt 0) {
    Write-JobLog "STEP|CATALOG|done|Unpacked $($sdioExtractDirs.Count) driver library package(s)."
    Write-JobLog "STEP|SHA256|running|Checking file safety and digital signatures..."
    $sdioShaOk = $true
    $verifiedSdio = @()

    foreach ($pkg in $sdioExtractDirs) {
      $uid = [string]$pkg.updateId
      $title = [string]$pkg.title
      $extractDir = [string]$pkg.extractDir
      $expectedSha = ([string]$pkg.expectedSha256).ToLowerInvariant()
      Write-JobLog "NODE|$uid|verifying|Checking file safety for $title..."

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
        $msg = "File safety check failed (SHA-256 mismatch) for $title; installation blocked."
        Write-JobLog "NODE|$uid|failed|$msg"
        $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = 87; hresult = ''; rebootRequired = $false; status = 'failed'; sha256 = $actualSha; message = $msg }
        continue
      }

      $sigCheck = Test-ExtractedAuthenticode -dirPath $extractDir -uid $uid -title $title -sha $actualSha
      if (-not $sigCheck.ok) {
        $sdioShaOk = $false; $overallSuccess = $false
        $outcomes += $sigCheck.outcome
        continue
      }

      Write-JobLog "NODE|$uid|verifying|File safety check passed for $title."
      $verifiedSdio += [PSCustomObject]@{ updateId = $uid; title = $title; extractDir = $extractDir; sha256 = $actualSha }
    }

    if ($sdioShaOk) {
      Write-JobLog "STEP|SHA256|done|File safety check passed for $($verifiedSdio.Count) package(s)."
    } else {
      Write-JobLog "STEP|SHA256|failed|One or more files failed the safety check."
    }

    if ($verifiedSdio.Count -gt 0) {
      Write-JobLog "STEP|PNPUTIL|running|Installing verified driver updates..."
      foreach ($pkg in $verifiedSdio) {
        $pnpRes = Invoke-PnpUtilPackage -extractDir ([string]$pkg.extractDir) -uid ([string]$pkg.updateId) -title ([string]$pkg.title) -sha ([string]$pkg.sha256) -prefixLabel 'Driver Library'
        if ($pnpRes.reboot) { $anyReboot = $true }
        if (-not $pnpRes.ok) { $overallSuccess = $false }
        $outcomes += $pnpRes.outcome
      }
    }
  }

  if ($overallSuccess) {
    Write-JobLog "STEP|PNPUTIL|done|All driver updates finished."
  } else {
    Write-JobLog "STEP|PNPUTIL|failed|Some driver updates couldn't finish."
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

  // Stream live progress updates incrementally from the elevated script's `status.log`.
  let logByteOffset = 0;
  let logRemainder = '';
  const collectedLogs = [...preLogs];

  const pollLog = (flush = false) => {
    try {
      const { chunk, nextOffset } = readFileDeltaUtf8(logPath, logByteOffset);
      logByteOffset = nextOffset;
      if (!chunk && !flush) return;
      const combined = logRemainder + chunk;
      const parts = combined.split(/\r?\n/);
      logRemainder = flush ? '' : parts.pop() || '';
      for (const rawLine of parts) {
        if (!rawLine.trim()) continue;
        const evt = parseLogLineToEvent(rawLine);
        collectedLogs.push(evt.message);
        emitPatchProgress(evt);
      }
    } catch {
      // Ignore transient file read races while the elevated runner appends.
    }
  };

  const timer = setInterval(() => pollLog(false), 350);
  const { stderr: errText, canceled } = await runElevatedPowerShellScript(scriptPath, [configPath]);
  clearInterval(timer);
  pollLog(true);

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
      ? 'Windows administrator permission was declined. No drivers were changed.'
      : errText || "Driver installation didn't return a result.",
  };
});

// ---------------------------------------------------------------------------
// IPC Handler 3: UAC-Elevated Local `.INF` Installer via `pnputil.exe`
// ---------------------------------------------------------------------------

ipcMain.handle('install-local-inf', async (_event, opts = {}) => {
  if (process.platform !== 'win32') {
    return {
      success: false,
      error: 'Installing a driver file is only supported on Windows.',
    };
  }

  const createRestorePoint = Boolean(opts?.createRestorePoint);
  const pick = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose a Driver Setup File (.inf)',
    properties: ['openFile'],
    filters: [{ name: 'Driver Setup Files (*.inf)', extensions: ['inf'] }],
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
  const doRestorePs = createRestorePoint ? '$true' : '$false';

  const psInfScript = `
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$actualSha = (Get-FileHash -Path '${safeInf}' -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualSha -ne '${expectedInfSha256}') {
  [System.IO.File]::WriteAllText('${safeOut}', "87\`nSHA-256 integrity mismatch: expected ${expectedInfSha256}, got $actualSha", $utf8NoBom)
  exit 87
}
$infDir = Split-Path -Path '${safeInf}' -Parent
$sigFiles = @(Get-ChildItem -Path $infDir -Include '*.cat','*.sys' -Recurse -ErrorAction SilentlyContinue)
$validSigs = 0
foreach ($sf in $sigFiles) {
  $sig = Get-AuthenticodeSignature -FilePath $sf.FullName -ErrorAction SilentlyContinue
  if (-not $sig) { continue }
  if ($sig.Status -eq 'HashMismatch' -or $sig.Status -eq 'NotTrusted' -or $sig.Status -eq 'Incompatible') {
    [System.IO.File]::WriteAllText('${safeOut}', "87\`nBlocked driver file due to invalid digital signature ($($sig.Status)) on $($sf.Name).", $utf8NoBom)
    exit 87
  }
  if ($sig.Status -eq 'Valid') { $validSigs++ }
}
if ($sigFiles.Count -gt 0 -and $validSigs -eq 0) {
  [System.IO.File]::WriteAllText('${safeOut}', "87\`nBlocked unsigned driver package (no valid Windows digital signature found).", $utf8NoBom)
  exit 87
}
if (${doRestorePs}) {
  try {
    Enable-ComputerRestore -Drive "$env:SystemDrive\\" -ErrorAction SilentlyContinue
    Checkpoint-Computer -Description "PatchBay-LocalDriverInstall" -RestorePointType "MODIFY_SETTINGS" -ErrorAction Stop
  } catch {
    # Non-fatal if Windows 24h restore throttle or policy applies; continue with verified INF.
  }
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
      error: 'Windows administrator permission was declined. The driver file was not installed.',
    };
  }

  const succeeded = exitCode === 0 || exitCode === 3010;
  return {
    success: succeeded,
    infPath,
    sha256: expectedInfSha256,
    output: pnpOutput || (exitCode === 0 ? 'Driver installed successfully.' : errText),
    error: succeeded ? undefined : pnpOutput || errText || `Couldn't install the driver file (error code ${exitCode}).`,
  };
});

// ---------------------------------------------------------------------------
// IPC Handlers: Safe External & Windows Utility Launchers
// ---------------------------------------------------------------------------

ipcMain.handle('open-external', async (_event, url) => {
  if (isSafeExternalUrl(url, { allowMsSettings: true })) {
    await shell.openExternal(url.trim());
    return true;
  }
  return false;
});

/**
 * Safely launches a Windows system utility (such as `devmgmt.msc` or
 * `SystemPropertiesProtection.exe`) via `shell.openPath` (Windows ShellExecuteEx),
 * falling back to PowerShell `Start-Process` if needed.
 *
 * Raw `child_process.spawn('mmc.exe', ...)` fails with `EACCES` (error 740,
 * elevation required) when Electron is non-elevated and triggers an uncaught
 * main-process JavaScript error dialog.
 *
 * @param {string} targetPath
 * @returns {Promise<boolean>}
 */
async function launchWindowsSystemTool(targetPath) {
  if (process.platform !== 'win32') return false;
  try {
    const openErr = await shell.openPath(targetPath);
    if (!openErr) return true;
  } catch {
    // Fall through to PowerShell Start-Process fallback.
  }

  return new Promise((resolve) => {
    const safeTarget = targetPath.replace(/'/g, "''");
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Start-Process -FilePath '${safeTarget}'`],
      { detached: true, stdio: 'ignore', windowsHide: true }
    );
    let settled = false;
    child.on('error', () => {
      if (!settled) {
        settled = true;
        resolve(false);
      }
    });
    child.unref();
    setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(true);
      }
    }, 150);
  });
}

ipcMain.handle('open-device-manager', async () => {
  if (process.platform !== 'win32') return false;
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  return launchWindowsSystemTool(path.join(sysRoot, 'System32', 'devmgmt.msc'));
});

ipcMain.handle('open-system-protection', async () => {
  if (process.platform !== 'win32') return false;
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  return launchWindowsSystemTool(path.join(sysRoot, 'System32', 'SystemPropertiesProtection.exe'));
});

ipcMain.handle('run-winget-upgrade', async (_event, command) => {
  if (process.platform !== 'win32' || typeof command !== 'string') {
    return false;
  }
  // Strict allowlist: only `winget upgrade|install [--id] <Vendor.PackageId>` without extra flags or shell metacharacters.
  const parsed = parseSafeWingetCommand(command);
  if (!parsed) {
    return false;
  }
  const safePkg = parsed.packageId.replace(/'/g, "''");
  const wingetLine = `& winget.exe '${parsed.action}' '--id' '${safePkg}' '--exact'`;
  const launchScript = `Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-NoExit','-Command',${JSON.stringify(wingetLine)})`;
  const encoded = Buffer.from(launchScript, 'utf16le').toString('base64');
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.on('error', () => {
    // Prevent unhandled ChildProcess error event from crashing the main process.
  });
  child.unref();
  return true;
});

// ---------------------------------------------------------------------------
// IPC Handlers: Section 2 (Driver Health & Stability Diagnostics)
// ---------------------------------------------------------------------------

ipcMain.handle('scan-driver-health', async (_event, opts = {}) => {
  return driverHealth.scanDriverHealth({
    lookbackDays: opts?.lookbackDays,
  });
});

ipcMain.handle('restart-pnp-device', async (_event, deviceId) => {
  return driverHealth.restartPnpDevice(deviceId, {
    runElevatedScript: runElevatedPowerShellScript,
  });
});

// ---------------------------------------------------------------------------
// IPC Handlers: Section 3 (Disk Usage & Safe Cleaner)
// ---------------------------------------------------------------------------

ipcMain.handle('scan-disk-usage', async (_event, opts = {}) => {
  const sdioStatus = sdio.getSdioStatus(app);
  return diskCleaner.scanDiskUsage({
    sdioDriversDir: sdioStatus?.driversDir || null,
    includeAdminFolders: Boolean(opts?.includeAdminFolders),
    runElevatedScript: runElevatedPowerShellScript,
  });
});

ipcMain.handle('analyze-folder-usage', async (_event, rootPath, opts = {}) => {
  return diskCleaner.analyzeFolderUsageAsync(rootPath, {
    maxDepth: opts?.maxDepth,
    onProgress: (ev) => emitRendererEvent('disk-progress', ev),
  });
});

ipcMain.handle('run-disk-cleanup', async (_event, request = {}) => {
  const sdioStatus = sdio.getSdioStatus(app);
  return diskCleaner.runDiskCleanup(request, {
    sdioDriversDir: sdioStatus?.driversDir || null,
    runElevatedScript: runElevatedPowerShellScript,
    onProgress: (ev) => emitRendererEvent('disk-progress', ev),
  });
});

// ---------------------------------------------------------------------------
// IPC Handlers: Section 4 (Installed Apps Manager)
// ---------------------------------------------------------------------------

ipcMain.handle('scan-installed-apps', async (_event, opts = {}) => {
  return appManager.scanInstalledApps({
    includeSystemApps: Boolean(opts?.includeSystemApps),
    includeWinget: opts?.includeWinget !== false,
  });
});

ipcMain.handle('uninstall-apps', async (_event, request = {}) => {
  return appManager.uninstallApps(request, {
    runElevatedScript: runElevatedPowerShellScript,
    onProgress: (ev) => emitRendererEvent('app-progress', ev),
  });
});

ipcMain.handle('clean-app-leftovers', async (_event, request = {}) => {
  return appManager.cleanAppLeftovers(request, {
    runElevatedScript: runElevatedPowerShellScript,
    onProgress: (ev) => emitRendererEvent('app-progress', ev),
  });
});

// ---------------------------------------------------------------------------
// IPC Handlers: Section 5 (Browser Cookie Cleaner)
// ---------------------------------------------------------------------------

ipcMain.handle('scan-browser-cookies', async () => {
  return cookieCleaner.scanBrowserCookies();
});

ipcMain.handle('clean-browser-cookies', async (_event, request = {}) => {
  return cookieCleaner.cleanBrowserCookies(request, {
    onProgress: (ev) => emitRendererEvent('cookie-progress', ev),
  });
});
