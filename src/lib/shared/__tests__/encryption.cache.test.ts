import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decryptValue, encryptValue, resetEncryptionCaches } from '../encryption';

const SALT_LENGTH = 16;
const IV_LENGTH = 12;

/** A well-formed ENC: blob whose salt is `n` — decrypting it derives (and caches) a key for that salt. */
function blobWithSalt(n: number): string {
  const bytes = new Uint8Array(SALT_LENGTH + IV_LENGTH + 32);
  bytes[0] = n & 0xff;
  bytes[1] = (n >> 8) & 0xff;
  return `ENC:${btoa(String.fromCharCode(...bytes))}`;
}

describe('derived key cache bounds and failure handling', () => {
  beforeEach(() => resetEncryptionCaches());
  afterEach(() => {
    vi.restoreAllMocks();
    resetEncryptionCaches();
  });

  it('re-derives a key after the cache is flushed at its 64-entry cap', async () => {
    const derive = vi.spyOn(crypto.subtle, 'deriveKey').mockResolvedValue({} as CryptoKey);
    for (let i = 0; i < 64; i++) {
      await expect(decryptValue(blobWithSalt(i), 'pw')).rejects.toThrow(/Failed to decrypt/);
    }
    expect(derive).toHaveBeenCalledTimes(64);

    // Still cached: no new derivation for an already-seen salt.
    await expect(decryptValue(blobWithSalt(3), 'pw')).rejects.toThrow();
    expect(derive).toHaveBeenCalledTimes(64);

    // A 65th distinct salt flushes the whole cache first ...
    await expect(decryptValue(blobWithSalt(1000), 'pw')).rejects.toThrow();
    expect(derive).toHaveBeenCalledTimes(65);

    // ... so a previously cached salt has to be derived again.
    await expect(decryptValue(blobWithSalt(3), 'pw')).rejects.toThrow();
    expect(derive).toHaveBeenCalledTimes(66);
  });

  it('does not cache a failed derivation, so a later attempt derives again', async () => {
    const derive = vi
      .spyOn(crypto.subtle, 'deriveKey')
      .mockRejectedValueOnce(new Error('derive failed'))
      .mockResolvedValue({} as CryptoKey);
    await expect(decryptValue(blobWithSalt(7), 'pw')).rejects.toThrow(/Failed to decrypt/);
    await expect(decryptValue(blobWithSalt(7), 'pw')).rejects.toThrow(/Failed to decrypt/);
    expect(derive).toHaveBeenCalledTimes(2);
    // The second (successful) derivation is now cached.
    await expect(decryptValue(blobWithSalt(7), 'pw')).rejects.toThrow();
    expect(derive).toHaveBeenCalledTimes(2);
  });

  it('starts a fresh session salt and key cache when the password changes', async () => {
    const derive = vi.spyOn(crypto.subtle, 'deriveKey');
    const a = await encryptValue('x', 'pw-a');
    const b = await encryptValue('x', 'pw-b');
    expect(derive).toHaveBeenCalledTimes(2);
    // Different passwords never share a session salt.
    expect(a.slice(4, 4 + 20)).not.toBe(b.slice(4, 4 + 20));
    await expect(decryptValue(b, 'pw-b')).resolves.toBe('x');
  });
});
