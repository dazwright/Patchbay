---
name: qa-testing
description: >-
  Use this skill when writing, running, or expanding automated unit, contract, or
  React component tests for PatchBay in tests/, or auditing regressions without
  modifying core application behavior.
---

# PatchBay Testing & QA Workflow

Use this workflow when working on the **Testing** track independently of Core and Design implementation.

## Scope

- **Primary files**: `tests/core/*`, `tests/ui/*`, `tests/helpers/*`, `vitest.config.ts`
- **Avoid touching**: Production code in `electron/` and `src/` unless the user explicitly asks to fix a bug uncovered by a failing test.

## Procedure

1. **Test against contracts, not internals**:
   - For Core tests (`tests/core/`), test pure exported functions (version comparison, SDIO parsers, HWID matching, hashing) and verify that `electron/preload.cjs` exposes every method declared in `src/types/electron.d.ts`.
   - For UI tests (`tests/ui/`), use `createMockElectronApi()` from `tests/helpers/mockElectronApi.ts` and assert user-visible text, roles, and disabled/enabled safety gates.
2. **Keep every test offline and safe**:
   - Never invoke `pnputil.exe`, WMI mutations, PowerShell elevation, or live external HTTP requests in automated tests.
3. **Report bugs clearly**:
   - If a new test exposes a real defect in Core or Design, keep the failing test expectation accurate and report the root cause so it can be fixed on the appropriate track.

## Validation

Run the test suite and type check before finishing:

```powershell
npm test
npm run lint
```
