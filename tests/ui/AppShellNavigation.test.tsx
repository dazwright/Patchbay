/**
 * @fileoverview UI smoke tests for the 3-section PatchBay navigation shell.
 */

import React from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import App from '../../src/App';

describe('PatchBay 3-section shell navigation', () => {
  beforeEach(() => {
    localStorage.clear();
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('switches cleanly between Driver Updates, Driver Health, and Disk Usage sections', () => {
    render(<App />);

    const updatesTab = screen.getByRole('tab', { name: /updates/i });
    const healthTab = screen.getByRole('tab', { name: /health/i });
    const diskTab = screen.getByRole('tab', { name: /disk/i });

    expect(updatesTab).toHaveAttribute('aria-selected', 'true');
    expect(healthTab).toHaveAttribute('aria-selected', 'false');
    expect(diskTab).toHaveAttribute('aria-selected', 'false');

    fireEvent.click(healthTab);
    expect(healthTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/Driver Stability & Crash Telemetry/i)).toBeInTheDocument();

    fireEvent.click(diskTab);
    expect(diskTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/Storage Telemetry & Allowlisted Cleanup/i)).toBeInTheDocument();

    fireEvent.click(updatesTab);
    expect(updatesTab).toHaveAttribute('aria-selected', 'true');
  });
});
