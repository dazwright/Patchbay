/**
 * @fileoverview Global Vitest + jsdom test environment bootstrap.
 *
 * Registers `@testing-library/jest-dom` matchers, polyfills `ResizeObserver`
 * (required by `TopologyCanvas`'s SVG bus-trace layout observer), and ensures
 * mounted React trees are cleaned up after each test case.
 */

import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

afterEach(() => {
  cleanup();
});
