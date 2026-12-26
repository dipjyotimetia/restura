import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/store/useSettingsStore';
import SettingsDrawer from '../SettingsDrawer';

vi.mock('next-themes', () => ({
  useTheme: () => ({ theme: 'dark', resolvedTheme: 'dark', setTheme: vi.fn() }),
}));

vi.mock('@/lib/shared/platform', async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, isElectron: vi.fn(() => false), getElectronAPI: vi.fn(() => null) };
});

beforeEach(() => {
  useSettingsStore.getState().resetSettings();
});

describe('SettingsDrawer (A11)', () => {
  it('filters sections by name and keyword', async () => {
    const user = userEvent.setup();
    render(<SettingsDrawer open onOpenChange={vi.fn()} />);
    const nav = screen.getByRole('navigation', { name: /settings sections/i });

    await user.type(screen.getByRole('searchbox', { name: /filter settings/i }), 'proxy');
    expect(within(nav).getByRole('button', { name: /^Proxy$/ })).toBeInTheDocument();
    expect(within(nav).queryByRole('button', { name: /^About$/ })).toBeNull();

    await user.clear(screen.getByRole('searchbox', { name: /filter settings/i }));
    await user.type(screen.getByRole('searchbox', { name: /filter settings/i }), 'theme');
    // "theme" is a keyword of General/Appearance, not a section label.
    expect(within(nav).getByRole('button', { name: /^Appearance$/ })).toBeInTheDocument();
    expect(within(nav).queryByRole('button', { name: /^Proxy$/ })).toBeNull();

    await user.clear(screen.getByRole('searchbox', { name: /filter settings/i }));
    await user.type(screen.getByRole('searchbox', { name: /filter settings/i }), 'zzzz');
    expect(within(nav).getByText(/no matching settings/i)).toBeInTheDocument();
  });

  it('resets settings to defaults after confirmation', async () => {
    const user = userEvent.setup();
    useSettingsStore.getState().updateSettings({ accent: '#22c55e', autoSaveHistory: false });
    render(<SettingsDrawer open onOpenChange={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Reset all settings' }));
    expect(useSettingsStore.getState().settings.accent).toBe('#22c55e');
    await user.click(screen.getByRole('button', { name: 'Reset settings' }));

    expect(useSettingsStore.getState().settings.accent).toBe('#2e91ff');
    expect(useSettingsStore.getState().settings.autoSaveHistory).not.toBe(false);
  });

  it('offers a compact section picker for narrow widths', async () => {
    const user = userEvent.setup();
    render(<SettingsDrawer open onOpenChange={vi.fn()} />);
    const picker = screen.getByRole('combobox', { name: /settings section/i });
    await user.selectOptions(picker, 'shortcuts');
    expect(screen.getAllByText('Shortcuts').length).toBeGreaterThan(1);
  });

  it('opens with focus on the settings filter, not on the first button', async () => {
    render(<SettingsDrawer open onOpenChange={vi.fn()} />);
    const filter = screen.getByRole('searchbox', { name: /filter settings/i });
    await vi.waitFor(() => expect(filter).toHaveFocus());
    expect(screen.getByRole('button', { name: 'Close settings' })).not.toHaveFocus();
  });

  it.each([
    ['ai', 'AI'],
    ['mcp', 'MCP server'],
    ['secrets', 'Keychain secrets'],
  ] as const)('web: a link to %s says it needs the desktop app', (section, title) => {
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection={section} />);
    expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
    expect(screen.getByText(/needs the Restura desktop app/)).toBeInTheDocument();
    // Listed while it is open, so the list still shows where the user is.
    expect(screen.getByRole('button', { name: title })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /download desktop app/i })).toHaveAttribute(
      'href',
      expect.stringContaining('releases')
    );
  });

  it('sets the response size limit in whole megabytes, within its range', async () => {
    render(<SettingsDrawer open initialSection="requests" onOpenChange={vi.fn()} />);
    const field = screen.getByRole('spinbutton', { name: 'Response size limit in megabytes' });
    expect(field).toHaveValue(50);
    for (const [typed, kept] of [
      ['120', 120],
      ['12.4', 12],
      ['900', 200],
      ['0', 1],
    ] as const) {
      fireEvent.change(field, { target: { value: typed } });
      fireEvent.blur(field);
      expect(useSettingsStore.getState().settings.maxResponseMb).toBe(kept);
    }
  });

  it('reports the section the user picks, not the one it was opened on', async () => {
    const onSectionChange = vi.fn();
    render(<SettingsDrawer open onOpenChange={vi.fn()} onSectionChange={onSectionChange} />);
    expect(onSectionChange).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Proxy' }));
    expect(onSectionChange.mock.calls).toEqual([['proxy']]);
  });

  it('closes itself before the cookies dialog opens, so no dialog covers another', async () => {
    const order: string[] = [];
    const onCookies = () => order.push('cookies');
    window.addEventListener('restura:open-cookies', onCookies);
    render(
      <SettingsDrawer
        open
        initialSection="requests"
        onOpenChange={(open) => order.push(open ? 'open' : 'closed')}
      />
    );
    await userEvent.click(screen.getByRole('button', { name: 'Manage cookies' }));
    window.removeEventListener('restura:open-cookies', onCookies);
    expect(order).toEqual(['closed', 'cookies']);
  });

  it.each([
    ['Verify SSL certificates', { verifySsl: true }, /server can be impersonated/],
    [
      'Send Authorization to other hosts on redirect',
      { followAuthHeader: false },
      /sends your credentials there/,
    ],
  ] as const)('%s: warns on the page while the unsafe value is on', async (name, safe, warning) => {
    useSettingsStore.getState().updateSettings(safe);
    render(<SettingsDrawer open initialSection="requests" onOpenChange={vi.fn()} />);
    expect(screen.queryByText(warning)).toBeNull();
    expect(screen.getByRole('button', { name: `About ${name}` })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('switch', { name }));
    expect(screen.getByText(warning)).toBeInTheDocument();
  });

  it('"Store and send cookies" is the opposite of the saved "disable" setting', async () => {
    render(<SettingsDrawer open initialSection="requests" onOpenChange={vi.fn()} />);
    const cookies = screen.getByRole('switch', { name: 'Store and send cookies' });
    expect(cookies).toBeChecked();
    await userEvent.click(cookies);
    expect(useSettingsStore.getState().settings.disableCookieJar).toBe(true);
  });
});
