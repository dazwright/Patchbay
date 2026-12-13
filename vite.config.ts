/**
 * @fileoverview Vite build and dev-server configuration for PatchBay.
 *
 * Supports two build targets via `--mode`:
 *   - **Default (`web` / PWA)**: Uses `/` base path, registers the Workbox PWA
 *     service worker (`vite-plugin-pwa`), and sets `__ELECTRON_BUILD__ = false`.
 *   - **Electron (`--mode electron`)**: Uses relative `./` asset paths for
 *     `BrowserWindow.loadFile`, omits the PWA service worker, and compiles
 *     `__ELECTRON_BUILD__ = true` so sample/preview fallbacks are stripped out.
 */

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(({ mode, command }) => {
  const isElectron = mode === 'electron';
  const isBuild = command === 'build';

  // Strict production CSP injected at build time so `file://` Electron builds
  // enforce script/network isolation without interfering with Vite dev HMR.
  const prodCsp = isElectron
    ? "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none';"
    : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' http://127.0.0.1:47821; object-src 'none'; base-uri 'self'; form-action 'none';";

  return {
    base: isElectron ? './' : '/',
    define: {
      __ELECTRON_BUILD__: JSON.stringify(isElectron),
    },
    plugins: [
      react(),
      tailwindcss(),
      ...(isBuild
        ? [
            {
              name: 'patchbay-inject-csp',
              transformIndexHtml(html: string) {
                return html.replace(
                  '<meta charset="UTF-8" />',
                  `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${prodCsp}" />`
                );
              },
            },
          ]
        : []),
      ...(isElectron
        ? []
        : [
            VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['favicon.ico', 'apple-touch-icon.png', 'icon.svg'],
        manifest: {
          id: '/',
          name: 'PatchBay — PC Driver Updater & Health Check',
          short_name: 'PatchBay',
          description:
            'Easily scan, update, and check the health of your Windows PC drivers.',
          theme_color: '#070D14',
          background_color: '#070D14',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
          ]),
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
