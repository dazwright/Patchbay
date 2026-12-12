---
description: Project-wide architecture, track boundaries (Core, Design, Testing), and workflow rules for PatchBay.
---

# PatchBay Workspace Rules

PatchBay is a Windows desktop application built with **Electron** (`electron/*.cjs`), **Vite**, **React 19**, **TypeScript**, and **Tailwind CSS v4** (`src/`).

## 1. Independent Development Tracks

Keep **Core Code**, **Design**, and **Testing** changes decoupled unless the user explicitly asks for a cross-cutting feature:

| Track | Scope | Boundary Rule |
| :--- | :--- | :--- |
| **Core Code** | `electron/`, `src/services/`, `src/hooks/` | Owns Windows WMI/PnP scanning, SDIO HTTPS WebSeed sync, SHA-256 verification, and installer execution. Do not restyle UI components during core tasks. |
| **Shared Contract** | `electron/preload.cjs`, `src/types/electron.d.ts`, `src/types/driver.ts` | Defines the typed `window.electronAPI` bridge and shared domain models. Any change here must keep `preload.cjs` and `electron.d.ts` strictly in sync. |
| **Design / UI** | `src/components/`, `src/index.css`, `src/App.tsx` (layout/UI) | Owns layout, visual styling, CAD schematic theme, and interaction flows. Do not add PowerShell commands, filesystem access, or parsing logic inside UI components. |
| **Testing** | `tests/` | Owns deterministic unit, contract, and UI component tests. Do not silently weaken assertions or alter production behavior just to make a test pass. |

## 2. Git Branching & Promotion Discipline (Staging -> Production)

- **`main` is Production**: Never commit or push experimental work directly to `main`. Only promote tested changes from `develop` via Pull Request after all CI checks pass.
- **`develop` is Staging**: Merge completed track branches here first. Pushing to `develop` runs the full CI gate and publishes a downloadable **Staging Windows `.exe`** under GitHub Releases (`staging-latest` Pre-release) for real-machine testing before promoting to `main`.
- **Track branches** (branch off `develop`):
  - `core/<topic>`
  - `design/<topic>`
  - `test/<topic>`
- **Production releases**: Merging `develop` -> `main` builds the Production installer; tagging `v*` on `main` creates a GitHub Release.

## 3. Standard Verification Commands

Run the checks relevant to the track you touched before finishing:
- TypeScript check: `npm run lint`
- Automated tests: `npm test`
- Electron syntax check: `node -c electron/main.cjs`, `node -c electron/preload.cjs`, `node -c electron/sdio.cjs`
- Electron renderer bundle: `npm run build:electron`
