// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

// Isolate auth-applier from the secret-handle store (which pulls in electron +
// electron-store). The real `unwrapSecretValueMain` passes plain strings through
// and resolves inline SecretRefs to their value — mirror exactly that.
vi.mock('../security/secret-handle-store', () => ({
  unwrapSecretValueMain: (v: unknown): string | undefined => {
    if (typeof v === 'string') return v;
    if (v && typeof v === 'object' && (v as { kind?: string }).kind === 'inline') {
      return (v as { value?: string }).value;
    }
    return undefined;
  },
}));

import { applyNonSignAtWireAuth } from '../security/auth-applier';
import { requiredSecretResolver } from '../security/required-secret';

// The descriptor shapes are intentionally partial; the helper only reads the
// fields relevant to each `type`. Cast through the real parameter type.
const apply = (a: unknown) =>
  applyNonSignAtWireAuth(a as Parameters<typeof applyNonSignAtWireAuth>[0]);

describe('applyNonSignAtWireAuth', () => {
  it('returns empty creds for undefined and type:none', () => {
    expect(apply(undefined)).toEqual({ headers: {}, params: {} });
    expect(apply({ type: 'none' })).toEqual({ headers: {}, params: {} });
  });

  it('builds a Bearer header', () => {
    expect(apply({ type: 'bearer', bearer: { token: 'tok' } })).toEqual({
      headers: { Authorization: 'Bearer tok' },
      params: {},
    });
  });

  it('omits Bearer when the token is empty', () => {
    expect(apply({ type: 'bearer', bearer: { token: '' } })).toEqual({ headers: {}, params: {} });
  });

  it('base64-encodes Basic credentials', () => {
    const res = apply({ type: 'basic', basic: { username: 'user', password: 'pass' } });
    expect(res.headers.Authorization).toBe(`Basic ${Buffer.from('user:pass').toString('base64')}`);
  });

  it('still emits Basic with an empty password (username-only)', () => {
    const res = apply({ type: 'basic', basic: { username: 'user', password: '' } });
    expect(res.headers.Authorization).toBe(`Basic ${Buffer.from('user:').toString('base64')}`);
  });

  it('emits Basic with an empty username when a password is present', () => {
    expect(apply({ type: 'basic', basic: { username: '', password: 'p' } }).headers).toEqual({
      Authorization: `Basic ${Buffer.from(':p').toString('base64')}`,
    });
  });

  it('returns empty Basic with neither username nor password', () => {
    expect(apply({ type: 'basic', basic: { username: '', password: '' } })).toEqual({
      headers: {},
      params: {},
    });
  });

  it('keeps gRPC semantics: Basic needs a username there', () => {
    const auth = { type: 'basic', basic: { username: '', password: 'p' } };
    expect(
      applyNonSignAtWireAuth(auth as Parameters<typeof applyNonSignAtWireAuth>[0], {
        basicRequiresUsername: true,
      }).headers
    ).toEqual({});
  });

  it('places an api-key in the header by default', () => {
    expect(
      apply({ type: 'api-key', apiKey: { key: 'X-Api-Key', value: 'secret', in: 'header' } })
    ).toEqual({ headers: { 'X-Api-Key': 'secret' }, params: {} });
  });

  it('places an api-key in the query when in:query', () => {
    expect(
      apply({ type: 'api-key', apiKey: { key: 'api_key', value: 'secret', in: 'query' } })
    ).toEqual({ headers: {}, params: { api_key: 'secret' } });
  });

  it('returns empty api-key when value is missing', () => {
    expect(
      apply({ type: 'api-key', apiKey: { key: 'X-Api-Key', value: '', in: 'header' } })
    ).toEqual({ headers: {}, params: {} });
  });

  it('uses oauth2 tokenType, defaulting to Bearer', () => {
    expect(apply({ type: 'oauth2', oauth2: { accessToken: 'at' } })).toEqual({
      headers: { Authorization: 'Bearer at' },
      params: {},
    });
    expect(apply({ type: 'oauth2', oauth2: { accessToken: 'at', tokenType: 'DPoP' } })).toEqual({
      headers: { Authorization: 'DPoP at' },
      params: {},
    });
  });

  it('resolves inline SecretRef values', () => {
    expect(
      apply({ type: 'bearer', bearer: { token: { kind: 'inline', value: 'reftok' } } })
    ).toEqual({ headers: { Authorization: 'Bearer reftok' }, params: {} });
  });

  it('returns empty for sign-at-wire types (handled by executeHttpProxy)', () => {
    for (const type of ['aws-signature', 'oauth1', 'wsse', 'ntlm', 'digest'] as const) {
      expect(apply({ type })).toEqual({ headers: {}, params: {} });
    }
  });

  it('builds X-WSSE only when the caller asks for it (gRPC metadata, #1098)', () => {
    const wsse = {
      type: 'wsse',
      wsse: { username: 'u', password: { kind: 'inline', value: 'p' } },
    };
    expect(apply(wsse)).toEqual({ headers: {}, params: {} });
    const signed = applyNonSignAtWireAuth(wsse as never, { signWsse: true });
    expect(signed.headers['X-WSSE']).toMatch(/^UsernameToken Username="u", PasswordDigest="/);
    expect(
      applyNonSignAtWireAuth({ type: 'wsse', wsse: { username: '', password: 'p' } } as never, {
        signWsse: true,
      })
    ).toEqual({ headers: {}, params: {} });
  });

  describe('a keychain handle that cannot be resolved on this device', () => {
    const missing = { kind: 'handle', id: '00000000-0000-4000-8000-000000000000' };

    it.each([
      ['bearer', { type: 'bearer', bearer: { token: missing } }],
      ['basic', { type: 'basic', basic: { username: 'user', password: missing } }],
      ['api-key', { type: 'api-key', apiKey: { key: 'X-Key', value: missing, in: 'header' } }],
      ['oauth2', { type: 'oauth2', oauth2: { accessToken: missing } }],
    ])('fails the %s request instead of sending it without a credential', (_type, auth) => {
      expect(() => apply(auth)).toThrow(/unavailable on this device/);
    });
  });
});

describe('requiredSecretResolver (sign-at-wire resolveSecret on desktop)', () => {
  it('passes plain and inline values through and treats an absent field as empty', () => {
    expect(requiredSecretResolver('plain')).toBe('plain');
    expect(requiredSecretResolver({ kind: 'inline', value: 'v' })).toBe('v');
    expect(requiredSecretResolver(undefined)).toBe('');
  });

  it('throws for an unresolvable handle rather than signing with an empty secret', () => {
    expect(() =>
      requiredSecretResolver({ kind: 'handle', id: '00000000-0000-4000-8000-000000000000' })
    ).toThrow(/unavailable on this device/);
  });

  it('throws for an external reference that was not materialised', () => {
    expect(() =>
      requiredSecretResolver({ kind: 'external', provider: 'env', reference: 'X' } as never)
    ).toThrow(/unavailable on this device/);
  });
});
