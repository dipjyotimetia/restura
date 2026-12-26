import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GlobalSettings, ProxyConfig, RequestSettings } from '@/types';

const platform = { electron: false };
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
}));

import { CAPABILITIES } from '@/lib/shared/capabilities';
import RequestSettingsEditor from '../RequestSettingsEditor';

const settings: RequestSettings = {
  timeout: 30000,
  followRedirects: true,
  maxRedirects: 10,
  verifySsl: true,
};

const globals = {
  defaultTimeout: 30000,
  followRedirects: true,
  maxRedirects: 10,
  verifySsl: true,
} as GlobalSettings;

function renderInherited(over: Partial<GlobalSettings>) {
  return render(
    <RequestSettingsEditor
      settings={undefined}
      globalSettings={{ ...globals, ...over }}
      onSettingsChange={vi.fn()}
      onToggleOverride={vi.fn()}
      onProxyOverrideChange={vi.fn()}
    />
  );
}

function renderEditor() {
  return render(
    <RequestSettingsEditor
      settings={settings}
      globalSettings={globals}
      onSettingsChange={vi.fn()}
      onToggleOverride={vi.fn()}
      onProxyOverrideChange={vi.fn()}
    />
  );
}

describe('RequestSettingsEditor: a request without its own settings', () => {
  const proxy: ProxyConfig = { enabled: true, type: 'http', host: 'p.corp', port: 8080 };
  beforeEach(() => {
    platform.electron = true;
  });

  it('says nothing while Settings holds no risk and no proxy', () => {
    renderInherited({ proxy: { ...proxy, enabled: false } });
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.queryByText(/Proxy from Settings/)).toBeNull();
  });

  it('warns when Settings turns certificate checks off', () => {
    renderInherited({ verifySsl: false });
    expect(screen.getByRole('note')).toHaveTextContent(
      'Verify SSL certificates is off in Settings'
    );
  });

  it.each([
    [proxy, 'Proxy from Settings: p.corp:8080'],
    [{ ...proxy, type: 'system' as const, host: '' }, 'Proxy from Settings: System'],
    [{ ...proxy, type: 'pac' as const, host: '' }, 'Proxy from Settings: PAC'],
  ])('names the proxy it goes through', (inherited, line) => {
    renderInherited({ proxy: inherited });
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it('names no proxy while its host is empty, because none is used', () => {
    renderInherited({ proxy: { ...proxy, host: ' ' } });
    expect(screen.queryByText(/Proxy from Settings/)).toBeNull();
  });

  it('says nothing on web, where neither setting takes effect', () => {
    platform.electron = false;
    renderInherited({ verifySsl: false, proxy });
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.queryByText(/Proxy from Settings/)).toBeNull();
  });
});

describe('RequestSettingsEditor — per-request proxy', () => {
  beforeEach(() => {
    platform.electron = false;
  });

  it('is declared desktop-only in the capability matrix', () => {
    expect(CAPABILITIES['http.proxy.perRequest']).toMatchObject({ web: false, desktop: true });
  });

  it('web: flags the proxy and TLS settings as desktop-only instead of silently dropping them', () => {
    renderEditor();
    const badge = screen.getByRole('button', { name: 'Desktop only feature' });
    expect(badge.closest('section')).toContainElement(
      screen.getByRole('switch', { name: 'Custom proxy for this request' })
    );
    expect(badge.getAttribute('aria-description')).toMatch(/take effect in the desktop app/);
  });

  it('desktop: shows no desktop-only badge', () => {
    platform.electron = true;
    renderEditor();
    expect(screen.getByRole('switch', { name: 'Custom proxy for this request' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Desktop only feature' })).toBeNull();
  });

  it('sets the sign-in method, keeping the password it cannot show', () => {
    const password = { kind: 'handle' as const, id: 'h1' };
    const onSettingsChange = vi.fn();
    const proxy: ProxyConfig = {
      enabled: true,
      type: 'http',
      host: 'p.corp',
      port: 8080,
      auth: { username: 'CORP\\ada', password },
    };
    render(
      <RequestSettingsEditor
        settings={{ ...settings, proxy }}
        globalSettings={{ ...globals, proxy: { ...proxy, type: 'system' } }}
        onSettingsChange={onSettingsChange}
        onToggleOverride={vi.fn()}
        onProxyOverrideChange={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('radio', { name: 'NTLM' }));
    expect(onSettingsChange).toHaveBeenCalledWith({
      proxy: { ...proxy, auth: { username: 'CORP\\ada', password, scheme: 'ntlm' } },
    });
  });

  it('keeps Kerberos without a user name, and drops empty Basic credentials', () => {
    const onSettingsChange = vi.fn();
    const proxy: ProxyConfig = { enabled: true, type: 'http', host: 'p.corp', port: 8080 };
    render(
      <RequestSettingsEditor
        settings={{ ...settings, proxy }}
        globalSettings={{ ...globals, proxy }}
        onSettingsChange={onSettingsChange}
        onToggleOverride={vi.fn()}
        onProxyOverrideChange={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('radio', { name: 'Kerberos' }));
    expect(onSettingsChange).toHaveBeenLastCalledWith({
      proxy: { ...proxy, auth: { username: '', password: '', scheme: 'negotiate' } },
    });
  });
});
