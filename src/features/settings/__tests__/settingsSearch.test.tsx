import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shortcutSheet } from '@/lib/shared/shortcuts';
import { useSettingsStore } from '@/store/useSettingsStore';
import { SETTINGS_SECTIONS } from '../components/SettingsNavigation';
import { filterSettingsSections } from '../lib/settingsSearch';
import SettingsDrawer from '../SettingsDrawer';

const platform = vi.hoisted(() => ({ electron: false }));
vi.mock('next-themes', () => ({
  useTheme: () => ({ theme: 'dark', resolvedTheme: 'dark', setTheme: vi.fn() }),
}));
vi.mock('@/lib/shared/platform', async (orig) => ({
  ...((await orig()) as object),
  isElectron: () => platform.electron,
  getElectronAPI: () => null,
}));

const find = (query: string) => filterSettingsSections(query, SETTINGS_SECTIONS).map((s) => s.id);

afterEach(() => {
  cleanup();
  platform.electron = false;
});

describe('settings filter', () => {
  it.each([
    ['web', false],
    ['desktop', true],
  ])('finds every setting by the title it shows (%s)', (_name, electron) => {
    platform.electron = electron;
    const { updateSettings, updateProxy } = useSettingsStore.getState();
    updateSettings({ followRedirects: true });
    updateProxy({ type: 'http' });
    let titles = 0;
    for (const { id } of SETTINGS_SECTIONS) {
      render(<SettingsDrawer open onOpenChange={() => undefined} initialSection={id} />);
      const missing = [...document.querySelectorAll('[data-setting-title]')]
        // Without the "Desktop only" badge some titles carry.
        .map((el) => (el.querySelector('span')?.firstChild ?? el).textContent ?? '')
        .filter((title) => ++titles && !find(title).includes(id));
      expect(missing, `${id}: add these to settingsSearch.ts`).toEqual([]);
      cleanup();
    }
    expect(titles).toBeGreaterThan(50);
  });

  it('puts the section that says it in one setting first', () => {
    expect(find('follow redirects')[0]).toBe('requests');
    expect(find('redirects max')[0]).toBe('requests');
    expect(find('localhost')[0]).toBe('security');
    expect(find('kerberos')).toEqual(['proxy']);
    expect(find('OpenAI')).toEqual(['ai']);
    expect(find('  proxy ')[0]).toBe('proxy');
  });

  it('needs every word, though not next to each other', () => {
    expect(find('density theme')).toEqual(['appearance']);
    expect(find('density kerberos')).toEqual([]);
    expect(find('')).toHaveLength(SETTINGS_SECTIONS.length);
  });

  it('finds a shortcut by what it does', () => {
    for (const { shortcuts } of shortcutSheet(true, false)) {
      for (const { description } of shortcuts) expect(find(description)).toContain('shortcuts');
    }
  });
});
