import { generateLocalEncryptionKey } from './encryption';
import { getElectronAPI, isElectron } from './platform';

export interface KeyProvider {
  getKey(): Promise<string>;
  /** True if the key is protected by OS-level secure storage (keychain, libsecret, etc). */
  readonly isHardwareBacked: boolean;
  /** Human-readable label for the UI (e.g. "OS keychain (secure storage)"). */
  readonly label: string;
  /**
   * True if the provider supplies a real encryption key whose loss would render
   * stored data unrecoverable. False for the plaintext provider, which means
   * dexie-storage can short-circuit the encrypt/decrypt round-trip and store
   * raw JSON. Used by `src/lib/shared/dexie-storage.ts` to skip crypto for the
   * web default. See `docs/security.md` for policy.
   */
  isEncrypted(): boolean;
  /**
   * Drop any in-memory key (and in-flight load) so the next getKey() re-reads
   * the backing store. Called after the backing store is wiped.
   */
  resetCache?(): void;
}

/**
 * Web default. Returns a fixed sentinel string instead of a real key — paired
 * with `isEncrypted() === false`, this signals dexie-storage to bypass
 * encryption entirely and store JSON as plaintext.
 *
 * Why this replaced the old EphemeralKeyProvider: the ephemeral provider
 * generated a random in-memory key on every page load. The key was lost on
 * tab close, so any data encrypted with it became permanently unrecoverable.
 * That was encryption theatre — visible cipher text with no actual confidentiality
 * guarantee, plus active data loss. Plaintext is at least honest about the
 * browser's same-origin protection. Users who need real at-rest encryption
 * use the Electron desktop app (OS keychain). An opt-in web passphrase mode is
 * planned but not built (docs/security.md).
 */
export class PlaintextKeyProvider implements KeyProvider {
  readonly isHardwareBacked = false;
  readonly label = 'Plaintext (no encryption)';
  // Sentinel value used only when something accidentally hits the encryption
  // path; the discriminator below makes that not happen in practice.
  private static readonly SENTINEL = 'plaintext-sentinel-key-no-encryption-applied';

  async getKey(): Promise<string> {
    return PlaintextKeyProvider.SENTINEL;
  }

  isEncrypted(): boolean {
    return false;
  }
}

/**
 * Legacy in-memory key provider. Retained for backwards compatibility with
 * existing tests and any caller that explicitly opts in, but no longer the
 * web default — see PlaintextKeyProvider for the replacement rationale.
 * Generates a random key on first use and keeps it in memory; data encrypted
 * with this key is lost on tab close, which is why it was removed from the
 * default selection in `getKeyProvider()`.
 */
export class EphemeralKeyProvider implements KeyProvider {
  readonly isHardwareBacked = false;
  readonly label = 'Ephemeral (in-memory)';
  private cached: string | null = null;

  async getKey(): Promise<string> {
    if (this.cached === null) this.cached = generateLocalEncryptionKey();
    return this.cached;
  }

  isEncrypted(): boolean {
    return true;
  }
}

/**
 * Minimal IPC contract for the Electron secure key-store channel. Mirrors the
 * `api.store` surface backed by `electron/main/storage/store-handler.ts`
 * (encrypted via safeStorage; see `electron/main/security/encrypted-key.ts`).
 */
export interface SecureKeyIpc {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  has(key: string): Promise<boolean>;
}

/**
 * Electron provider that persists the key via electron.safeStorage (keychain on
 * macOS, Credential Manager on Windows, libsecret on Linux). Hardware-backed.
 *
 * Caches the key in memory after the first IPC fetch so subsequent reads avoid
 * the round-trip cost.
 */
export class ElectronSafeStorageKeyProvider implements KeyProvider {
  readonly isHardwareBacked = true;
  readonly label = 'OS keychain (secure storage)';
  private readonly ipc: SecureKeyIpc;
  private readonly storeKey = 'restura-encryption-key';
  private cached: string | null = null;
  /**
   * The in-flight load, memoised so concurrent first callers share ONE
   * has/get/set round-trip. Without it two stores writing in the same tick on
   * a fresh install each generate a key; the last set wins and the other
   * store's rows become undecryptable on the next launch.
   */
  private loading: Promise<string> | null = null;

  constructor(ipc: SecureKeyIpc) {
    this.ipc = ipc;
  }

  isEncrypted(): boolean {
    return true;
  }

  resetCache(): void {
    this.cached = null;
    this.loading = null;
  }

  getKey(): Promise<string> {
    if (this.cached !== null) return Promise.resolve(this.cached);
    if (this.loading === null) {
      const attempt: Promise<string> = this.load().then(
        (key) => {
          // Publish only if no resetCache() happened while loading.
          if (this.loading === attempt) this.cached = key;
          return key;
        },
        (error: unknown) => {
          if (this.loading === attempt) this.loading = null;
          throw error;
        }
      );
      this.loading = attempt;
    }
    return this.loading;
  }

  private async load(): Promise<string> {
    // Any rejection from the store IPC (sealed/locked keychain, store cannot be
    // opened, main unreachable) means we cannot know whether a key exists, so
    // it must surface as the locked-data notice rather than a generic error —
    // and must never fall through to generating a replacement key.
    try {
      if (await this.ipc.has(this.storeKey)) {
        const existing = await this.ipc.get(this.storeKey);
        if (existing) return existing;
        // The key exists but could not be read (main's store.get swallows
        // errors). Regenerating would overwrite the real key and orphan every
        // encrypted row, so fail closed instead.
        throw new StorageKeyUnavailableError();
      }
      const fresh = generateLocalEncryptionKey();
      await this.ipc.set(this.storeKey, fresh);
      return fresh;
    } catch (error) {
      if (error instanceof StorageKeyUnavailableError) throw error;
      throw new StorageKeyUnavailableError();
    }
  }
}

/**
 * The stored encryption key exists but could not be read (e.g. the OS keychain
 * is locked or main's store read failed). Fail-closed: the key is never
 * regenerated. The storage adapter turns this into the
 * `restura:storage-key-unavailable` event so the UI can block and explain.
 */
export class StorageKeyUnavailableError extends Error {
  constructor() {
    super('The stored encryption key exists but could not be read; refusing to replace it.');
    this.name = 'StorageKeyUnavailableError';
  }
}

let activeProvider: KeyProvider | null = null;

/**
 * Lazily resolve the active KeyProvider for the current environment.
 *
 * Selection rules:
 * - Electron with `electronAPI.store` available -> ElectronSafeStorageKeyProvider
 *   backed by the existing safeStorage-protected electron-store IPC.
 * - Web (or Electron without store IPC) -> PlaintextKeyProvider. The web
 *   client stores JSON un-encrypted in IndexedDB. See `docs/security.md` for
 *   the full policy.
 *
 * Once resolved, the provider is cached for the lifetime of the module.
 * setKeyProvider() lets callers (and tests) swap in a different provider.
 *
 * A future web passphrase provider must derive its key with a random salt
 * generated once and stored beside the encrypted data (never a constant app
 * salt, which lets one precomputed dictionary attack every install). Tracked in
 * docs/security.md.
 */
export function getKeyProvider(): KeyProvider {
  if (activeProvider) return activeProvider;
  if (isElectron()) {
    const api = getElectronAPI();
    if (api?.store) {
      activeProvider = new ElectronSafeStorageKeyProvider({
        get: api.store.get.bind(api.store),
        set: api.store.set.bind(api.store),
        has: api.store.has.bind(api.store),
      });
      return activeProvider;
    }
  }
  // Web default: plaintext. Misleading "ephemeral encryption" mode was
  // removed because it lost the key (and the data) on every page load.
  activeProvider = new PlaintextKeyProvider();
  return activeProvider;
}

export function setKeyProvider(provider: KeyProvider): void {
  activeProvider = provider;
}

/**
 * Drop the active provider's in-memory key so the next getKey() re-reads the
 * backing store. Call after wiping that store (see clearDexieStorage) so
 * writes before the reload are not encrypted with a deleted key.
 */
export function resetKeyProviderCache(): void {
  activeProvider?.resetCache?.();
}

/** Test-only: clear the cached provider so the next getKeyProvider() re-resolves. */
export function __resetKeyProviderForTests(): void {
  activeProvider = null;
}
