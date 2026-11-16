import { DriverItem, SystemSpecs } from '../types/driver';
import { parsePowerShellDriverExport } from './hardwareScanner';

export const LOCAL_AGENT_URL = 'http://127.0.0.1:47821';

export interface AgentHealth {
  connected: boolean;
  hostname?: string;
  osCaption?: string;
  agentVersion?: string;
}

export interface LiveScanResult {
  specs: Partial<SystemSpecs>;
  drivers: DriverItem[];
}

/**
 * Checks whether the PulseDriver Local Windows Bridge Agent is running on the PC.
 */
export async function checkLocalAgent(): Promise<AgentHealth> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1200);
    const res = await fetch(`${LOCAL_AGENT_URL}/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return { connected: false };
    const data = await res.json();
    return {
      connected: true,
      hostname: data.hostname,
      osCaption: data.os,
      agentVersion: data.version || '1.0.0',
    };
  } catch {
    return { connected: false };
  }
}

/**
 * Queries the local Windows Bridge Agent for live Win32_PnPSignedDriver and hardware specs.
 */
export async function runLiveAgentScan(): Promise<LiveScanResult> {
  const res = await fetch(`${LOCAL_AGENT_URL}/scan`, { method: 'GET' });
  if (!res.ok) {
    throw new Error('Local Windows agent failed to execute scan.');
  }
  const data = await res.json();
  const parsedDrivers = parsePowerShellDriverExport(JSON.stringify(data.drivers || []));

  const specs: Partial<SystemSpecs> = {
    osName: data.os || 'Windows 11 Pro 64-bit',
    osBuild: data.os || 'Windows 11 Build 22631',
    cpuName: data.cpu || undefined,
    busClockMhz: '100.0 MHz',
    systemMemory: data.memoryGb ? `${data.memoryGb} GB System RAM` : undefined,
    gpuName: data.gpu || undefined,
    motherboard: data.motherboard || undefined,
    biosVersion: data.bios || undefined,
    lastScanDate: new Date().toLocaleTimeString('en-US', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
    importedCustomFile: `Live Windows Agent (${data.hostname || 'Local PC'})`,
  };

  return {
    specs,
    drivers: parsedDrivers,
  };
}

/**
 * Generates a self-contained Windows 10/11 installer (.bat) that installs PulseDriver
 * into %LOCALAPPDATA%\PulseDriver, registers a Start Menu & Desktop shortcut that opens
 * the app in native standalone window mode, and starts the local WMI Hardware Bridge.
 */
export function downloadWindowsInstaller(appUrl: string) {
  const cleanUrl = appUrl.replace(/\/+$/, '');

  const batScript = `@echo off
setlocal enabledelayedexpansion
title PulseDriver Windows Installer
color 0B

echo ============================================================================
echo   PulseDriver - Windows Desktop Installer
echo ============================================================================
echo.
echo Target App URL : ${cleanUrl}
echo Install Folder : %LOCALAPPDATA%\\PulseDriver
echo.

set "INSTALL_DIR=%LOCALAPPDATA%\\PulseDriver"
if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%"

echo [1/4] Installing Local Windows Hardware Bridge (PowerShell WMI Agent)...
(
echo $ErrorActionPreference = 'SilentlyContinue'
echo $listener = New-Object System.Net.HttpListener
echo $listener.Prefixes.Add^('http://127.0.0.1:47821/'^)
echo try { $listener.Start^(^) } catch { exit 0 }
echo.
echo while ^($listener.IsListening^) {
echo   $ctx = $listener.GetContext^(^)
echo   $req = $ctx.Request
echo   $res = $ctx.Response
echo   $res.Headers.Add^('Access-Control-Allow-Origin', '*'^)
echo   $res.Headers.Add^('Access-Control-Allow-Methods', 'GET, POST, OPTIONS'^)
echo   $res.Headers.Add^('Access-Control-Allow-Headers', 'Content-Type'^)
echo   $res.Headers.Add^('Access-Control-Allow-Private-Network', 'true'^)
echo   if ^($req.HttpMethod -eq 'OPTIONS'^) {
echo     $res.StatusCode = 204
echo     $res.Close^(^)
echo     continue
echo   }
echo   $path = $req.Url.AbsolutePath
echo   $body = '{}'
echo   if ^($path -eq '/health'^) {
echo     $os = ^(Get-CimInstance Win32_OperatingSystem^).Caption
echo     $payload = @{ status = 'ok'; version = '1.0.0'; hostname = $env:COMPUTERNAME; os = $os }
echo     $body = $payload ^| ConvertTo-Json -Compress
echo   } elseif ^($path -eq '/scan'^) {
echo     $os = ^(Get-CimInstance Win32_OperatingSystem^).Caption
echo     $cpu = ^(Get-CimInstance Win32_Processor ^| Select-Object -First 1^).Name
echo     $cs = Get-CimInstance Win32_ComputerSystem
echo     $mem = [math]::Round^($cs.TotalPhysicalMemory / 1GB, 0^)
echo     $gpu = ^(Get-CimInstance Win32_VideoController ^| Select-Object -First 1^).Name
echo     $board = Get-CimInstance Win32_BaseBoard
echo     $bios = Get-CimInstance Win32_BIOS
echo     $drivers = Get-CimInstance Win32_PnPSignedDriver ^| Where-Object { $_.DeviceName -ne $null -and $_.DriverVersion -ne $null } ^| Select-Object DeviceName, DriverVersion, DriverDate, Manufacturer, HardWareID, DeviceClass, LocationInfo
echo     $payload = @{
echo       hostname = $env:COMPUTERNAME
echo       os = $os
echo       cpu = $cpu
echo       memoryGb = $mem
echo       gpu = $gpu
echo       motherboard = "$^($board.Manufacturer^) $^($board.Product^)"
echo       bios = "$^($bios.SMBIOSBIOSVersion^)"
echo       drivers = $drivers
echo     }
echo     $body = $payload ^| ConvertTo-Json -Depth 3 -Compress
echo   } elseif ^($path -eq '/devmgmt'^) {
echo     Start-Process 'devmgmt.msc'
echo     $body = '{"launched":true}'
echo   } else {
echo     $res.StatusCode = 404
echo   }
echo   $bytes = [System.Text.Encoding]::UTF8.GetBytes^($body^)
echo   $res.ContentType = 'application/json; charset=utf-8'
echo   $res.ContentLength64 = $bytes.Length
echo   $res.OutputStream.Write^($bytes, 0, $bytes.Length^)
echo   $res.Close^(^)
echo }
) > "%INSTALL_DIR%\\PulseDriver-Agent.ps1"

echo [2/4] Creating Silent Desktop Launcher...
(
echo Set WshShell = CreateObject^("WScript.Shell"^)
echo Set fso = CreateObject^("Scripting.FileSystemObject"^)
echo installDir = WshShell.ExpandEnvironmentStrings^("%LOCALAPPDATA%\\PulseDriver"^)
echo WshShell.Run "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File """ ^& installDir ^& "\\PulseDriver-Agent.ps1""", 0, False
echo WScript.Sleep 600
echo edgePaths = Array^( _
echo   "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", _
echo   "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe", _
echo   "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", _
echo   "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe" _
echo ^)
echo launched = False
echo For Each p In edgePaths
echo   If fso.FileExists^(p^) Then
echo     WshShell.Run """" ^& p ^& """ --app=${cleanUrl}", 1, False
echo     launched = True
echo     Exit For
echo   End If
echo Next
echo If Not launched Then
echo   WshShell.Run "${cleanUrl}", 1, False
echo End If
) > "%INSTALL_DIR%\\Launch-PulseDriver.vbs"

echo [3/4] Creating Uninstaller...
(
echo @echo off
echo taskkill /F /FI "WINDOWTITLE eq PulseDriver*" 2^>nul
echo powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"CommandLine like '%%PulseDriver-Agent.ps1%%'\" | Invoke-CimMethod -MethodName Terminate" 2^>nul
echo del /Q "%%USERPROFILE%%\\Desktop\\PulseDriver.lnk" 2^>nul
echo del /Q "%%APPDATA%%\\Microsoft\\Windows\\Start Menu\\Programs\\PulseDriver.lnk" 2^>nul
echo rmdir /S /Q "%%LOCALAPPDATA%%\\PulseDriver"
echo echo PulseDriver uninstalled cleanly.
echo pause
) > "%INSTALL_DIR%\\Uninstall-PulseDriver.bat"

echo [4/4] Creating Desktop and Start Menu Shortcuts...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ws = New-Object -ComObject WScript.Shell; " ^
  "$s1 = $ws.CreateShortcut('%USERPROFILE%\\Desktop\\PulseDriver.lnk'); " ^
  "$s1.TargetPath = 'wscript.exe'; " ^
  "$s1.Arguments = '\"%INSTALL_DIR%\\Launch-PulseDriver.vbs\"'; " ^
  "$s1.WorkingDirectory = '%INSTALL_DIR%'; " ^
  "$s1.Description = 'PulseDriver PC Driver Scanner'; " ^
  "$s1.IconLocation = '%SystemRoot%\\System32\\SHELL32.dll,21'; " ^
  "$s1.Save(); " ^
  "$s2 = $ws.CreateShortcut('%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\PulseDriver.lnk'); " ^
  "$s2.TargetPath = 'wscript.exe'; " ^
  "$s2.Arguments = '\"%INSTALL_DIR%\\Launch-PulseDriver.vbs\"'; " ^
  "$s2.WorkingDirectory = '%INSTALL_DIR%'; " ^
  "$s2.Description = 'PulseDriver PC Driver Scanner'; " ^
  "$s2.IconLocation = '%SystemRoot%\\System32\\SHELL32.dll,21'; " ^
  "$s2.Save()"

echo.
echo ============================================================================
echo   Installation Complete!
echo   - Desktop shortcut created: PulseDriver
echo   - Start Menu shortcut created: PulseDriver
echo   - Local WMI Hardware Bridge ready on 127.0.0.1:47821
echo ============================================================================
echo.
echo Launching PulseDriver now...
start "" wscript.exe "%INSTALL_DIR%\\Launch-PulseDriver.vbs"
timeout /t 3 >nul
`;

  const blob = new Blob([batScript], { type: 'application/x-bat' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Install-PulseDriver-Windows.bat';
  a.click();
  URL.revokeObjectURL(url);
}
