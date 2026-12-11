import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/store/useSettingsStore';
import { AccentProvider } from '../AccentProvider';
import { applyDensityHint } from '../densityHint';

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.density;
  useSettingsStore.setState((state) => ({ settings: { ...state.settings, density: undefined } }));
});

describe('density boot hint', () => {
  it('applies a remembered compact density before React mounts', () => {
    localStorage.setItem('restura:density', 'compact');
    applyDensityHint();
    expect(document.documentElement.dataset.density).toBe('compact');
  });

  it('leaves the default density when nothing is remembered', () => {
    applyDensityHint();
    expect(document.documentElement.dataset.density).toBeUndefined();
  });

  it('remembers the density the settings apply, for the next load', async () => {
    render(<AccentProvider>{null}</AccentProvider>);
    await act(async () => {
      useSettingsStore.getState().updateSettings({ density: 'compact' });
    });
    await vi.waitFor(() => expect(localStorage.getItem('restura:density')).toBe('compact'));
    await act(async () => {
      useSettingsStore.getState().updateSettings({ density: 'comfortable' });
    });
    expect(localStorage.getItem('restura:density')).toBeNull();
    expect(document.documentElement.dataset.density).toBeUndefined();
  });
});
