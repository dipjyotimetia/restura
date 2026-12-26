import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/store/useSettingsStore';
import { parseBypassEntry, parseProxyHost } from '../lib/proxyFields';
import SettingsDrawer from '../SettingsDrawer';

const setTheme = vi.hoisted(() => vi.fn());
vi.mock('next-themes', () => ({
  useTheme: () => ({ theme: 'dark', resolvedTheme: 'dark', setTheme }),
}));

describe('proxy fields', () => {
  it.each([
    ['proxy.example.com', { host: 'proxy.example.com' }],
    [' http://proxy:3128/ ', { host: 'proxy', port: 3128 }],
    ['[::1]:8080', { host: '[::1]', port: 8080 }],
    ['::1', { host: '::1' }],
    ['', { host: '' }],
    ['my proxy', null],
    ['proxy:99999', null],
    ['user:pw@proxy:80', null],
  ])('reads %j as a proxy host', (text, expected) => {
    expect(parseProxyHost(text)).toEqual(expected);
  });

  it.each([
    ['*.example.com', '*.example.com'],
    ['192.168.*', '192.168.*'],
    ['10.0.0.0/8', '10.0.0.0/8'],
    ['https://api.example.com/v1', 'api.example.com'],
    ['10.0.0.0/99', null],
    ['*.my host', null],
    ['not a host', null],
  ])('reads %j as a bypass entry', (text, expected) => {
    expect(parseBypassEntry(text)).toBe(expected);
  });
});

describe('proxy settings', () => {
  beforeEach(() => {
    const { settings, updateSettings } = useSettingsStore.getState();
    updateSettings({
      proxy: {
        ...settings.proxy,
        enabled: true,
        type: 'http',
        host: '',
        port: 8080,
        bypassList: [],
      },
    });
  });
  const proxy = () => useSettingsStore.getState().settings.proxy;

  it('splits a pasted address into host and port, and flags one it cannot read', () => {
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="proxy" />);
    const host = screen.getByLabelText('Proxy host');
    fireEvent.change(host, { target: { value: 'http://squid.test:3128/' } });
    fireEvent.blur(host);
    expect(proxy()).toMatchObject({ host: 'squid.test', port: 3128 });
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.change(host, { target: { value: 'not a host' } });
    fireEvent.blur(host);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a host name or an IP address');
  });

  it('ignores Enter on an empty bypass field, and shows HTTP for a type not chosen yet', () => {
    const { settings, updateSettings } = useSettingsStore.getState();
    updateSettings({ proxy: { ...settings.proxy, type: 'none', bypassList: undefined } });
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="proxy" />);
    expect(screen.getByRole('combobox', { name: 'Proxy type' })).toHaveTextContent(/^HTTP$/);
    fireEvent.keyDown(screen.getByLabelText('Host to bypass'), { key: 'Enter' });
    expect(proxy().bypassList ?? []).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not add a bypass entry that could never match', () => {
    render(<SettingsDrawer open onOpenChange={vi.fn()} initialSection="proxy" />);
    const field = screen.getByLabelText('Host to bypass');
    fireEvent.change(field, { target: { value: 'my laptop' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(proxy().bypassList).toEqual([]);
    expect(screen.getByRole('alert')).toHaveTextContent('"my laptop" is not a host');

    fireEvent.change(field, { target: { value: '10.0.0.0/8' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(proxy().bypassList).toEqual(['10.0.0.0/8']);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Reset all settings', () => {
  it('puts the theme on screen back too', () => {
    useSettingsStore.getState().updateSettings({ theme: 'light' });
    render(<SettingsDrawer open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reset all settings' }));
    expect(screen.getByText(/except .*how many history items are kept/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reset settings' }));
    expect(setTheme).toHaveBeenLastCalledWith(useSettingsStore.getState().settings.theme);
    expect(useSettingsStore.getState().settings.theme).not.toBe('light');
  });
});
