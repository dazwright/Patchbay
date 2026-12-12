---
description: UI/UX and visual design rules for PatchBay React components.
---

# Design & UI Rules (`src/components/`)

- **Visual System (Technical CAD Blueprint)**:
  - Canvas background: `#070D14` (`.cad-grid-bg` grid overlay).
  - Surfaces / drawers: `#0A131F` and `#0B1624` with subtle sky borders (`border-sky-500/20` to `/30`).
  - Accents: `#38BDF8` (primary telemetry / interactive), `#34D399` (verified / healthy), `#FBBF24` (warning / caution), `rose-400`/`rose-500` (critical / hash mismatch / error).
  - Typography: `Inter` for labels/prose and `JetBrains Mono` (`font-mono`, `tabular-nums`) for versions, HWIDs, SHA-256 digests, and console logs.
- **Strict Separation from Core**:
  - Components must treat `window.electronAPI` as a read/invoke contract defined in `src/types/electron.d.ts`. Do not embed PowerShell syntax, file path manipulation, or network fetching inside UI components.
  - Always handle the non-Electron web preview state (`!window.electronAPI?.isElectron`) cleanly so Design work can be previewed in a browser via `npm run dev`.
- **Safety UX**:
  - Never remove or hide SHA-256 hash warnings, mismatch blockers, or user risk-acknowledgment modals when updating driver packages.
