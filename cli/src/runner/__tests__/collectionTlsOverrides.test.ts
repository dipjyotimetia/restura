import { describe, expect, it } from 'vitest';
import { collectionTlsOverrideWarning, requestConnectOptions } from '../executors/http-transport';

describe('collectionTlsOverrideWarning', () => {
  it('names the request that disables verification', () => {
    const w = collectionTlsOverrideWarning(
      [
        { name: 'ok', settings: undefined },
        { name: 'Login', settings: { verifySsl: false } },
      ],
      false
    );
    expect(w).toContain('"Login"');
    expect(w).toContain('disables TLS certificate verification');
    expect(w?.endsWith('\n')).toBe(true);
  });

  it('warns for a replaced CA and counts extras', () => {
    const w = collectionTlsOverrideWarning(
      [
        { name: 'A', settings: { caCert: { pem: 'PEM' } } as never },
        { name: 'B', settings: { verifySsl: false } },
      ],
      false
    );
    expect(w).toContain('replaces the trusted CA');
    expect(w).toContain('(and 1 more)');
  });

  it('is silent with no overrides or when the flag opts out', () => {
    expect(
      collectionTlsOverrideWarning([{ name: 'A', settings: { verifySsl: true } }], false)
    ).toBeUndefined();
    expect(
      collectionTlsOverrideWarning([{ name: 'A', settings: { verifySsl: false } }], true)
    ).toBeUndefined();
  });
});

describe('--no-collection-tls-overrides', () => {
  const settings = {
    verifySsl: false,
    caCert: { pem: 'PEM' },
    cipherSuites: 'AES128-SHA',
    minTlsVersion: 'TLSv1',
  } as never;

  it('applies the overrides by default', () => {
    const r = requestConnectOptions(settings);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.connect).toMatchObject({ rejectUnauthorized: false, ca: 'PEM' });
  });

  it('drops verifySsl/caCert/cipherSuites/minTlsVersion when ignoring', () => {
    expect(requestConnectOptions(settings, true)).toEqual({ ok: true, connect: {} });
  });
});
