import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useSettingsStore } from '@/store/useSettingsStore';
import { ProxySection } from '../NetworkSections';

const proxy = () => useSettingsStore.getState().settings.proxy;
const choose = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));

beforeEach(() => {
  useSettingsStore.getState().resetSettings();
  useSettingsStore.getState().updateProxy({ enabled: true });
  render(<ProxySection />);
});

describe('ProxySection', () => {
  it('asks for an address only where the user names the proxy', () => {
    expect(screen.getByPlaceholderText('proxy.example.com')).toBeInTheDocument();
    choose('System');
    expect(proxy().type).toBe('system');
    expect(screen.queryByPlaceholderText('proxy.example.com')).toBeNull();
    expect(screen.queryByLabelText('PAC file address')).toBeNull();

    choose('PAC');
    fireEvent.change(screen.getByLabelText('PAC file address'), {
      target: { value: 'http://wpad.corp/proxy.pac' },
    });
    expect(proxy()).toMatchObject({ type: 'pac', pacUrl: 'http://wpad.corp/proxy.pac' });
  });

  it('asks for a password only where the sign-in method uses one', () => {
    choose('NTLM');
    fireEvent.change(screen.getByPlaceholderText('proxy-user'), { target: { value: 'CORP\\ada' } });
    expect(proxy().auth).toMatchObject({ scheme: 'ntlm', username: 'CORP\\ada' });

    choose('Kerberos');
    expect(proxy().auth?.scheme).toBe('negotiate');
    expect(screen.queryByPlaceholderText('proxy-user')).toBeNull();

    // SOCKS has its own sign-in: no method to choose, but a password.
    choose('SOCKS5');
    expect(screen.queryByRole('radio', { name: 'NTLM' })).toBeNull();
    expect(screen.getByPlaceholderText('proxy-user')).toBeInTheDocument();
  });
});
