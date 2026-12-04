import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetKeyProviderForTests,
  ElectronSafeStorageKeyProvider,
  EphemeralKeyProvider,
  getKeyProvider,
  PlaintextKeyProvider,
  resetKeyProviderCache,
  StorageKeyUnavailableError,
  setKeyProvider,
  WebSessionPassphraseProvider,
} from './keyProvider';

describe('PlaintextKeyProvider', () => {
  it('returns a stable sentinel string from getKey()', async () => {
    const p = new PlaintextKeyProvider();
    const a = await p.getKey();
    const b = await p.getKey();
    expect(a).toBe(b);
    expect(typeof a).toBe('string');
    expect(a.length).toBeGreaterThan(0);
  });

  it('isEncrypted() returns false (signals dexie-storage to skip crypto)', () => {
    expect(new PlaintextKeyProvider().isEncrypted()).toBe(false);
  });

  it('isHardwareBacked is false', () => {
    expect(new PlaintextKeyProvider().isHardwareBacked).toBe(false);
  });

  it('label mentions plaintext / no encryption', () => {
    expect(new PlaintextKeyProvider().label).toMatch(/plaintext|no encryption/i);
  });
});

describe('EphemeralKeyProvider', () => {
  it('returns the same generated key across calls within a session', async () => {
    const p = new EphemeralKeyProvider();
    const a = await p.getKey();
    const b = await p.getKey();
    expect(a).toBe(b);
    expect(a.length).toBeGreaterThan(32);
  });

  it('isHardwareBacked returns false', () => {
    expect(new EphemeralKeyProvider().isHardwareBacked).toBe(false);
  });

  it('isEncrypted() returns true (still goes through encrypt path)', () => {
    expect(new EphemeralKeyProvider().isEncrypted()).toBe(true);
  });

  it('label is descriptive', () => {
    expect(new EphemeralKeyProvider().label).toMatch(/ephemeral/i);
  });
});

describe('WebSessionPassphraseProvider', () => {
  beforeEach(() => {
    WebSessionPassphraseProvider.reset();
  });

  it('throws if no passphrase has been set', async () => {
    const p = new WebSessionPassphraseProvider();
    await expect(p.getKey()).rejects.toThrow(/passphrase/i);
  });

  it('throws if setPassphrase called with empty string', async () => {
    const p = new WebSessionPassphraseProvider();
    await expect(p.setPassphrase('')).rejects.toThrow(/empty/i);
  });

  it('returns a derived key after setPassphrase', async () => {
    const p = new WebSessionPassphraseProvider();
    await p.setPassphrase('correct horse battery staple');
    const key = await p.getKey();
    expect(key).toBeTruthy();
    expect(key.length).toBe(64); // 32 bytes hex
  });

  it('two providers with same passphrase derive the same key (deterministic)', async () => {
    const p1 = new WebSessionPassphraseProvider();
    await p1.setPassphrase('hunter2');
    const k1 = await p1.getKey();
    WebSessionPassphraseProvider.reset();
    const p2 = new WebSessionPassphraseProvider();
    await p2.setPassphrase('hunter2');
    const k2 = await p2.getKey();
    expect(k1).toBe(k2);
  });

  it('different passphrases produce different keys', async () => {
    const p1 = new WebSessionPassphraseProvider();
    await p1.setPassphrase('foo');
    const k1 = await p1.getKey();
    WebSessionPassphraseProvider.reset();
    const p2 = new WebSessionPassphraseProvider();
    await p2.setPassphrase('bar');
    const k2 = await p2.getKey();
    expect(k1).not.toBe(k2);
  });

  it('isHardwareBacked returns false', () => {
    expect(new WebSessionPassphraseProvider().isHardwareBacked).toBe(false);
  });

  it('isEncrypted() returns true (passphrase mode encrypts at rest)', () => {
    expect(new WebSessionPassphraseProvider().isEncrypted()).toBe(true);
  });

  it('reset clears the singleton key', async () => {
    const p = new WebSessionPassphraseProvider();
    await p.setPassphrase('x');
    expect(await p.getKey()).toBeTruthy();
    WebSessionPassphraseProvider.reset();
    await expect(new WebSessionPassphraseProvider().getKey()).rejects.toThrow(/passphrase/i);
  });
});

describe('ElectronSafeStorageKeyProvider', () => {
  it('calls the secureKey IPC to fetch the persisted key', async () => {
    const get = vi.fn().mockResolvedValue('persisted-key-xxx');
    const has = vi.fn().mockResolvedValue(true);
    const set = vi.fn();
    const p = new ElectronSafeStorageKeyProvider({ get, set, has });
    const k = await p.getKey();
    expect(k).toBe('persisted-key-xxx');
    expect(has).toHaveBeenCalledWith('restura-encryption-key');
    expect(get).toHaveBeenCalledWith('restura-encryption-key');
    expect(set).not.toHaveBeenCalled();
  });

  it('generates and stores a new key on first run', async () => {
    const get = vi.fn();
    const has = vi.fn().mockResolvedValue(false);
    const set = vi.fn();
    const p = new ElectronSafeStorageKeyProvider({ get, set, has });
    const k = await p.getKey();
    expect(k.length).toBeGreaterThan(32);
    expect(set).toHaveBeenCalledWith('restura-encryption-key', k);
  });

  it('caches the key after first fetch (no repeat IPC calls)', async () => {
    const get = vi.fn().mockResolvedValue('persisted');
    const has = vi.fn().mockResolvedValue(true);
    const set = vi.fn();
    const p = new ElectronSafeStorageKeyProvider({ get, set, has });
    await p.getKey();
    await p.getKey();
    await p.getKey();
    expect(get).toHaveBeenCalledTimes(1);
    expect(has).toHaveBeenCalledTimes(1);
  });

  it('rejects without overwriting when has() is true but get() returns undefined', async () => {
    const get = vi.fn().mockResolvedValue(undefined);
    const has = vi.fn().mockResolvedValue(true);
    const set = vi.fn();
    const p = new ElectronSafeStorageKeyProvider({ get, set, has });
    await expect(p.getKey()).rejects.toThrow(/could not be read/i);
    expect(set).not.toHaveBeenCalled();
  });

  it('concurrent first calls share one generation (key set once, equal keys)', async () => {
    const get = vi.fn();
    const has = vi.fn().mockResolvedValue(false);
    const set = vi.fn().mockResolvedValue(undefined);
    const p = new ElectronSafeStorageKeyProvider({ get, set, has });
    const [a, b] = await Promise.all([p.getKey(), p.getKey()]);
    expect(a).toBe(b);
    expect(set).toHaveBeenCalledTimes(1);
    expect(has).toHaveBeenCalledTimes(1);
  });

  it('retries after a failed load instead of caching the rejection', async () => {
    const get = vi.fn().mockResolvedValue('persisted');
    const has = vi.fn().mockRejectedValueOnce(new Error('ipc down')).mockResolvedValue(true);
    const set = vi.fn();
    const p = new ElectronSafeStorageKeyProvider({ get, set, has });
    await expect(p.getKey()).rejects.toBeInstanceOf(StorageKeyUnavailableError);
    await expect(p.getKey()).resolves.toBe('persisted');
  });

  it.each(['has', 'get', 'set'] as const)(
    'maps a rejected %s() to StorageKeyUnavailableError and never replaces the key',
    async (failing) => {
      const boom = vi.fn().mockRejectedValue(new Error('store cannot be opened'));
      const has = failing === 'has' ? boom : vi.fn().mockResolvedValue(failing === 'get');
      const get = failing === 'get' ? boom : vi.fn().mockResolvedValue('k');
      const set = failing === 'set' ? boom : vi.fn();
      const p = new ElectronSafeStorageKeyProvider({ get, set, has });
      await expect(p.getKey()).rejects.toBeInstanceOf(StorageKeyUnavailableError);
      if (failing !== 'set') expect(set).not.toHaveBeenCalled();
    }
  );

  it('resetCache() forces the next getKey() to re-read the store', async () => {
    const get = vi.fn().mockResolvedValueOnce('old').mockResolvedValue('new');
    const has = vi.fn().mockResolvedValue(true);
    const p = new ElectronSafeStorageKeyProvider({ get, set: vi.fn(), has });
    expect(await p.getKey()).toBe('old');
    p.resetCache();
    expect(await p.getKey()).toBe('new');
  });

  it('isHardwareBacked returns true', () => {
    const p = new ElectronSafeStorageKeyProvider({
      get: vi.fn(),
      set: vi.fn(),
      has: vi.fn(),
    });
    expect(p.isHardwareBacked).toBe(true);
  });

  it('label mentions OS keychain', () => {
    const p = new ElectronSafeStorageKeyProvider({
      get: vi.fn(),
      set: vi.fn(),
      has: vi.fn(),
    });
    expect(p.label).toMatch(/keychain|secure storage/i);
  });
});

describe('getKeyProvider / setKeyProvider', () => {
  beforeEach(() => {
    __resetKeyProviderForTests();
  });

  it('returns Plaintext (web default) in test env (no Electron API)', () => {
    const provider = getKeyProvider();
    expect(provider).toBeInstanceOf(PlaintextKeyProvider);
  });

  it('default provider on web reports isEncrypted() === false', () => {
    const provider = getKeyProvider();
    expect(provider.isEncrypted()).toBe(false);
  });

  it('Electron with safeStorage IPC resolves to ElectronSafeStorageKeyProvider (isEncrypted true)', async () => {
    const platform = await import('./platform');
    const isElectronSpy = vi.spyOn(platform, 'isElectron').mockReturnValue(true);
    const getApiSpy = vi.spyOn(platform, 'getElectronAPI').mockReturnValue({
      store: {
        get: vi.fn().mockResolvedValue('persisted'),
        set: vi.fn(),
        has: vi.fn().mockResolvedValue(true),
        delete: vi.fn(),
        clear: vi.fn(),
      },
    } as unknown as ReturnType<typeof platform.getElectronAPI>);
    try {
      const provider = getKeyProvider();
      expect(provider).toBeInstanceOf(ElectronSafeStorageKeyProvider);
      expect(provider.isEncrypted()).toBe(true);
    } finally {
      isElectronSpy.mockRestore();
      getApiSpy.mockRestore();
    }
  });

  it('caches the resolved provider across calls', () => {
    const a = getKeyProvider();
    const b = getKeyProvider();
    expect(a).toBe(b);
  });

  it('setKeyProvider overrides the cached selection (Plaintext -> WebSessionPassphrase flips isEncrypted to true)', () => {
    const original = getKeyProvider();
    expect(original.isEncrypted()).toBe(false);
    const replacement = new WebSessionPassphraseProvider();
    setKeyProvider(replacement);
    const after = getKeyProvider();
    expect(after).toBe(replacement);
    expect(after).not.toBe(original);
    expect(after.isEncrypted()).toBe(true);
  });

  it('resetKeyProviderCache() drops the active provider key cache but keeps the provider', async () => {
    const get = vi.fn().mockResolvedValueOnce('old').mockResolvedValue('new');
    const provider = new ElectronSafeStorageKeyProvider({
      get,
      set: vi.fn(),
      has: vi.fn().mockResolvedValue(true),
    });
    setKeyProvider(provider);
    expect(await getKeyProvider().getKey()).toBe('old');
    resetKeyProviderCache();
    expect(getKeyProvider()).toBe(provider);
    expect(await getKeyProvider().getKey()).toBe('new');
  });
});
