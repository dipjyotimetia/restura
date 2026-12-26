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
