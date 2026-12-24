import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { GlobalSettings, RequestSettingsOverride } from '@/types';
import RequestSettingsEditor from '../RequestSettingsEditor';

const globals = {
  defaultTimeout: 30000,
  followRedirects: true,
  maxRedirects: 10,
  verifySsl: true,
} as GlobalSettings;

const latest = vi.fn<(settings: RequestSettingsOverride) => void>();

function Editor({ start }: { start: RequestSettingsOverride }) {
  const [settings, setSettings] = useState(start);
  return (
    <RequestSettingsEditor
      settings={settings}
      globalSettings={globals}
      onSettingsChange={(patch) =>
        setSettings((current) => {
          const next = { ...current, ...patch } as RequestSettingsOverride;
          latest(next);
          return next;
        })
      }
      onToggleOverride={vi.fn()}
      onProxyOverrideChange={vi.fn()}
    />
  );
}

const proxy = {
  enabled: true,
  type: 'http' as const,
  host: 'proxy.test',
  port: 8080,
  bypassList: ['localhost', '127.0.0.1'],
};

describe('RequestSettingsEditor — number fields', () => {
  it.each([
    ['Request timeout', '5000', { timeout: 5000 }],
    ['Request timeout', '9999999', { timeout: 600_000 }],
    ['Max redirects', '3', { maxRedirects: 3 }],
    ['Max redirects', '0', { maxRedirects: 0 }],
    ['Max redirects', '99', { maxRedirects: 50 }],
  ])('%s can be cleared and set to %s', async (name, typed, saved) => {
    const user = userEvent.setup();
    render(<Editor start={{ timeout: 30000, maxRedirects: 10, followRedirects: true }} />);
    const field = screen.getByRole('spinbutton', { name });
    await user.clear(field);
    expect(field).toHaveValue(null);
    await user.type(field, typed);
    expect(latest).toHaveBeenLastCalledWith(expect.objectContaining(saved));
  });

  it('the proxy port can be cleared and retyped', async () => {
    const user = userEvent.setup();
    render(<Editor start={{ proxy }} />);
    const port = screen.getByRole('spinbutton', { name: 'Port' });
    await user.clear(port);
    await user.type(port, '3128');
    expect(latest.mock.lastCall?.[0].proxy?.port).toBe(3128);
  });

  it('says that a timeout of 0 means no limit', () => {
    render(<Editor start={{ timeout: 0 }} />);
    expect(screen.getByText(/no time limit/)).toBeInTheDocument();
  });
});

describe('RequestSettingsEditor — hosts the custom proxy skips', () => {
  it('names them with where the list comes from, and can use the proxy for all', async () => {
    const user = userEvent.setup();
    render(<Editor start={{ proxy }} />);
    expect(screen.getByTestId('proxy-bypass-note')).toHaveTextContent(
      /Not used for localhost, 127\.0\.0\.1\. This is the bypass list from Settings → Proxy/
    );
    await user.click(screen.getByRole('button', { name: 'Use it for every host' }));
    expect(latest.mock.lastCall?.[0].proxy?.bypassList).toEqual([]);
    expect(screen.queryByTestId('proxy-bypass-note')).toBeNull();
  });
});
