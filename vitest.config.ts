/**
 * @fileoverview Vitest configuration for PatchBay's offline Core & UI test suites.
 *
 * Runs React component tests under `jsdom` with `@testing-library/jest-dom`
 * (`tests/setup.ts`). Individual suites (such as `ElectronNoSampleData.test.tsx`)
 * can override `__ELECTRON_BUILD__` dynamically via `vi.stubGlobal`.
 */

import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  define: {
    __ELECTRON_BUILD__: 'false',
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, '.'),
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}'],
  },
});
