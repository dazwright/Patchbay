const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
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

// 1. Native Windows WMI + Windows Update Agent (WUA) Real Driver Scanner
ipcMain.handle('scan-pc-drivers', async () => {
  if (process.platform !== 'win32') {
    throw new Error('Native WMI driver scanning is only supported on Windows.');
  }

  const psScript = `
    $ErrorActionPreference = 'SilentlyContinue'
    $os = (Get-CimInstance Win32_OperatingSystem).Caption
    $cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name
    $cs = Get-CimInstance Win32_ComputerSystem
    $mem = [math]::Round($cs.TotalPhysicalMemory / 1GB, 0)
    $gpu = (Get-CimInstance Win32_VideoController | Select-Object -First 1).Name
    $board = Get-CimInstance Win32_BaseBoard
    $bios = Get-CimInstance Win32_BIOS
    $drivers = @(Get-CimInstance Win32_PnPSignedDriver |
      Where-Object { $_.DeviceName -ne $null -and $_.DriverVersion -ne $null } |
      Select-Object DeviceName, DriverVersion, DriverDate, Manufacturer, HardWareID, DeviceClass, LocationInfo, InfName)

    $pendingUpdates = @()
    $wuaStatus = 'ok'
    $wuaError = ''
    try {
      $session = New-Object -ComObject Microsoft.Update.Session
      $searcher = $session.CreateUpdateSearcher()
      $searchResult = $searcher.Search("IsInstalled=0 and Type='Driver'")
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

  return new Promise((resolve, reject) => {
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
        } catch (parseErr) {
          reject(new Error('Failed to parse Windows WMI/WUA driver inventory output.'));
        }
      }
    );
  });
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

// 2. Real UAC-Elevated Windows Update Driver Downloader & Installer
ipcMain.handle('install-windows-drivers', async (_event, params) => {
  if (process.platform !== 'win32') {
    return {
      success: false,
      results: [],
      logs: [],
      error: 'Real Windows driver installation is only supported on Windows.',
    };
  }

  const rawIds = Array.isArray(params?.updateIds) ? params.updateIds : [];
  const updateIds = rawIds.filter((id) => typeof id === 'string' && /^[a-zA-Z0-9-]{8,64}$/.test(id));
  const createRestorePoint = Boolean(params?.createRestorePoint);

  if (updateIds.length === 0) {
    return {
      success: false,
      results: [],
      logs: [],
      error: 'No valid Windows Update driver IDs were provided.',
    };
  }

  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'patchbay-wua-'));
  const configPath = path.join(jobDir, 'config.json');
  const logPath = path.join(jobDir, 'status.log');
  const resultPath = path.join(jobDir, 'result.json');
  const scriptPath = path.join(jobDir, 'install-drivers.ps1');

  fs.writeFileSync(
    configPath,
    JSON.stringify({ updateIds, createRestorePoint }, null, 2),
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
$targetIds = @($cfg.updateIds)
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

  Write-JobLog "STEP|CATALOG|running|Querying Windows Update Agent (WUA) & verifying packages..."
  $session = New-Object -ComObject Microsoft.Update.Session
  $searcher = $session.CreateUpdateSearcher()
  $searchResult = $searcher.Search("IsInstalled=0 and Type='Driver'")

  $matched = @()
  foreach ($u in $searchResult.Updates) {
    $uid = [string]$u.Identity.UpdateID
    if ($targetIds -contains $uid) {
      if (-not $u.EulaAccepted) {
        try { $u.AcceptEula() } catch {}
      }
      $matched += $u
    }
  }

  if ($matched.Count -eq 0) {
    Write-JobLog "STEP|CATALOG|failed|No matching pending Windows Update driver packages were found."
    $overallSuccess = $false
    $fatalError = 'Windows Update returned 0 matching pending driver packages. Re-scan to refresh available updates.'
  } else {
    Write-JobLog "STEP|CATALOG|done|Verified $($matched.Count) pending Windows Update driver package(s)."
    Write-JobLog "STEP|PNPUTIL|running|Downloading & installing signed drivers via Windows Update..."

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
        $msg = "Download failed for $title (WUA ResultCode=$dlCode)"
        Write-JobLog "NODE|$uid|failed|$msg"
        $outcomes += [PSCustomObject]@{
          updateId = $uid
          title = $title
          resultCode = $dlCode
          hresult = ''
          rebootRequired = $false
          status = 'failed'
          message = $msg
        }
        continue
      }

      Write-JobLog "NODE|$uid|installing|Installing $title into Windows Driver Store..."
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
        $msg = if ($rebootReq) {
          "Installed $title (Reboot required to complete activation)."
        } else {
          "Installed $title successfully (ResultCode=$instCode)."
        }
        Write-JobLog "NODE|$uid|$nodeStatus|$msg"
        $outcomes += [PSCustomObject]@{
          updateId = $uid
          title = $title
          resultCode = $instCode
          hresult = $hrHex
          rebootRequired = $rebootReq
          status = $nodeStatus
          message = $msg
        }
      } else {
        $overallSuccess = $false
        $msg = "Install failed for $title (ResultCode=$instCode, HResult=$hrHex)"
        Write-JobLog "NODE|$uid|failed|$msg"
        $outcomes += [PSCustomObject]@{
          updateId = $uid
          title = $title
          resultCode = $instCode
          hresult = $hrHex
          rebootRequired = $false
          status = 'failed'
          message = $msg
        }
      }
    }

    if ($overallSuccess) {
      Write-JobLog "STEP|PNPUTIL|done|Windows Update driver installation completed."
    } else {
      Write-JobLog "STEP|PNPUTIL|failed|One or more drivers failed to install."
    }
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
  const collectedLogs = [];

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
            logs: collectedLogs,
          });
          return;
        }

        const errText = (stderr || error?.message || '').trim();
        const canceled = /canceled by the user|cancelled by the user|1223/i.test(errText);
        resolve({
          success: false,
          canceledByUser: canceled,
          results: [],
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
          success: exitCode === 0 || exitCode === 3010, // 3010 = ERROR_SUCCESS_REBOOT_REQUIRED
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
