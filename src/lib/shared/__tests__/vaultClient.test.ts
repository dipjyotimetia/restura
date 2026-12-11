import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeVaultAdapter } from '../vaultClient';

// A fake window.electron.vault, so the adapter runs its real IPC path.
function installVault(vault: Record<string, unknown>) {
  (window as unknown as { electron: unknown }).electron = { isElectron: true, vault };
}

describe('makeVaultAdapter (desktop)', () => {
  afterEach(() => {
    delete (window as unknown as { electron?: unknown }).electron;
  });

  it('round-trips values when the main process reports success', async () => {
    installVault({
      get: vi.fn(async () => ({ value: 'secret' })),
      set: vi.fn(async () => ({ ok: true })),
      unset: vi.fn(async () => ({ ok: true })),
    });
    const vault = makeVaultAdapter();
    await expect(vault.get('k')).resolves.toBe('secret');
    await expect(vault.set('k', 'v')).resolves.toBeUndefined();
    await expect(vault.unset('k')).resolves.toBeUndefined();
  });

  it('maps a missing value to undefined', async () => {
    installVault({ get: vi.fn(async () => ({ value: null })) });
    await expect(makeVaultAdapter().get('missing')).resolves.toBeUndefined();
  });

  it('rejects when the main process reports a failed operation', async () => {
    installVault({
      get: vi.fn(async () => ({ value: null, ok: false, error: 'Invalid vault key' })),
      set: vi.fn(async () => ({ ok: false, error: 'Invalid vault key' })),
      unset: vi.fn(async () => ({ ok: false, error: 'Invalid vault key' })),
    });
    const vault = makeVaultAdapter();
    await expect(vault.set('a[x', 'v')).rejects.toThrow(/pm\.vault\.set failed: Invalid vault key/);
    await expect(vault.unset('a[x')).rejects.toThrow(/pm\.vault\.unset failed/);
    await expect(vault.get('a[x')).rejects.toThrow(/pm\.vault\.get failed/);
  });
});
