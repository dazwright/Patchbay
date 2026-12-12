---
name: ui-design
description: >-
  Use this skill when designing, styling, or updating PatchBay React UI components,
  layout, CAD blueprint visuals, modals, drawers, or interactive states in
  src/components/, src/index.css, or src/App.tsx.
---

# PatchBay UI & Design Workflow

Use this workflow when working on the **Design / UI** track independently of Electron backend internals.

## Scope

- **Primary files**: `src/components/*`, `src/index.css`, `src/App.tsx` (presentation & layout)
- **Read-only contract**: `src/types/electron.d.ts`, `src/types/driver.ts`
- **Avoid touching**: `electron/*.cjs` and `src/services/*`. If a design requires new backend data, note the needed contract change instead of silently rewriting Electron internals.

## Procedure

1. **Respect the CAD Blueprint design system**:
   - Base `#070D14`, elevated drawers `#0A131F` / `#0B1624`, sky accents `#38BDF8`, emerald verified `#34D399`, amber warning `#FBBF24`, rose critical/error.
   - Use `font-mono` (`JetBrains Mono` + `tabular-nums`) for versions, HWIDs, hashes, and telemetry counters.
2. **Keep web preview working**:
   - Guard all `window.electronAPI` calls so the UI renders cleanly in a standard browser via `npm run dev` (even when Electron is absent).
3. **Preserve user-safety UI**:
   - Never bypass or hide SHA-256 integrity alerts, hash mismatch warnings, or risk-acknowledgment modals.
4. **Verify visually & structurally**:
   - Check responsive layout and dark contrast in the Vite dev preview when making significant visual changes.

## Validation

Run these checks before finishing a Design task:

```powershell
npm run lint
npm test
npm run build
```
