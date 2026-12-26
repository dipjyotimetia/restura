import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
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

  it('CA file picker: ignores an empty selection and rejects a non-PEM file', async () => {
    platform.electron = true;
    const error = vi.spyOn(toast, 'error');
    render(<CertificatesSection />);
    // The default is safe, so nothing warns before a CA is set.
    expect(screen.queryByText(/This CA replaces/)).toBeNull();
    const input = screen.getByLabelText('Choose CA certificate file') as HTMLInputElement;

    fireEvent.change(input, { target: { files: [] } });
    const junk = new File(['not a certificate'], 'junk.txt', { type: 'text/plain' });
    fireEvent.change(input, { target: { files: [junk] } });
    await waitFor(() =>
      expect(error).toHaveBeenCalledWith(expect.stringMatching(/PEM certificate/))
    );
    expect(useSettingsStore.getState().settings.caCert).toBeUndefined();

    const pem = new File([CERT], 'ca.pem', { type: 'application/x-pem-file' });
    fireEvent.change(input, { target: { files: [pem] } });
    await waitFor(() => expect(useSettingsStore.getState().settings.caCert).toEqual({ pem: CERT }));
    expect(screen.getByText(/This CA replaces the certificates installed/)).toBeInTheDocument();
  });
});
