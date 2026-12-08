import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '@/types';
import { scrubClientCertKeyMaterial, useSettingsStore } from '../useSettingsStore';

const platform = vi.hoisted(() => ({ electron: false }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
}));

const KEY = '-----BEGIN PRIVATE KEY-----\nsecret-key\n-----END PRIVATE KEY-----';
const CERT = '-----BEGIN CERTIFICATE-----\npublic\n-----END CERTIFICATE-----';
const handle = { kind: 'handle', id: 'pp-1' } as const;

const withCerts = (settings: AppSettings): AppSettings => ({
  ...settings,
  clientCert: { format: 'pem', cert: CERT, key: KEY, passphrase: 'inline-pass' },
  clientCertificates: [
    { id: 'a', host: 'api.test', cert: { format: 'pfx', pfx: 'cGZ4LWJ5dGVz', passphrase: handle } },
  ],
});

describe('client certificate private material (ADR-0007)', () => {
  beforeEach(() => {
    platform.electron = false;
    useSettingsStore.getState().resetSettings();
  });

  it('web: setters drop key, pfx and inline passphrase but keep the public cert', () => {
    const s = useSettingsStore.getState();
    s.setClientCert({ format: 'pem', cert: CERT, key: KEY, passphrase: 'inline-pass' });
    s.upsertHostClientCert({ id: 'a', host: 'h', cert: { format: 'pfx', pfx: 'cGZ4' } });
    const { settings } = useSettingsStore.getState();
    expect(settings.clientCert).toEqual({ format: 'pem', cert: CERT });
    expect(settings.clientCertificates?.[0]?.cert).toEqual({ format: 'pfx' });
  });

  it('web: migrate (v4 -> v5) and same-version merge remove stored plaintext', async () => {
    const options = useSettingsStore.persist.getOptions();
    const stored = { settings: withCerts(useSettingsStore.getState().settings) };
    const migrated = (await options.migrate?.(structuredClone(stored), 4)) as {
      settings: AppSettings;
    };
    const merged = options.merge?.(structuredClone(stored), useSettingsStore.getState());
    for (const out of [migrated.settings, merged?.settings]) {
      const json = JSON.stringify(out);
      expect(json).not.toContain('secret-key');
      expect(json).not.toContain('cGZ4LWJ5dGVz');
      expect(json).not.toContain('inline-pass');
      expect(out?.clientCertificates?.[0]?.cert.passphrase).toEqual(handle);
    }
    expect(options.version).toBe(5);
  });

  it('scrub leaves host entries without a certificate untouched', () => {
    const settings = useSettingsStore.getState().settings;
    const bare = { id: 'b', host: 'bare.test' } as unknown as NonNullable<
      AppSettings['clientCertificates']
    >[number];
    const input = { ...settings, clientCertificates: [bare] };
    expect(scrubClientCertKeyMaterial(input)).toBe(input);
  });

  it('web: partialize never writes key material', () => {
    useSettingsStore.setState({ settings: withCerts(useSettingsStore.getState().settings) });
    const persisted = useSettingsStore.persist
      .getOptions()
      .partialize?.(useSettingsStore.getState());
    expect(JSON.stringify(persisted)).not.toContain('secret-key');
  });

  it('desktop: key material is kept (settings are encrypted at rest there)', () => {
    platform.electron = true;
    useSettingsStore
      .getState()
      .setClientCert({ format: 'pem', cert: CERT, key: KEY, passphrase: 'inline-pass' });
    expect(useSettingsStore.getState().settings.clientCert?.key).toBe(KEY);
    const persisted = useSettingsStore.persist
      .getOptions()
      .partialize?.(useSettingsStore.getState());
    expect(JSON.stringify(persisted)).toContain('secret-key');
  });
});
