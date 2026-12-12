import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { AccentProvider } from '@/components/providers/AccentProvider';
import { useSettingsStore } from '@/store/useSettingsStore';
import { AppearanceSection } from '../sections/AppearanceSection';

describe('Appearance density', () => {
  beforeEach(() => {
    useSettingsStore.setState((state) => ({ settings: { ...state.settings, density: undefined } }));
    delete document.documentElement.dataset.density;
  });

  it('switches to compact and back, mirroring the choice onto <html data-density>', async () => {
    const user = userEvent.setup();
    render(
      <AccentProvider>
        <AppearanceSection />
      </AccentProvider>
    );
    expect(document.documentElement.dataset.density).toBeUndefined();

    await user.click(screen.getByRole('radio', { name: 'Compact' }));
    expect(useSettingsStore.getState().settings.density).toBe('compact');
    expect(document.documentElement.dataset.density).toBe('compact');

    await user.click(screen.getByRole('radio', { name: 'Comfortable' }));
    expect(useSettingsStore.getState().settings.density).toBe('comfortable');
    expect(document.documentElement.dataset.density).toBeUndefined();
  });

  it('follows density changes made elsewhere (command palette, rehydration)', () => {
    render(<AccentProvider>{null}</AccentProvider>);
    act(() => {
      useSettingsStore.getState().updateSettings({ density: 'compact' });
    });
    expect(document.documentElement.dataset.density).toBe('compact');
  });
});
