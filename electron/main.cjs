const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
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

  // Open external links in the system default browser instead of inside Electron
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

// Native Windows WMI / CIM Hardware & Driver Scanner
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
    $drivers = Get-CimInstance Win32_PnPSignedDriver |
      Where-Object { $_.DeviceName -ne $null -and $_.DriverVersion -ne $null } |
      Select-Object DeviceName, DriverVersion, DriverDate, Manufacturer, HardWareID, DeviceClass, LocationInfo, InfName

    $payload = @{
      hostname = $env:COMPUTERNAME
      os = $os
      cpu = $cpu
      memoryGb = $mem
      gpu = $gpu
      motherboard = "$($board.Manufacturer) $($board.Product)".Trim()
      bios = "$($bios.SMBIOSBIOSVersion)".Trim()
      drivers = $drivers
    }
    $payload | ConvertTo-Json -Depth 3 -Compress
  `;

  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      { maxBuffer: 32 * 1024 * 1024, windowsHide: true },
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
          reject(new Error('Failed to parse Windows WMI driver inventory output.'));
        }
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
  // Strict allowlist check to ensure only valid winget install/upgrade/search commands run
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
