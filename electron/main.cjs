const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { execFile, spawn } = require('child_process');

let mainWindow = null;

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

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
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

// ---- Hardware ID & Version Helpers for Microsoft Update Catalog ----

const GENERIC_SKIP_RE = /motherboard resources|system timer|system cmos|high precision event|direct memory access|numeric data processor|programmable interrupt|composite bus|umbus|ndis virtual|wan miniport|remote desktop|hyper-v|generic monitor|generic volume|\bvolume\b|print queue|softwaredevice|hid-compliant|generic usb hub|usb root hub|pci-to-pci bridge|pci standard/i;

function extractCatalogQueryKey(hwId) {
  if (!hwId || typeof hwId !== 'string') return null;
  const upper = hwId.toUpperCase().trim();
  const pci = /^(PCI\\VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4})/.exec(upper);
  if (pci) return pci[1];
  const hda = /^(HDAUDIO\\FUNC_01&VEN_[0-9A-F]{4}&DEV_[0-9A-F]{4})/.exec(upper);
  if (hda) return hda[1];
  const usb = /^(USB\\VID_[0-9A-F]{4}&PID_[0-9A-F]{4})/.exec(upper);
  if (usb) return usb[1];
  const bth = /^(BTH(?:HF|LE|MODEM|MS)?\\[A-Z0-9_&-]+)/.exec(upper);
  if (bth) return bth[1].split('&REV_')[0];
  return null;
}

function parseVersionTuple(v) {
  if (!v || typeof v !== 'string') return null;
  const clean = v.trim();
  if (!/^\d+(?:\.\d+){2,3}$/.test(clean)) return null;
  return clean.split('.').map((n) => parseInt(n, 10));
}

function compareDottedVersions(a, b) {
  const va = parseVersionTuple(a);
  const vb = parseVersionTuple(b);
  if (!va || !vb) return 0;
  for (let i = 0; i < 4; i++) {
    const na = va[i] || 0;
    const nb = vb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

function parseDriverDateMs(rawDate) {
  if (!rawDate) return NaN;
  const str = String(rawDate).trim();
  const msMatch = /\/Date\((\d+)\)\//.exec(str);
  if (msMatch) return Number(msMatch[1]);
  if (/^\d{8}/.test(str)) {
    return Date.parse(`${str.slice(0, 4)}-${str.slice(4, 6)}-${str.slice(6, 8)}`);
  }
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(str);
  if (us) {
    return Date.UTC(Number(us[3]), Number(us[1]) - 1, Number(us[2]));
  }
  return Date.parse(str);
}

function isCatalogRowCompatible(row, driver, osBuildNumber) {
  if (!row.classification || !/^Drivers\b/i.test(row.classification)) return false;

  const combinedMeta = `${row.title} ${row.products}`.toLowerCase();
  if (combinedMeta.includes('arm64')) return false;
  if (/\bx86\b/.test(combinedMeta) && !/\bx64\b|amd64/.test(combinedMeta)) {
    // Many universal catalog entries don't tag arch; only reject if explicitly labeled x86-only
    if (/\bfor x86\b|\(x86\)/.test(combinedMeta)) return false;
  }

  const prods = row.products.toLowerCase();
  const isWin11Host = osBuildNumber >= 22000;
  const hasWin11 = prods.includes('windows 11');
  const hasWin10 = prods.includes('windows 10');

  if (!hasWin11 && !hasWin10) return false;
  if (!isWin11Host && !hasWin10) return false;

  if (isWin11Host && hasWin11) {
    // Guard against future Windows 11 release branches (e.g., 25H2 driver on 23H2 host)
    if (prods.includes('version 25h2') && osBuildNumber < 26200 && !prods.includes('24h2') && !prods.includes('22h2')) {
      return false;
    }
    if (prods.includes('version 24h2') && osBuildNumber < 26100 && !prods.includes('23h2') && !prods.includes('22h2')) {
      return false;
    }
  }

  // Vendor alignment check to prevent cross-OEM false matches on shared controller IDs
  const mfg = String(driver.Manufacturer || '').toLowerCase();
  const titleLower = row.title.toLowerCase();
  const vendorChecks = [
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
  for (const [mfgKey, titleTokens] of vendorChecks) {
    if (mfg.includes(mfgKey)) {
      if (!titleTokens.some((tok) => titleLower.includes(tok))) {
        return false;
      }
      break;
    }
  }

  // Strict version comparison
  const cmp = compareDottedVersions(row.version, String(driver.DriverVersion || ''));
  if (cmp <= 0) return false;

  const rowVer = parseVersionTuple(row.version);
  const instVer = parseVersionTuple(String(driver.DriverVersion || ''));
  if (rowVer && instVer && rowVer[0] === 10 && instVer[0] > 10) return false;

  // Strict date check: require catalog update date to be at least 7 days newer than installed date
  const catMs = parseDriverDateMs(row.lastUpdated);
  const instMs = parseDriverDateMs(driver.DriverDate);
  if (!isNaN(catMs) && !isNaN(instMs)) {
    if (catMs <= instMs + 7 * 86400 * 1000) return false;
  }

  return true;
}

async function fetchCatalogRowsForQuery(queryKey) {
  const url = `https://www.catalog.update.microsoft.com/Search.aspx?q=${encodeURIComponent(queryKey)}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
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

async function queryMicrosoftUpdateCatalog(drivers, osBuildNumber) {
  // Map unique normalized Hardware ID query keys -> representative drivers
  const queryToDrivers = new Map();
  for (const drv of drivers) {
    const devName = String(drv.DeviceName || '');
    if (!devName || GENERIC_SKIP_RE.test(devName)) continue;
    const rawHw = String(drv.HardWareID || drv.DeviceID || '');
    const qKey = extractCatalogQueryKey(rawHw);
    if (!qKey) continue;
    if (!queryToDrivers.has(qKey)) {
      queryToDrivers.set(qKey, []);
    }
    queryToDrivers.get(qKey).push(drv);
  }

  const keys = Array.from(queryToDrivers.keys()).slice(0, 36);
  if (keys.length === 0) {
    return { matches: [], status: 'ok', checkedCount: 0 };
  }

  const matches = [];
  let failures = 0;
  let cursor = 0;
  const concurrency = 6;

  async function worker() {
    while (cursor < keys.length) {
      const idx = cursor++;
      const qKey = keys[idx];
      try {
        const rows = await fetchCatalogRowsForQuery(qKey);
        const relatedDrivers = queryToDrivers.get(qKey) || [];
        for (const drv of relatedDrivers) {
          const compatible = rows.filter((r) => isCatalogRowCompatible(r, drv, osBuildNumber));
          if (compatible.length > 0) {
            // Pick highest driver version (preferring explicit Windows 11 match on Win11 hosts)
            compatible.sort((a, b) => {
              const verCmp = compareDottedVersions(b.version, a.version);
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

  await Promise.all(Array.from({ length: Math.min(concurrency, keys.length) }, () => worker()));

  const status =
    failures === keys.length ? 'unavailable' : failures > 0 ? 'partial' : 'ok';

  return { matches, status, checkedCount: keys.length };
}

async function resolveCatalogCabUrls(updateId) {
  const body = new URLSearchParams({
    updateIDs: JSON.stringify([{ size: 0, languages: '', uidInfo: updateId, updateID: updateId }]),
  });
  const res = await fetch('https://www.catalog.update.microsoft.com/DownloadDialog.aspx', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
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

// 1. Native Windows WMI + Online Windows Update Agent (WUA) + Live MS Catalog Scanner
ipcMain.handle('scan-pc-drivers', async () => {
  if (process.platform !== 'win32') {
    throw new Error('Native WMI driver scanning is only supported on Windows.');
  }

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
          const data = JSON.parse(clean);
          resolve(data);
        } catch {
          reject(new Error('Failed to parse Windows WMI/WUA driver inventory output.'));
        }
      }
    );
  });

  // Run live Microsoft Update Catalog check across unique Hardware IDs
  const driversList = Array.isArray(wmiPayload.drivers) ? wmiPayload.drivers : [];
  const osBuildNum = Number(wmiPayload.osBuildNumber) || 22631;
  let catalogResult = { matches: [], status: 'unavailable', checkedCount: 0 };
  try {
    catalogResult = await queryMicrosoftUpdateCatalog(driversList, osBuildNum);
  } catch {
    catalogResult = { matches: [], status: 'unavailable', checkedCount: 0 };
  }

  return {
    ...wmiPayload,
    catalogMatches: catalogResult.matches,
    catalogStatus: catalogResult.status,
    catalogCheckedCount: catalogResult.checkedCount,
  };
});

function emitPatchProgress(evt) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('patch-progress', evt);
  }
}

function parseLogLineToEvent(line) {
  const parts = line.split('|');
  if (parts[0] === 'STEP' && parts.length >= 4) {
    return {
      type: 'step',
      target: parts[1],
      status: parts[2],
      message: parts.slice(3).join('|'),
    };
  }
  if (parts[0] === 'NODE' && parts.length >= 4) {
    return {
      type: 'node',
      target: parts[1],
      status: parts[2],
      message: parts.slice(3).join('|'),
    };
  }
  return {
    type: 'log',
    message: line,
  };
}

// 2. Real Dual-Engine UAC-Elevated Driver Downloader & Installer (WUA + MS Catalog CAB/pnputil)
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
      /^[a-zA-Z0-9-]{8,64}$/.test(t.updateId) &&
      (t.source === 'windows_update' || t.source === 'ms_catalog')
  );
  const createRestorePoint = Boolean(params?.createRestorePoint);

  if (targets.length === 0) {
    return {
      success: false,
      results: [],
      logs: [],
      error: 'No valid Windows Update or Microsoft Catalog driver IDs were provided.',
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
  const cabFailures = [];
  const wuaIds = targets.filter((t) => t.source === 'windows_update').map((t) => t.updateId);
  const catalogTargets = targets.filter((t) => t.source === 'ms_catalog');

  // Pre-download Microsoft Update Catalog .cab packages into %TEMP% before requesting UAC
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
          const msg = `No direct .cab archive found in Microsoft Update Catalog for ${ct.name}. Use OEM Portal or MS Catalog link.`;
          preLogs.push(msg);
          cabFailures.push({
            updateId: ct.updateId,
            title: ct.name,
            resultCode: 4,
            hresult: '',
            rebootRequired: false,
            status: 'failed',
            message: msg,
          });
          emitPatchProgress({ type: 'node', target: ct.updateId, status: 'failed', message: msg });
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

        const dlRes = await fetch(cabUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
        });
        if (!dlRes.ok || !dlRes.body) {
          throw new Error(`HTTP ${dlRes.status} downloading ${cabUrl}`);
        }

        await pipeline(Readable.fromWeb(dlRes.body), fs.createWriteStream(cabFile));
        const sizeMb = (fs.statSync(cabFile).size / (1024 * 1024)).toFixed(1);
        const dlMsg = `Downloaded ${ct.name} (${sizeMb} MB .cab).`;
        preLogs.push(dlMsg);
        emitPatchProgress({ type: 'log', message: dlMsg });

        cabPackages.push({
          updateId: ct.updateId,
          title: ct.name,
          cabPath: cabFile,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : `Failed to download .cab for ${ct.name}`;
        preLogs.push(msg);
        cabFailures.push({
          updateId: ct.updateId,
          title: ct.name,
          resultCode: 4,
          hresult: '',
          rebootRequired: false,
          status: 'failed',
          message: msg,
        });
        emitPatchProgress({ type: 'node', target: ct.updateId, status: 'failed', message: msg });
      }
    }
  }

  if (wuaIds.length === 0 && cabPackages.length === 0) {
    try {
      fs.rmSync(jobDir, { recursive: true, force: true });
    } catch {
      // Ignore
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
    JSON.stringify({ wuaIds, cabPackages, createRestorePoint }, null, 2),
    'utf8'
  );
  fs.writeFileSync(logPath, '', 'utf8');

  const elevatedScript = `
$ErrorActionPreference = 'Stop'
$jobDir = $PSScriptRoot
$configPath = Join-Path $jobDir 'config.json'
$logPath = Join-Path $jobDir 'status.log'
$resultPath = Join-Path $jobDir 'result.json'

function Write-JobLog([string]$msg) {
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::AppendAllText($logPath, "$msg\`n", $utf8NoBom)
}

$cfg = Get-Content -Path $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
$wuaIds = @($cfg.wuaIds)
$cabPackages = @($cfg.cabPackages)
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

  # Phase A: Install Windows Update Agent (WUA) packages if requested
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
      if ($cabPackages.Count -eq 0) {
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

  # Phase B: Extract and install Microsoft Update Catalog .CAB packages via expand.exe + pnputil.exe
  if ($cabPackages.Count -gt 0) {
    Write-JobLog "STEP|CATALOG|done|Verified $($cabPackages.Count) downloaded Microsoft Catalog .cab package(s)."
    Write-JobLog "STEP|PNPUTIL|running|Extracting .cab archives & installing .inf drivers via pnputil.exe..."

    foreach ($pkg in $cabPackages) {
      $uid = [string]$pkg.updateId
      $title = [string]$pkg.title
      $cabFile = [string]$pkg.cabPath
      $extractDir = Join-Path $jobDir ("ext_" + $uid)
      New-Item -ItemType Directory -Path $extractDir -Force | Out-Null

      Write-JobLog "NODE|$uid|installing|Extracting .cab & running pnputil.exe /add-driver *.inf /subdirs /install..."
      & expand.exe -F:* $cabFile $extractDir | Out-Null

      $infFiles = @(Get-ChildItem -Path $extractDir -Filter '*.inf' -Recurse)
      if ($infFiles.Count -eq 0) {
        $overallSuccess = $false
        $msg = "No .inf setup files found inside downloaded archive for $title."
        Write-JobLog "NODE|$uid|failed|$msg"
        $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = 4; hresult = ''; rebootRequired = $false; status = 'failed'; message = $msg }
        continue
      }

      $pnpOut = & pnputil.exe /add-driver "$extractDir\\*.inf" /subdirs /install 2>&1 | Out-String
      $pnpCode = $LASTEXITCODE

      if ($pnpCode -eq 0 -or $pnpCode -eq 3010) {
        $rebootReq = ($pnpCode -eq 3010)
        if ($rebootReq) { $anyReboot = $true }
        $nodeStatus = if ($rebootReq) { 'reboot_required' } else { 'done' }
        $msg = if ($rebootReq) { "pnputil.exe installed $title (Reboot required)." } else { "pnputil.exe installed $title (ExitCode=0)." }
        Write-JobLog "NODE|$uid|$nodeStatus|$msg"
        $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = $pnpCode; hresult = ''; rebootRequired = $rebootReq; status = $nodeStatus; message = $msg }
      } else {
        $overallSuccess = $false
        $cleanOut = ($pnpOut -replace '\s+', ' ').Trim()
        if ($cleanOut.Length -gt 220) { $cleanOut = $cleanOut.Substring(0, 220) + '...' }
        $msg = "pnputil.exe exited with code $pnpCode for $title ($cleanOut)"
        Write-JobLog "NODE|$uid|failed|$msg"
        $outcomes += [PSCustomObject]@{ updateId = $uid; title = $title; resultCode = $pnpCode; hresult = ''; rebootRequired = $false; status = 'failed'; message = $msg }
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
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($resultPath, ($finalPayload | ConvertTo-Json -Depth 5 -Compress), $utf8NoBom)
`;

  fs.writeFileSync(scriptPath, elevatedScript, 'utf8');

  let lastLineCount = 0;
  const collectedLogs = [...preLogs];

  const pollLog = () => {
    try {
      if (!fs.existsSync(logPath)) return;
      const content = fs.readFileSync(logPath, 'utf8');
      const lines = content.split(/\r?\n/).filter((l) => l.trim().length > 0);
      while (lastLineCount < lines.length) {
        const line = lines[lastLineCount++];
        const evt = parseLogLineToEvent(line);
        collectedLogs.push(evt.message);
        emitPatchProgress(evt);
      }
    } catch {
      // Ignore transient read race
    }
  };

  const timer = setInterval(pollLog, 350);

  return new Promise((resolve) => {
    const escapedPath = scriptPath.replace(/'/g, "''");
    const launcherCmd = `$p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','${escapedPath}') -Verb RunAs -Wait -PassThru -WindowStyle Hidden; exit $p.ExitCode`;

    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', launcherCmd],
      { windowsHide: true },
      (error, _stdout, stderr) => {
        clearInterval(timer);
        pollLog();

        let resultData = null;
        try {
          if (fs.existsSync(resultPath)) {
            const raw = fs.readFileSync(resultPath, 'utf8').replace(/^\uFEFF/, '');
            resultData = JSON.parse(raw);
          }
        } catch {
          // Ignore parse error
        }

        try {
          fs.rmSync(jobDir, { recursive: true, force: true });
        } catch {
          // Ignore cleanup error
        }

        if (resultData) {
          resolve({
            ...resultData,
            results: [...(resultData.results || []), ...cabFailures],
            success: Boolean(resultData.success && cabFailures.length === 0),
            logs: collectedLogs,
          });
          return;
        }

        const errText = (stderr || error?.message || '').trim();
        const canceled = /canceled by the user|cancelled by the user|1223/i.test(errText);
        resolve({
          success: false,
          canceledByUser: canceled,
          results: cabFailures,
          logs: collectedLogs,
          error: canceled
            ? 'Administrator permission (UAC) was declined. No drivers were modified.'
            : errText || 'Elevated driver installation failed to return a result.',
        });
      }
    );
  });
});

// 3. Real UAC-Elevated Local .INF Package Installer via pnputil.exe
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
  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-inf-'));
  const outPath = path.join(jobDir, 'pnputil.txt');
  const scriptPath = path.join(jobDir, 'run-pnputil.ps1');

  const safeInf = infPath.replace(/'/g, "''");
  const safeOut = outPath.replace(/'/g, "''");

  const psInfScript = `
$output = & pnputil.exe /add-driver '${safeInf}' /install 2>&1 | Out-String
$code = $LASTEXITCODE
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText('${safeOut}', "$code\`n$output", $utf8NoBom)
exit $code
`;
  fs.writeFileSync(scriptPath, psInfScript, 'utf8');

  return new Promise((resolve) => {
    const escapedPath = scriptPath.replace(/'/g, "''");
    const launcherCmd = `$p = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','${escapedPath}') -Verb RunAs -Wait -PassThru -WindowStyle Hidden; exit $p.ExitCode`;

    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', launcherCmd],
      { windowsHide: true },
      (error, _stdout, stderr) => {
        let pnpOutput = '';
        let exitCode = error ? 1 : 0;
        try {
          if (fs.existsSync(outPath)) {
            const raw = fs.readFileSync(outPath, 'utf8');
            const firstNl = raw.indexOf('\n');
            if (firstNl !== -1) {
              exitCode = Number(raw.slice(0, firstNl).trim()) || 0;
              pnpOutput = raw.slice(firstNl + 1).trim();
            } else {
              pnpOutput = raw.trim();
            }
          }
        } catch {
          // Ignore read error
        }

        try {
          fs.rmSync(jobDir, { recursive: true, force: true });
        } catch {
          // Ignore cleanup error
        }

        const errText = (stderr || error?.message || '').trim();
        const canceled = /canceled by the user|cancelled by the user|1223/i.test(errText);

        if (canceled) {
          resolve({
            success: false,
            canceledByUser: true,
            infPath,
            error: 'Administrator permission (UAC) was declined. INF was not installed.',
          });
          return;
        }

        resolve({
          success: exitCode === 0 || exitCode === 3010,
          infPath,
          output: pnpOutput || (exitCode === 0 ? 'Driver package added and installed via pnputil.exe.' : errText),
          error: exitCode === 0 || exitCode === 3010 ? undefined : pnpOutput || errText || `pnputil.exe exited with code ${exitCode}`,
        });
      }
    );
  });
});

ipcMain.handle('open-external', async (_event, url) => {
  if (typeof url === 'string' && (url.startsWith('https://') || url.startsWith('http://') || url.startsWith('ms-settings:'))) {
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
