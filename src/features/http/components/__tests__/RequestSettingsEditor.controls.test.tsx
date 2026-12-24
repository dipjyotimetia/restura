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
  it('shows the workspace defaults until the request overrides them', () => {
    show(null);
    const value = (term: string) => screen.getByText(term).nextElementSibling;
    expect(value('Timeout')).toHaveTextContent('45s');
    expect(value('Follow redirects')).toHaveTextContent('Yes');
    expect(value('Verify SSL')).toHaveTextContent('No');
    fireEvent.click(screen.getByLabelText('Override global settings'));
    expect(screen.getByText('This request uses custom settings below.')).toBeInTheDocument();
    expect(screen.queryByText('Workspace defaults')).toBeNull();
  });

  it('sets the HTTP and TLS versions and goes back to the default ones', () => {
    show();
    pick('HTTP version', 'HTTP/2 only');
    expect(latest?.httpVersion).toBe('http2');
    pick('HTTP version', 'Auto (negotiate via ALPN)');
    expect(latest?.httpVersion).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'TLS advanced' }));
    pick('Minimum TLS version', 'TLSv1.2');
    expect(latest?.minTlsVersion).toBe('TLSv1.2');
    pick('Minimum TLS version', 'Default (use Node default)');
    expect(latest?.minTlsVersion).toBeUndefined();
    type('Cipher suites', 'ECDHE-RSA-AES128-GCM-SHA256');
    expect(latest?.cipherSuites).toBe('ECDHE-RSA-AES128-GCM-SHA256');
  });

  it('adds and drops a client certificate and a CA certificate', () => {
    show();
    flip('Toggle custom client certificate');
    expect(latest?.clientCert).toEqual({ format: 'pfx' });
    flip('Toggle custom client certificate');
    expect(latest?.clientCert).toBeUndefined();

    flip('Toggle custom CA certificate');
    type('CA certificate PEM', '-----BEGIN CERTIFICATE-----');
    expect(latest?.caCert).toEqual({ pem: '-----BEGIN CERTIFICATE-----' });
    flip('Toggle custom CA certificate');
    expect(latest?.caCert).toBeUndefined();
    expect(screen.queryByLabelText('CA certificate PEM')).toBeNull();
  });

  it('keeps proxy credentials while there are any, and drops the empty pair', () => {
    show();
    flip('Toggle custom proxy');
    type('Username', 'ada');
    type('Password', 'pw');
    expect(latest?.proxy?.auth).toEqual({ username: 'ada', password: 'pw' });
    type('Username', '');
    expect(latest?.proxy?.auth).toEqual({ username: '', password: 'pw' });
    type('Password', '');
    expect(latest?.proxy).toEqual(proxy);
    type('Proxy host', 'other.corp');
    expect(latest?.proxy?.host).toBe('other.corp');
    flip('Enable proxy');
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
