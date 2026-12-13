/**
 * @fileoverview UI smoke tests for the 4-section PatchBay navigation shell.
 */

import React from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import App from '../../src/App';

describe('PatchBay 4-section shell navigation', () => {
  beforeEach(() => {
    localStorage.clear();
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('switches cleanly between Drivers, PC Health, Disk Cleanup, and Apps sections', () => {
    render(<App />);

    const updatesTab = screen.getByRole('tab', { name: /drivers/i });
    const healthTab = screen.getByRole('tab', { name: /pc health/i });
    const diskTab = screen.getByRole('tab', { name: /disk cleanup/i });
    const appsTab = screen.getByRole('tab', { name: /^apps/i });

    expect(updatesTab).toHaveAttribute('aria-selected', 'true');
    expect(healthTab).toHaveAttribute('aria-selected', 'false');
    expect(diskTab).toHaveAttribute('aria-selected', 'false');
    expect(appsTab).toHaveAttribute('aria-selected', 'false');

    fireEvent.click(healthTab);
    expect(healthTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/PC Stability & Hardware Health/i)).toBeInTheDocument();

    fireEvent.click(diskTab);
    expect(diskTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/Free Up Disk Space/i)).toBeInTheDocument();

    fireEvent.click(appsTab);
    expect(appsTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: /Installed Apps/i })).toBeInTheDocument();

    fireEvent.click(updatesTab);
    expect(updatesTab).toHaveAttribute('aria-selected', 'true');
  });
});
