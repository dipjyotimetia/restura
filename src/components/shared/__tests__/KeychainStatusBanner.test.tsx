import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KeychainStatusBanner } from '../KeychainStatusBanner';

const keychain = { status: vi.fn(), rotate: vi.fn() };

vi.mock('@/lib/shared/platform', async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return {
    ...actual,
    isElectron: vi.fn(() => true),
    getPlatform: vi.fn(() => 'linux'),
    getElectronAPI: vi.fn(() => ({ keychain })),
  };
});

describe('KeychainStatusBanner', () => {
  beforeEach(() => {
    keychain.status.mockReset();
  });

  it('opens the keychain settings and can be dismissed when no keychain backend exists', async () => {
    keychain.status.mockResolvedValue({
      mode: 'plaintext',
      plaintextStores: ['restura-vault', 'some-new-store'],
    });
    const onOpen = vi.fn();
    window.addEventListener('restura:open-settings', onOpen);
    render(<KeychainStatusBanner />);
    expect(await screen.findByText(/Affected: secret variables, some-new-store\./)).toBeVisible();
    await userEvent.click(await screen.findByRole('button', { name: /open keychain settings/i }));
    expect((onOpen.mock.calls[0]?.[0] as CustomEvent).detail).toBe('secrets');
    await userEvent.click(screen.getByRole('button', { name: /dismiss keychain warning/i }));
    expect(screen.queryByRole('alert')).toBeNull();
    window.removeEventListener('restura:open-settings', onOpen);
  });

  it('keeps an unlock failure undismissable', async () => {
    keychain.status.mockResolvedValue({
      mode: 'plaintext',
      reason: 'decrypt-failed',
      plaintextStores: [],
    });
    render(<KeychainStatusBanner />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /dismiss keychain warning/i })).toBeNull();
  });
});
