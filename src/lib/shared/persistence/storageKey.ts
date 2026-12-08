/**
 * The Dexie-level encryption key cache and the "key unavailable" signal, split
 * out of dexie-storage.ts (which re-exports the public part).
 */

import { getKeyProvider, type KeyProvider, StorageKeyUnavailableError } from '../keyProvider';

// Singleton encryption key cache, plus the in-flight load so concurrent first
// callers share one provider round-trip (and therefore one key).
let cachedEncryptionKey: string | null = null;
let encryptionKeyLoading: Promise<string> | null = null;

/**
 * Get the encryption key for Dexie storage via the active KeyProvider.
 *
 * Selection happens in keyProvider.ts:
 * - Electron -> ElectronSafeStorageKeyProvider (safeStorage-protected IPC)
 * - Web -> PlaintextKeyProvider (callers should check provider.isEncrypted()
 *   first and skip the round-trip entirely when false)
 *
 * Caches the key locally to avoid repeated provider/IPC round-trips.
 */
export function getEncryptionKey(): Promise<string> {
  if (cachedEncryptionKey) return Promise.resolve(cachedEncryptionKey);
  if (typeof window === 'undefined') return Promise.resolve('server-fallback-key');
  // No fallback to a generated ephemeral key. Phase 3.4 deleted "ephemeral
  // encryption" precisely because a session-scoped key corrupts data on tab
  // close. If the provider can't return a key, surface that as an error so
  // the storage adapter returns null and the caller sees the failure —
  // better than silently writing data the user can never read back.
  if (encryptionKeyLoading === null) {
    const attempt: Promise<string> = getKeyProvider()
      .getKey()
      .then(
        (key) => {
          // Skip publishing if clearDexieStorage() reset the cache meanwhile.
          if (encryptionKeyLoading === attempt) cachedEncryptionKey = key;
          return key;
        },
        (error: unknown) => {
          if (encryptionKeyLoading === attempt) encryptionKeyLoading = null;
          throw error;
        }
      );
    encryptionKeyLoading = attempt;
  }
  return encryptionKeyLoading;
}

/** Window event raised when persisted data cannot be read or written because the key is unreadable. */
export const STORAGE_KEY_UNAVAILABLE_EVENT = 'restura:storage-key-unavailable';

/**
 * The adapters below log and swallow failures (persistence is best-effort), so
 * an unreadable key would otherwise hydrate every store empty and drop every
 * write without a word. Raise an event the app shell turns into a blocking
 * notice instead.
 */
let storageKeyUnavailable = false;

/**
 * Latched once the key was found unreadable. Stores hydrate at module load,
 * before any listener mounts, so the notice also reads this on mount.
 */
export function isStorageKeyUnavailable(): boolean {
  return storageKeyUnavailable;
}

export function signalKeyUnavailable(error: unknown): void {
  if (!(error instanceof StorageKeyUnavailableError)) return;
  storageKeyUnavailable = true;
  window.dispatchEvent(new CustomEvent(STORAGE_KEY_UNAVAILABLE_EVENT, { bubbles: true }));
}

/**
 * Returns the active provider, or null on server. Used by setItem/getItem
 * to short-circuit the encrypt/decrypt path when the provider explicitly
 * declares it is not encrypting (see PlaintextKeyProvider).
 */
export function activeKeyProvider(): KeyProvider | null {
  if (typeof window === 'undefined') return null;
  try {
    return getKeyProvider();
  } catch {
    return null;
  }
}

/** Forget the cached key (not the provider's); the next read/write re-reads it. */
export function resetCachedEncryptionKey(): void {
  cachedEncryptionKey = null;
  encryptionKeyLoading = null;
}
