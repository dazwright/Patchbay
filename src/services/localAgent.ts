/**
 * @fileoverview Optional loopback bridge client for web-preview mode.
 *
 * When PatchBay is opened in a normal web browser (rather than the native
 * Electron desktop app), this module can communicate with a user-installed
 * local PowerShell HTTP listener on `127.0.0.1:47821` to fetch real
 * `Win32_PnPSignedDriver` inventory without manual JSON copy/paste.
 *
 * Security invariants:
 *   - Strict single-origin CORS allowlist (never `Access-Control-Allow-Origin: *`).
 *   - Per-installation 256-bit random `X-PatchBay-Token` header required on every
 *     non-OPTIONS endpoint so unrelated websites cannot query local hardware info.
 *   - Origin URL is strictly validated before embedding in the `.bat`/`.vbs`/`.ps1`
 *     installer template to prevent command injection.
 */

import { DriverItem, SystemSpecs } from '../types/driver';
import { parsePowerShellDriverExport } from './hardwareScanner';

export const LOCAL_AGENT_URL = 'http://127.0.0.1:47821';
const AGENT_TOKEN_STORAGE_KEY = 'patchbay_local_agent_token_v1';
const DEFAULT_SAFE_ORIGIN = 'http://localhost:3000';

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
 * Validates and normalizes an app URL down to a strict safe origin string
 * (`https://...` or loopback `http://localhost` / `http://127.0.0.1`) with
 * zero shell/script metacharacters.
 */
export function sanitizeAgentOrigin(rawUrl: string): string {
  if (typeof rawUrl !== 'string') return DEFAULT_SAFE_ORIGIN;
  const trimmed = rawUrl.trim();
  if (!trimmed || /["'&|<>%^`$\r\n\0\s]/.test(trimmed)) return DEFAULT_SAFE_ORIGIN;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return DEFAULT_SAFE_ORIGIN;
  }

  if (parsed.username || parsed.password) return DEFAULT_SAFE_ORIGIN;
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    return DEFAULT_SAFE_ORIGIN;
  }

  return parsed.origin;
}

/** Generates a 256-bit cryptographically random hex token for local-agent auth. */
export function generateAgentToken(): string {
  const bytes = new Uint8Array(32);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Reads (or ingests from URL hash once) the persisted local-agent auth token. */
function getStoredAgentToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const hash = window.location.hash || '';
    const match = /agent_token=([a-f0-9]{64})/i.exec(hash);
    if (match) {
      const token = match[1].toLowerCase();
      localStorage.setItem(AGENT_TOKEN_STORAGE_KEY, token);
      // Immediately strip the secret token from the address bar / browser history.
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      return token;
    }
    const existing = localStorage.getItem(AGENT_TOKEN_STORAGE_KEY);
    return existing && /^[a-f0-9]{64}$/i.test(existing) ? existing : null;
  } catch {
    return null;
  }
}

/**
 * Probes `127.0.0.1:47821/health` with a short timeout and the per-install
 * `X-PatchBay-Token` to detect whether the local Windows Bridge Agent is active.
 */
export async function checkLocalAgent(): Promise<AgentHealth> {
  const token = getStoredAgentToken();
  if (!token) return { connected: false };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1200);
  try {
    const res = await fetch(`${LOCAL_AGENT_URL}/health`, {
      method: 'GET',
      headers: { 'X-PatchBay-Token': token },
      signal: controller.signal,
    });
    if (!res.ok) return { connected: false };
    const data = await res.json();
    return {
      connected: true,
      hostname: data.hostname,
      osCaption: data.os,
      agentVersion: data.version || '1.1.0',
    };
  } catch {
    return { connected: false };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Fetches live `Win32_PnPSignedDriver` records and host specifications from
 * the authenticated local Windows Bridge Agent.
 */
export async function runLiveAgentScan(): Promise<LiveScanResult> {
  const token = getStoredAgentToken();
  if (!token) {
    throw new Error('Local Windows agent token is missing. Re-run the Windows Helper setup.');
  }

  const res = await fetch(`${LOCAL_AGENT_URL}/scan`, {
    method: 'GET',
    headers: { 'X-PatchBay-Token': token },
  });
  if (!res.ok) {
    throw new Error('Local Windows agent failed to execute scan.');
  }
  const data = await res.json();
  const parsedDrivers = parsePowerShellDriverExport(Array.isArray(data.drivers) ? data.drivers : []);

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
    importedCustomFile: `Windows Helper (${data.hostname || 'This PC'})`,
  };

  return { specs, drivers: parsedDrivers };
}

/**
 * Builds the hardened `.bat` installer script text (pure helper exported for unit testing).
 */
export function buildWindowsInstallerBat(appUrl: string, token: string): string {
  const safeOrigin = sanitizeAgentOrigin(appUrl);
  const safeToken = /^[a-f0-9]{64}$/i.test(token) ? token.toLowerCase() : generateAgentToken();
  const launchUrl = `${safeOrigin}/#agent_token=${safeToken}`;

  return `@echo off
setlocal enabledelayedexpansion
title PatchBay Windows Helper Setup
color 0B

echo ============================================================================
echo   PatchBay - Windows Helper Setup
echo ============================================================================
echo.
echo Target App Origin : ${safeOrigin}
echo Install Folder    : %LOCALAPPDATA%\\PatchBay
echo.

set "INSTALL_DIR=%LOCALAPPDATA%\\PatchBay"
if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%"

echo [1/4] Installing PatchBay Windows Helper...
(
echo $ErrorActionPreference = 'SilentlyContinue'
echo $allowedOrigin = '${safeOrigin}'
echo $expectedToken = '${safeToken}'
echo $listener = New-Object System.Net.HttpListener
echo $listener.Prefixes.Add^('http://127.0.0.1:47821/'^)
echo try { $listener.Start^(^) } catch { exit 0 }
echo.
echo while ^($listener.IsListening^) {
echo   $ctx = $listener.GetContext^(^)
echo   $req = $ctx.Request
echo   $res = $ctx.Response
echo   $reqOrigin = $req.Headers['Origin']
echo   if ^($reqOrigin -eq $allowedOrigin^) {
echo     $res.Headers.Add^('Access-Control-Allow-Origin', $allowedOrigin^)
echo     $res.Headers.Add^('Vary', 'Origin'^)
echo     $res.Headers.Add^('Access-Control-Allow-Methods', 'GET, POST, OPTIONS'^)
echo     $res.Headers.Add^('Access-Control-Allow-Headers', 'Content-Type, X-PatchBay-Token'^)
echo     $res.Headers.Add^('Access-Control-Allow-Private-Network', 'true'^)
echo   }
echo   if ^($req.HttpMethod -eq 'OPTIONS'^) {
echo     $res.StatusCode = if ^($reqOrigin -eq $allowedOrigin^) { 204 } else { 403 }
echo     $res.Close^(^)
echo     continue
echo   }
echo   $providedToken = $req.Headers['X-PatchBay-Token']
echo   if ^(-not $providedToken -or $providedToken -cne $expectedToken^) {
echo     $res.StatusCode = 403
echo     $denyBytes = [System.Text.Encoding]::UTF8.GetBytes^('{"error":"unauthorized"}'^)
echo     $res.ContentType = 'application/json; charset=utf-8'
echo     $res.ContentLength64 = $denyBytes.Length
echo     $res.OutputStream.Write^($denyBytes, 0, $denyBytes.Length^)
echo     $res.Close^(^)
echo     continue
echo   }
echo   $path = $req.Url.AbsolutePath
echo   $body = '{}'
echo   if ^($path -eq '/health' -and $req.HttpMethod -eq 'GET'^) {
echo     $os = ^(Get-CimInstance Win32_OperatingSystem^).Caption
echo     $payload = @{ status = 'ok'; version = '1.1.0'; hostname = $env:COMPUTERNAME; os = $os }
echo     $body = $payload ^| ConvertTo-Json -Compress
echo   } elseif ^($path -eq '/scan' -and $req.HttpMethod -eq 'GET'^) {
echo     $os = ^(Get-CimInstance Win32_OperatingSystem^).Caption
echo     $cpu = ^(Get-CimInstance Win32_Processor ^| Select-Object -First 1^).Name
echo     $cs = Get-CimInstance Win32_ComputerSystem
echo     $mem = [math]::Round^($cs.TotalPhysicalMemory / 1GB, 0^)
echo     $gpu = ^(Get-CimInstance Win32_VideoController ^| Select-Object -First 1^).Name
echo     $board = Get-CimInstance Win32_BaseBoard
echo     $bios = Get-CimInstance Win32_BIOS
echo     $drivers = @(Get-CimInstance Win32_PnPSignedDriver ^| Where-Object { $_.DeviceName -ne $null -and $_.DriverVersion -ne $null } ^| Select-Object DeviceName, DriverVersion, DriverDate, Manufacturer, HardWareID, DeviceClass, LocationInfo, InfName)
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
echo   } elseif ^($path -eq '/devmgmt' -and $req.HttpMethod -eq 'POST'^) {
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
) > "%INSTALL_DIR%\\PatchBay-Agent.ps1"

echo [2/4] Creating Silent Desktop Launcher...
(
echo Set WshShell = CreateObject^("WScript.Shell"^)
echo Set fso = CreateObject^("Scripting.FileSystemObject"^)
echo installDir = WshShell.ExpandEnvironmentStrings^("%LOCALAPPDATA%\\PatchBay"^)
echo WshShell.Run "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File """ ^& installDir ^& "\\PatchBay-Agent.ps1""", 0, False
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
echo     WshShell.Run """" ^& p ^& """ --app=${launchUrl}", 1, False
echo     launched = True
echo     Exit For
echo   End If
echo Next
echo If Not launched Then
echo   WshShell.Run "${launchUrl}", 1, False
echo End If
) > "%INSTALL_DIR%\\Launch-PatchBay.vbs"

echo [3/4] Creating Uninstaller...
(
echo @echo off
echo taskkill /F /FI "WINDOWTITLE eq PatchBay*" 2^>nul
echo powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"CommandLine like '%%PatchBay-Agent.ps1%%'\" | Invoke-CimMethod -MethodName Terminate" 2^>nul
echo del /Q "%%USERPROFILE%%\\Desktop\\PatchBay.lnk" 2^>nul
echo del /Q "%%APPDATA%%\\Microsoft\\Windows\\Start Menu\\Programs\\PatchBay.lnk" 2^>nul
echo rmdir /S /Q "%%LOCALAPPDATA%%\\PatchBay"
echo echo PatchBay bridge uninstalled cleanly.
echo pause
) > "%INSTALL_DIR%\\Uninstall-PatchBay.bat"

echo [4/4] Creating Desktop and Start Menu Shortcuts...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ws = New-Object -ComObject WScript.Shell; " ^
  "$s1 = $ws.CreateShortcut('%USERPROFILE%\\Desktop\\PatchBay.lnk'); " ^
  "$s1.TargetPath = 'wscript.exe'; " ^
  "$s1.Arguments = '\"%INSTALL_DIR%\\Launch-PatchBay.vbs\"'; " ^
  "$s1.WorkingDirectory = '%INSTALL_DIR%'; " ^
  "$s1.Description = 'PatchBay PC Driver Scanner'; " ^
  "$s1.IconLocation = '%SystemRoot%\\System32\\SHELL32.dll,21'; " ^
  "$s1.Save(); " ^
  "$s2 = $ws.CreateShortcut('%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\PatchBay.lnk'); " ^
  "$s2.TargetPath = 'wscript.exe'; " ^
  "$s2.Arguments = '\"%INSTALL_DIR%\\Launch-PatchBay.vbs\"'; " ^
  "$s2.WorkingDirectory = '%INSTALL_DIR%'; " ^
  "$s2.Description = 'PatchBay PC Driver Scanner'; " ^
  "$s2.IconLocation = '%SystemRoot%\\System32\\SHELL32.dll,21'; " ^
  "$s2.Save()"

echo.
echo ============================================================================
echo   Installation Complete!
echo   - Desktop shortcut created: PatchBay
echo   - Start Menu shortcut created: PatchBay
echo   - Authenticated local WMI Hardware Bridge ready on 127.0.0.1:47821
echo ============================================================================
echo.
echo Launching PatchBay now...
start "" wscript.exe "%INSTALL_DIR%\\Launch-PatchBay.vbs"
timeout /t 3 >nul
`;
}

/**
 * Generates and downloads a self-contained Windows `.bat` bootstrapper that
 * installs the authenticated local PowerShell WMI bridge into `%LOCALAPPDATA%\PatchBay`,
 * creates Desktop/Start Menu shortcuts, and opens the web UI in standalone mode.
 */
export function downloadWindowsInstaller(appUrl: string) {
  const token = generateAgentToken();
  try {
    localStorage.setItem(AGENT_TOKEN_STORAGE_KEY, token);
  } catch {
    // Ignore storage quota errors.
  }

  const batScript = buildWindowsInstallerBat(appUrl, token);
  const blob = new Blob([batScript], { type: 'application/x-bat' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Install-PatchBay-Windows.bat';
  a.click();
  URL.revokeObjectURL(url);
}
