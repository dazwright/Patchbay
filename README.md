# PatchBay (`patchbay.exe`) — Hardware Topology & Driver Diagnostic

PatchBay is a bare-metal Windows desktop utility (React, TypeScript, Vite, and Electron) featuring an interactive motherboard bus topology CAD schematic, native `Win32_PnPSignedDriver` WMI scanning, CVE security advisory detection, and a coordinated `.inf` update pipeline.

## Automatic Windows `.exe` Build via GitHub Actions

This repository includes `.github/workflows/build-windows.yml`, which automatically builds installable Windows `.exe` binaries on `windows-latest` runners whenever you push to `main`/`master` or push a `v*` tag.

1. **Push to GitHub**:
   ```bash
   git add .
   git commit -m "Build PatchBay desktop utility"
   git push -u origin main
   ```
2. **Download the `.exe` Artifact**:
   - Open your GitHub repository &rarr; **Actions** &rarr; **Build Windows Installer (.exe)**.
   - Download **PatchBay-Windows-Installer**, containing:
     - `PatchBay-Setup-1.0.0.exe` (NSIS Windows Installer)
     - `PatchBay-Portable-1.0.0.exe` (Standalone Portable `.exe`)
3. **Publish a Release (optional)**:
   ```bash
   git tag v1.0.0
   git push origin v1.0.0
   ```

## Local Windows `.exe` Build

```bash
npm install
npm run dist:win
```

## License

This project is licensed under the [MIT License](LICENSE).
