import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GlobalSettings, ProxyConfig, RequestSettingsOverride } from '@/types';

vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => true,
}));

import RequestSettingsEditor from '../RequestSettingsEditor';

const globals = {
  defaultTimeout: 45000,
  followRedirects: true,
  maxRedirects: 10,
  verifySsl: false,
  proxy: { enabled: false, type: 'http', host: '', port: 8080 },
} as unknown as GlobalSettings;
const proxy: ProxyConfig = { enabled: true, type: 'http', host: 'p.corp', port: 8080 };

let latest: RequestSettingsOverride | undefined;
beforeEach(() => {
  latest = undefined;
});

function Editor({ start }: { start: RequestSettingsOverride | undefined }) {
  const [settings, setSettings] = useState(start);
  latest = settings;
  return (
    <RequestSettingsEditor
      settings={settings}
      globalSettings={globals}
      onSettingsChange={(patch) =>
        setSettings((current) => ({ ...current, ...patch }) as RequestSettingsOverride)
      }
      onToggleOverride={(on) => setSettings(on ? {} : undefined)}
      onProxyOverrideChange={(on) => setSettings({ ...settings, ...(on ? { proxy } : {}) })}
    />
  );
}
const show = (start: RequestSettingsOverride | null = {}) =>
  render(<Editor start={start ?? undefined} />);
const flip = (name: string) => fireEvent.click(screen.getByRole('switch', { name }));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const pick = (label: string, option: string) => {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};

describe('RequestSettingsEditor controls', () => {
  it('shows only the switch until the request uses its own settings, then the defaults', () => {
    show(null);
    expect(screen.getAllByRole('switch')).toHaveLength(1);
    flip('Use custom settings for this request');
    expect(screen.getByLabelText('Request timeout')).toHaveValue(45000);
    expect(screen.getByRole('switch', { name: 'Follow redirects' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Verify SSL certificates' })).not.toBeChecked();
  });

  it.each([
    ['Verify SSL certificates', { verifySsl: true }, 'Certificates are not checked'],
    [
      'Send Authorization to other hosts on redirect',
      { verifySsl: true },
      'A redirect to another host sends your credentials there.',
    ],
  ])('warns in view only while %s is risky', (name, start, warning) => {
    show(start);
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getByRole('button', { name: `About ${name}` })).toBeInTheDocument();
    flip(name);
    expect(screen.getByRole('note')).toHaveTextContent(warning);
    flip(name);
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('shows the cookie switch the right way round from the stored field', () => {
    show();
    const cookies = screen.getByRole('switch', { name: 'Store and send cookies' });
    expect(cookies).toBeChecked();
    fireEvent.click(cookies);
    expect(latest?.disableCookieJar).toBe(true);
    expect(cookies).not.toBeChecked();
    fireEvent.click(cookies);
    expect(latest?.disableCookieJar).toBe(false);
  });

  it('sets the HTTP and TLS versions and goes back to the default ones', () => {
    show();
    pick('HTTP version', 'HTTP/2 only');
    expect(latest?.httpVersion).toBe('http2');
    pick('HTTP version', 'Auto');
    expect(latest?.httpVersion).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'TLS (advanced)' }));
    pick('Minimum TLS version', 'TLSv1.2');
    expect(latest?.minTlsVersion).toBe('TLSv1.2');
    pick('Minimum TLS version', 'Default');
    expect(latest?.minTlsVersion).toBeUndefined();
    type('Cipher suites', 'ECDHE-RSA-AES128-GCM-SHA256');
    expect(latest?.cipherSuites).toBe('ECDHE-RSA-AES128-GCM-SHA256');
  });

  it('adds and drops a client certificate and a CA certificate', () => {
    show();
    flip('Client certificate for this request');
    expect(latest?.clientCert).toEqual({ format: 'pfx' });
    flip('Client certificate for this request');
    expect(latest?.clientCert).toBeUndefined();

    flip('CA certificate for this request');
    type('CA certificate PEM', '-----BEGIN CERTIFICATE-----');
    expect(latest?.caCert).toEqual({ pem: '-----BEGIN CERTIFICATE-----' });
    flip('CA certificate for this request');
    expect(latest?.caCert).toBeUndefined();
    expect(screen.queryByLabelText('CA certificate PEM')).toBeNull();
  });

  it('keeps proxy credentials while there are any, and drops the empty pair', () => {
    show();
    flip('Custom proxy for this request');
    type('Username', 'ada');
    type('Password', 'pw');
    expect(latest?.proxy?.auth).toEqual({ username: 'ada', password: 'pw' });
    type('Username', '');
    expect(latest?.proxy?.auth).toEqual({ username: '', password: 'pw' });
    type('Password', '');
    expect(latest?.proxy).toEqual(proxy);
    type('Proxy host', 'other.corp');
    expect(latest?.proxy?.host).toBe('other.corp');
    flip('Use a proxy');
    expect(latest?.proxy?.enabled).toBe(false);
    expect(screen.queryByLabelText('Proxy host')).toBeNull();
  });

  it('never drops a stored proxy password when the user name is emptied', () => {
    const password = { kind: 'handle' as const, id: 'h1' };
    show({ proxy: { ...proxy, auth: { username: 'ada', password } } });
    expect(screen.getByLabelText('Password')).toHaveValue('');
    type('Username', '');
    expect(latest?.proxy?.auth).toEqual({ username: '', password });
  });
});
