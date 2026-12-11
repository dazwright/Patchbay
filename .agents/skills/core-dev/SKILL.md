---
name: core-dev
description: >-
  Use this skill when developing, debugging, or refactoring PatchBay core backend
  and logic code in electron/, src/services/, or src/hooks/ (WMI scanning, SDIO
  HTTPS WebSeed, SHA-256 verification, IPC handlers, or pnputil.exe execution).
---

# PatchBay Core Development Workflow

Use this workflow when working on the **Core Code** track independently of visual UI styling.

## Scope

- **Primary files**: `electron/main.cjs`, `electron/sdio.cjs`, `src/services/*`, `src/hooks/*`
- **Shared contract (update only when API shape changes)**: `electron/preload.cjs`, `src/types/electron.d.ts`, `src/types/driver.ts`
- **Avoid touching**: `src/components/*` and `src/index.css`, unless a contract change strictly requires minimal prop wiring.

## Procedure

1. **Check the contract first**: Read `electron/preload.cjs` and `src/types/electron.d.ts` before changing any IPC handler signature or return payload.
2. **Preserve security & reliability guarantees**:
   - Keep cryptographic SHA-256 and Authenticode checks intact before any `pnputil.exe` invocation.
   - Prefer HTTPS WebSeed over BitTorrent P2P for SDIO downloads; keep header and byte-length validation in place.
   - Surface real errors (`exitCode`, `hresult`, `error`) back through IPC rather than swallowing failures.
3. **Keep logic testable**: Factor pure parsing, matching, and hashing helpers so they can be imported directly by `tests/core/`.
4. **Update contract & core tests**: If an IPC channel or exported helper changed, update `electron/preload.cjs`, `src/types/electron.d.ts`, and matching tests in `tests/core/`.

## Validation

Run these checks before finishing a Core task:

```powershell
node -c electron/main.cjs
node -c electron/preload.cjs
node -c electron/sdio.cjs
npm run lint
npm test
npm run build:electron
```
