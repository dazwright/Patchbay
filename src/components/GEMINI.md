---
description: UI/UX and visual design rules for PatchBay React components.
---

# Design & UI Rules (`src/components/`)

- **Visual System (Technical CAD Blueprint)**:
  - Canvas background: `#070D14` (`.cad-grid-bg` grid overlay).
  - Surfaces / drawers: `#0A131F` and `#0B1624` with subtle borders (`border-sky-500/20` to `/30`).
  - **Consistent Semantic Button Palette** (defined in `src/index.css` — NEVER reuse these fills on non-buttons):
    - `.pb-btn-positive`: Solid Emerald Green (`#10B981`, dark text) for positive primary actions (Update, Free Up Space, Analyze, Download/Sync, Import, Done).
    - `.pb-btn-danger` / `.pb-btn-danger-outline`: Signal Red (`#DC2626`) for destructive or high-risk override actions (Uninstall, Remove Leftovers, Install Anyway on hash mismatch, Clear History), always paired with icons + explicit labels.
    - `.pb-btn-caution` / `.pb-btn-caution-outline`: Warm Amber (`#F59E0B`) for admin-elevation or review-required triggers.
    - `.pb-btn-action`: Outlined Sky Blue (`#38BDF8`) for scan/refresh, preview, cross-section navigation, and active tabs/filters.
    - `.pb-btn-secondary`: Neutral Slate for Cancel, Close, Back, external tools (Device Manager, System Restore, websites), and secondary controls.
  - **Non-Button Status & Color-Blind Accessibility**:
    - Never apply button fills or interactive sky-blue pills to non-button headers, eyebrows, KPI cards, or metadata tags (use neutral slate/white or `.pb-badge-neutral`).
    - Non-button alerts use 4px left-striped banners (`.pb-alert-critical`, `.pb-alert-warning`, `.pb-alert-ok`, `.pb-alert-info`).
    - Always pair color with distinct icons (`ShieldAlert` for red critical/error, `AlertTriangle` for amber caution, `CheckCircle2`/`ShieldCheck` for teal healthy/verified) and explicit text labels so red-green color-blind users never rely on color alone.
  - Typography: `Inter` for labels/prose and `JetBrains Mono` (`font-mono`, `tabular-nums`) for versions, HWIDs, SHA-256 digests, and console logs.
- **Strict Separation from Core**:
  - Components must treat `window.electronAPI` as a read/invoke contract defined in `src/types/electron.d.ts`. Do not embed PowerShell syntax, file path manipulation, or network fetching inside UI components.
  - Always handle the non-Electron web preview state (`!window.electronAPI?.isElectron`) cleanly so Design work can be previewed in a browser via `npm run dev`.
- **Safety UX**:
  - Never remove or hide SHA-256 hash warnings, mismatch blockers, or user risk-acknowledgment modals when updating driver packages.
