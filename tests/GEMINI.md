---
description: Testing conventions and isolation rules for PatchBay Vitest suites.
---

# Testing Rules (`tests/`)

- **Deterministic & Safe**:
  - Tests must run completely offline and never execute live Windows driver updates, `pnputil.exe`, WMI mutations, or real network downloads.
  - Mock `window.electronAPI` via `tests/helpers/mockElectronApi.ts` for all renderer/UI tests.
- **Directory Layout**:
  - `tests/core/` — Unit tests for pure logic in `electron/` (`sdio.cjs`, hashing, version/HWID helpers) and `src/services/`.
  - `tests/ui/` — React component & interaction tests (Node inspector safety alerts, modal flows, telemetry states).
  - `tests/helpers/` — Shared fixtures and `window.electronAPI` mock factories.
- **Independence**:
  - Write tests against public contracts (`src/types/electron.d.ts`, exported functions, rendered DOM/ARIA roles) rather than brittle internal CSS class names.
  - If a test uncovers a real bug in Core or Design, report it clearly rather than distorting test expectations.
