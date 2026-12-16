---
description: Core Electron and Windows native backend guidelines for PatchBay.
---

# Core Backend Rules (`electron/`)

- All Electron main/preload/helper files use **CommonJS (`.cjs`)** because `package.json` sets `"type": "module"`.
- **Integrity & Security First**:
  - Never bypass or weaken SHA-256 integrity checks or Authenticode signature validation before invoking `pnputil.exe`.
  - Validate archive magic headers (`.zip` `PK`, `.7z` `37 7A BC AF 27 1C`) and expected byte sizes on downloaded SDIO files.
  - Prefer SDIO's official HTTPS WebSeed (`SDIO_Update.torrent`) over BitTorrent P2P so restricted networks work without P2P traffic.
- **Honest Execution**:
  - Never simulate or report a successful driver patch when an elevated command, download, or `pnputil.exe` step failed or was canceled by UAC.
  - Launch UAC-elevated Windows binaries via PowerShell `Start-Process` (with `shell.openPath` fallback) rather than raw `child_process.spawn()`.
- **IPC Contract Discipline**:
  - Whenever adding, renaming, or changing an `ipcMain.handle` channel or return shape in `main.cjs`, update `electron/preload.cjs` and `src/types/electron.d.ts` in the same change.
- **Testability**:
  - Keep pure logic (version comparison, HWID normalization, bencode decoding, manifest hashing, event-log parsing, stability scoring, allowlist validation) exported or cleanly factored so `tests/core/` can test it without booting Electron.
- **Section 2 (Driver Health), Section 3 (Disk Cleaner) & Section 4 (Installed Apps) Safety Guardrails**:
  - **Driver Health (`electron/driverHealth.cjs`)**: Keep health scans strictly read-only and non-elevated; degrade gracefully if Event Log channels or `C:\Windows\Minidump` return access denied.
  - **Disk Cleaner (`electron/diskCleaner.cjs`)**: Never accept raw filesystem deletion paths from the renderer. Map allowlisted `CleanupCategoryId` values inside the main process, resolve canonical paths, reject symlinks/reparse points/`..` traversal and protected OS/user directories, never run `pnputil /delete-driver /force` or remove active `.inf` packages, and report locked files honestly under `skippedLocked`.
  - **Installed Apps (`electron/appManager.cjs` & `electron/appKnowledgeBase.cjs`)**:
    - **ID-only IPC**: Never accept raw uninstall command strings or raw filesystem deletion paths from the renderer. Resolve `appIds` and `leftoverIds` strictly against the in-memory scan snapshot cached inside `electron/appManager.cjs`.
    - **Leftover path allowlist & overlap check**: Reject drive roots, `C:\Windows`, top-level `C:\Program Files` / `Program Files (x86)`, shared vendor roots (`%APPDATA%\Microsoft`, `%LOCALAPPDATA%\Google`, etc.), symlinks/reparse points, `..` traversal, UNC paths, and any folder still referenced by another installed app's `InstallLocation`.
    - **Sequential uninstall mutex**: Never spawn concurrent uninstallers; process queued `appIds` strictly one-by-one and report UAC cancellations or non-zero exit codes honestly.
    - **Protected-app gate**: Hide `system_critical` apps by default and refuse uninstalling them unless `allowProtectedOverride: true` is explicitly passed after Expert unlock.
