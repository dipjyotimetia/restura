import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/store/useSettingsStore';
import { CertificatesSection } from '../CertificatesSection';

const platform = vi.hoisted(() => ({ electron: false }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
}));

const CERT = '-----BEGIN CERTIFICATE-----\npublic\n-----END CERTIFICATE-----';

describe('CertificatesSection per-domain client certificates', () => {
  const original = useSettingsStore.getState().settings;

  beforeEach(() => {
    platform.electron = false;
    const { clientCert: _omit, ...rest } = original;
    useSettingsStore.setState({
      settings: {
        ...rest,
        clientCertificates: [
          {
            id: 'host-cert',
            host: 'api.test',
            cert: { format: 'pem', cert: CERT, passphrase: { kind: 'handle', id: 'h-1' } },
          },
        ],
      },
    });
  });

  afterEach(() => useSettingsStore.setState({ settings: original }));

  it('web: "Remove stored certificate" removes the entry instead of leaving a stub', () => {
    render(<CertificatesSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove stored certificate' }));
    expect(useSettingsStore.getState().settings.clientCertificates).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Remove stored certificate' })).toBeNull();
  });
});
