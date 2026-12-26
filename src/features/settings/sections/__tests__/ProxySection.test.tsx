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
    // NTLM needs the domain, so the field shows the form it takes.
    expect(screen.getByLabelText('Proxy username')).toHaveAttribute('placeholder', 'DOMAIN\\user');
    fireEvent.change(screen.getByLabelText('Proxy username'), { target: { value: 'CORP\\ada' } });
    expect(proxy().auth).toMatchObject({ scheme: 'ntlm', username: 'CORP\\ada' });

    choose('Kerberos');
    expect(proxy().auth?.scheme).toBe('negotiate');
    expect(screen.queryByLabelText('Proxy username')).toBeNull();
    expect(screen.queryByLabelText('Password')).toBeNull();

    // SOCKS has its own sign-in: no method to choose, but a password.
    choose('SOCKS5');
    expect(screen.queryByRole('radio', { name: 'NTLM' })).toBeNull();
    expect(screen.getByLabelText('Proxy username')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
  });

  it('shows only the switch while the proxy is off, and keeps what was typed', () => {
    fireEvent.change(screen.getByLabelText('Proxy host'), { target: { value: 'squid.test' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Enable proxy' }));
    expect(screen.queryByLabelText('Proxy host')).toBeNull();
    expect(screen.queryByLabelText('Host to bypass')).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Enable proxy' }));
    expect(screen.getByLabelText('Proxy host')).toHaveValue('squid.test');
  });
});
