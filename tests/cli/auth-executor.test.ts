// @vitest-environment node
/**
 * Root-suite coverage of the CLI auth helpers
 * (`cli/src/runner/executors/auth.ts`): secret reading, header/query auth,
 * wire-signed auth projection, the OAuth2 token factory and the
 * client_credentials / refresh_token resolution (skew, caching, rotation,
 * fallbacks, redirect refusal, SSRF guard).
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AuthConfig } from '@shared/types';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  applyAuthHeaders,
  type OAuth2TokenOptions,
  oauth2TokenOptions,
  resolveOAuth2Token,
  secretString,
  toProtocolAuth,
} from '../../cli/src/runner/executors/auth';
import { CliRefusalError, TransportFailureError } from '../../cli/src/runner/executors/failure';
import type { OAuth2TokenCache } from '../../cli/src/runner/executors/types';

type OAuth2 = NonNullable<AuthConfig['oauth2']>;

const TOKEN_URL = 'https://idp.example.test/token';

const oauth = (o: Partial<OAuth2>): AuthConfig => ({
  type: 'oauth2',
  oauth2: { clientId: 'cid', clientSecret: 'sec', tokenUrl: TOKEN_URL, ...o } as OAuth2,
});

/** A scripted token endpoint: records each form body and answers from `reply`. */
function tokenEndpoint(reply: (form: URLSearchParams) => Response | Promise<Response>) {
  const forms: URLSearchParams[] = [];
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const form = new URLSearchParams(String(init?.body ?? ''));
    forms.push(form);
    return reply(form);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, forms };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('secretString', () => {
  it('returns plain strings and inline refs as text', () => {
    expect(secretString('abc')).toBe('abc');
    expect(secretString({ kind: 'inline', value: 'xyz' })).toBe('xyz');
  });

  it('returns undefined for undefined, non-objects and an inline ref without a string value', () => {
    expect(secretString(undefined)).toBeUndefined();
    expect(secretString(42)).toBeUndefined();
    expect(secretString({ kind: 'inline' })).toBeUndefined();
  });

  it('refuses a desktop keychain handle loudly', () => {
    expect(() => secretString({ kind: 'handle', id: 'h1' })).toThrow(CliRefusalError);
    expect(() => secretString({ kind: 'handle', id: 'h1' })).toThrow(/desktop-only secret handle/);
  });

  it('refuses an unresolved external reference', () => {
    expect(() => secretString({ kind: 'external', id: 'e1' })).toThrow(/external secret reference/);
  });

  it('refuses an object of unknown shape without naming it', () => {
    expect(() => secretString({ kind: 'mystery', value: 'leak-me' })).toThrow(
      /unrecognised secret value/
    );
  });
});

describe('applyAuthHeaders', () => {
  it('writes a bearer token to Authorization', () => {
    const headers: Record<string, string> = {};
    applyAuthHeaders({ type: 'bearer', bearer: { token: 't0k' } }, headers, {});
    expect(headers).toEqual({ Authorization: 'Bearer t0k' });
  });

  it('replaces a same-name header row of any casing', () => {
    const headers: Record<string, string> = { authorization: 'Bearer old' };
    applyAuthHeaders({ type: 'bearer', bearer: { token: 'new' } }, headers, {});
    expect(headers).toEqual({ Authorization: 'Bearer new' });
  });

  it('puts an api-key in the query params when in: query', () => {
    const headers: Record<string, string> = {};
    const params: Record<string, string> = {};
    applyAuthHeaders(
      { type: 'api-key', apiKey: { key: 'k', value: 'v', in: 'query' } },
      headers,
      params
    );
    expect(params).toEqual({ k: 'v' });
    expect(headers).toEqual({});
  });

  it('adds nothing for no auth', () => {
    const headers: Record<string, string> = {};
    applyAuthHeaders(undefined, headers, {});
    applyAuthHeaders({ type: 'none' }, headers, {});
    expect(headers).toEqual({});
  });

  it('throws instead of sending unauthenticated when the token is a keychain handle', () => {
    expect(() =>
      applyAuthHeaders(
        { type: 'bearer', bearer: { token: { kind: 'handle', id: 'x' } } } as AuthConfig,
        {},
        {}
      )
    ).toThrow(CliRefusalError);
  });
});

describe('toProtocolAuth', () => {
  it('returns undefined for no auth and for header-applied schemes', () => {
    expect(toProtocolAuth(undefined)).toBeUndefined();
    expect(toProtocolAuth({ type: 'bearer', bearer: { token: 't' } })).toBeUndefined();
    expect(toProtocolAuth({ type: 'none' })).toBeUndefined();
  });

  it('projects AWS SigV4 with the secret key resolved', () => {
    expect(
      toProtocolAuth({
        type: 'aws-signature',
        awsSignature: { accessKey: 'AK', secretKey: 'SK', region: 'eu-west-1', service: 's3' },
      } as AuthConfig)
    ).toEqual({
      type: 'aws-signature',
      awsSignature: { accessKey: 'AK', secretKey: 'SK', region: 'eu-west-1', service: 's3' },
    });
  });

  it('projects a minimal OAuth1 config with empty secrets defaulted and no optional keys', () => {
    expect(
      toProtocolAuth({
        type: 'oauth1',
        oauth1: { consumerKey: 'ck', consumerSecret: undefined },
      } as unknown as AuthConfig)
    ).toEqual({ type: 'oauth1', oauth1: { consumerKey: 'ck', consumerSecret: '' } });
  });

  it('projects every optional OAuth1 field that is set', () => {
    const out = toProtocolAuth({
      type: 'oauth1',
      oauth1: {
        consumerKey: 'ck',
        consumerSecret: 'cs',
        accessToken: 'at',
        accessTokenSecret: 'ats',
        signatureMethod: 'HMAC-SHA256',
        realm: 'r',
        nonce: 'n',
        timestamp: '123',
        addParamsToBody: false,
      },
    } as AuthConfig);
    expect(out?.oauth1).toEqual({
      consumerKey: 'ck',
      consumerSecret: 'cs',
      accessToken: 'at',
      accessTokenSecret: 'ats',
      signatureMethod: 'HMAC-SHA256',
      realm: 'r',
      nonce: 'n',
      timestamp: '123',
      addParamsToBody: false,
    });
  });

  it('defaults an unreadable OAuth1 access token to empty text rather than dropping the key', () => {
    const out = toProtocolAuth({
      type: 'oauth1',
      oauth1: {
        consumerKey: 'ck',
        consumerSecret: 'cs',
        accessToken: { kind: 'inline' },
        accessTokenSecret: { kind: 'inline' },
      },
    } as unknown as AuthConfig);
    expect(out?.oauth1).toMatchObject({ accessToken: '', accessTokenSecret: '' });
  });

  it('projects NTLM with and without domain / workstation', () => {
    expect(
      toProtocolAuth({
        type: 'ntlm',
        ntlm: { username: 'u', password: 'p', domain: 'D', workstation: 'W' },
      } as AuthConfig)?.ntlm
    ).toEqual({ username: 'u', password: 'p', domain: 'D', workstation: 'W' });
    expect(
      toProtocolAuth({ type: 'ntlm', ntlm: { username: 'u', password: 'p' } } as AuthConfig)?.ntlm
    ).toEqual({ username: 'u', password: 'p' });
  });

  it('projects digest credentials', () => {
    expect(
      toProtocolAuth({ type: 'digest', digest: { username: 'u', password: 'p' } } as AuthConfig)
    ).toEqual({ type: 'digest', digest: { username: 'u', password: 'p' } });
  });

  it('projects WSSE with and without a password type', () => {
    expect(
      toProtocolAuth({
        type: 'wsse',
        wsse: { username: 'u', password: 'p', passwordType: 'PasswordText' },
      } as AuthConfig)?.wsse
    ).toEqual({ username: 'u', password: 'p', passwordType: 'PasswordText' });
    expect(
      toProtocolAuth({ type: 'wsse', wsse: { username: 'u', password: 'p' } } as AuthConfig)?.wsse
    ).toEqual({ username: 'u', password: 'p' });
  });

  it('yields only the type when a wire scheme carries no detail block', () => {
    expect(toProtocolAuth({ type: 'digest' } as AuthConfig)).toEqual({ type: 'digest' });
  });
});

describe('oauth2TokenOptions', () => {
  const base = { timeoutMs: 5000, allowLocalhost: true };

  it('uses the caller-supplied oauthFetch and the timeout signal alone', () => {
    const oauthFetch = vi.fn() as unknown as typeof globalThis.fetch;
    const out = oauth2TokenOptions({ ...base, oauthFetch });
    expect(out.fetch).toBe(oauthFetch);
    expect(out.allowLocalhost).toBe(true);
    expect(out.allowPrivateIps).toBe(false);
    expect(out.cache).toBeUndefined();
    expect(out.signal?.aborted).toBe(false);
  });

  it('combines the caller signal with the timeout and carries the run cache', () => {
    const controller = new AbortController();
    const cache: OAuth2TokenCache = new Map();
    const out = oauth2TokenOptions({
      ...base,
      allowPrivateIps: true,
      oauthFetch: vi.fn() as unknown as typeof globalThis.fetch,
      signal: controller.signal,
      oauth2TokenCache: cache,
    });
    expect(out.allowPrivateIps).toBe(true);
    expect(out.cache).toBe(cache);
    expect(out.signal?.aborted).toBe(false);
    controller.abort();
    expect(out.signal?.aborted).toBe(true);
  });

  it('builds its own transport when no oauthFetch is given', () => {
    expect(typeof oauth2TokenOptions(base).fetch).toBe('function');
  });
});

describe('resolveOAuth2Token: passthrough rules', () => {
  const opts = (fetch: typeof globalThis.fetch, extra: OAuth2TokenOptions = {}) => ({
    fetch,
    ...extra,
  });

  it('returns a non-oauth2 or detail-less auth unchanged', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: 'x' }));
    expect(await resolveOAuth2Token(undefined, {}, opts(fetch))).toBeUndefined();
    const bearer: AuthConfig = { type: 'bearer', bearer: { token: 't' } };
    expect(await resolveOAuth2Token(bearer, {}, opts(fetch))).toBe(bearer);
    const bare: AuthConfig = { type: 'oauth2' };
    expect(await resolveOAuth2Token(bare, {}, opts(fetch))).toBe(bare);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps a token that has no expiry', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: 'x' }));
    const auth = oauth({ accessToken: 'KEEP' });
    expect(await resolveOAuth2Token(auth, {}, opts(fetch))).toBe(auth);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps a token that is more than the 60s skew from expiry, and refreshes inside the skew', async () => {
    const { fetch, forms } = tokenEndpoint(() => json({ access_token: 'NEW', expires_in: 3600 }));
    const farOut = oauth({
      accessToken: 'KEEP',
      refreshToken: 'rt',
      expiresAt: Date.now() + 120_000,
    });
    expect(await resolveOAuth2Token(farOut, {}, opts(fetch))).toBe(farOut);
    const inSkew = oauth({
      accessToken: 'OLD',
      refreshToken: 'rt',
      expiresAt: Date.now() + 30_000,
    });
    const out = await resolveOAuth2Token(inSkew, {}, opts(fetch, { allowLocalhost: false }));
    expect(out?.oauth2?.accessToken).toBe('NEW');
    expect(forms[0]?.get('grant_type')).toBe('refresh_token');
  });

  it('leaves an interactive grant without a token alone', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: 'x' }));
    const auth = oauth({ grantType: 'authorization_code', accessToken: '' });
    expect(await resolveOAuth2Token(auth, {}, opts(fetch))).toBe(auth);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('leaves an expired token alone when it has no token endpoint or client id to refresh with', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: 'x' }));
    const noUrl = oauth({ accessToken: 'S', tokenUrl: '', expiresAt: 1 });
    expect(await resolveOAuth2Token(noUrl, {}, opts(fetch))).toBe(noUrl);
    const noClient = oauth({ accessToken: 'S', clientId: '', expiresAt: 1 });
    expect(await resolveOAuth2Token(noClient, {}, opts(fetch))).toBe(noClient);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('leaves a tokenless client_credentials config alone when the endpoint or client id is missing', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: 'x' }));
    const noUrl = oauth({ tokenUrl: '' });
    expect(await resolveOAuth2Token(noUrl, {}, opts(fetch))).toBe(noUrl);
    const noClient = oauth({ clientId: '' });
    expect(await resolveOAuth2Token(noClient, {}, opts(fetch))).toBe(noClient);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('leaves an expired interactive-grant token with refresh material missing untouched', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: 'x' }));
    const auth = oauth({ grantType: 'password', accessToken: 'S', expiresAt: 1 });
    expect(await resolveOAuth2Token(auth, {}, opts(fetch))).toBe(auth);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('resolveOAuth2Token: client_credentials', () => {
  it('fetches a token for an unset grant type and sends secret and scope', async () => {
    const { fetch, forms } = tokenEndpoint(() =>
      json({ access_token: 'AT', token_type: 'MAC', expires_in: 60 })
    );
    const out = await resolveOAuth2Token(oauth({ scope: 'read write' }), {}, { fetch });
    expect(out?.oauth2).toMatchObject({ accessToken: 'AT', tokenType: 'MAC' });
    expect(Object.fromEntries(forms[0] ?? [])).toEqual({
      grant_type: 'client_credentials',
      client_id: 'cid',
      client_secret: 'sec',
      scope: 'read write',
    });
  });

  it('omits secret and scope when absent and defaults the type to Bearer', async () => {
    const { fetch, forms } = tokenEndpoint(() => json({ access_token: 'AT' }));
    const out = await resolveOAuth2Token(
      oauth({ clientSecret: undefined, grantType: 'client_credentials' }),
      {},
      { fetch }
    );
    expect(out?.oauth2?.tokenType).toBe('Bearer');
    expect(Object.fromEntries(forms[0] ?? [])).toEqual({
      grant_type: 'client_credentials',
      client_id: 'cid',
    });
  });

  it('caches per run: a second call with the same secret does not hit the endpoint', async () => {
    const cache: OAuth2TokenCache = new Map();
    const { fetch } = tokenEndpoint(() => json({ access_token: 'AT', expires_in: 3600 }));
    const a = await resolveOAuth2Token(oauth({}), {}, { fetch, cache });
    const b = await resolveOAuth2Token(oauth({}), {}, { fetch, cache });
    expect(a?.oauth2?.accessToken).toBe('AT');
    expect(b?.oauth2?.accessToken).toBe('AT');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(cache.size).toBe(1);
  });

  it('caches a token that has no expiry indefinitely', async () => {
    const cache: OAuth2TokenCache = new Map();
    const { fetch } = tokenEndpoint(() => json({ access_token: 'AT' }));
    await resolveOAuth2Token(oauth({}), {}, { fetch, cache });
    await resolveOAuth2Token(oauth({}), {}, { fetch, cache });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not reuse a cached token for a rotated client secret', async () => {
    const cache: OAuth2TokenCache = new Map();
    let n = 0;
    const { fetch } = tokenEndpoint(() => json({ access_token: `AT${++n}`, expires_in: 3600 }));
    await resolveOAuth2Token(oauth({ clientSecret: 'one' }), {}, { fetch, cache });
    const out = await resolveOAuth2Token(oauth({ clientSecret: 'two' }), {}, { fetch, cache });
    expect(out?.oauth2?.accessToken).toBe('AT2');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('re-fetches when the cached token is within 5s of expiry', async () => {
    const cache: OAuth2TokenCache = new Map();
    cache.set(`${TOKEN_URL}|cid|`, {
      accessToken: 'ALMOST_DEAD',
      tokenType: 'Bearer',
      expiresAt: Date.now() + 1000,
      clientSecret: 'sec',
    });
    const { fetch } = tokenEndpoint(() => json({ access_token: 'FRESH', expires_in: 3600 }));
    const out = await resolveOAuth2Token(oauth({}), {}, { fetch, cache });
    expect(out?.oauth2?.accessToken).toBe('FRESH');
  });

  it('keys the cache by scope so different scopes get different tokens', async () => {
    const cache: OAuth2TokenCache = new Map();
    let n = 0;
    const { fetch } = tokenEndpoint(() => json({ access_token: `AT${++n}`, expires_in: 3600 }));
    const a = await resolveOAuth2Token(oauth({ scope: 'a' }), {}, { fetch, cache });
    const b = await resolveOAuth2Token(oauth({ scope: 'b' }), {}, { fetch, cache });
    expect([a?.oauth2?.accessToken, b?.oauth2?.accessToken]).toEqual(['AT1', 'AT2']);
  });

  it('re-fetches an expired client_credentials token and replaces the stale one', async () => {
    const { fetch, forms } = tokenEndpoint(() => json({ access_token: 'FRESH', expires_in: 60 }));
    const out = await resolveOAuth2Token(
      oauth({ grantType: 'client_credentials', accessToken: 'STALE', expiresAt: 1 }),
      {},
      { fetch }
    );
    expect(out?.oauth2?.accessToken).toBe('FRESH');
    expect(forms[0]?.get('grant_type')).toBe('client_credentials');
  });

  it('treats a keychain-handle client secret as a loud refusal', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: 'x' }));
    await expect(
      resolveOAuth2Token(
        oauth({ clientSecret: { kind: 'handle', id: 'k' } as never }),
        {},
        { fetch }
      )
    ).rejects.toBeInstanceOf(CliRefusalError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('blocks a token URL the SSRF guard refuses, before any request', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: 'x' }));
    const auth = oauth({ tokenUrl: 'http://169.254.169.254/token' });
    await expect(resolveOAuth2Token(auth, {}, { fetch })).rejects.toThrow(
      /OAuth2 token URL blocked/
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses localhost token URLs unless allowed, and allows them when allowLocalhost is set', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: 'LOCAL' }));
    const auth = oauth({ tokenUrl: 'http://127.0.0.1:9/token' });
    await expect(resolveOAuth2Token(auth, {}, { fetch })).rejects.toBeInstanceOf(CliRefusalError);
    const out = await resolveOAuth2Token(auth, {}, { fetch, allowLocalhost: true });
    expect(out?.oauth2?.accessToken).toBe('LOCAL');
  });

  it('allows a private-range token URL only with allowPrivateIps', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: 'PRIV' }));
    const auth = oauth({ tokenUrl: 'http://10.1.2.3/token' });
    await expect(resolveOAuth2Token(auth, {}, { fetch })).rejects.toBeInstanceOf(CliRefusalError);
    const out = await resolveOAuth2Token(auth, {}, { fetch, allowPrivateIps: true });
    expect(out?.oauth2?.accessToken).toBe('PRIV');
  });

  it('surfaces an OAuth2 error answer as an error', async () => {
    const { fetch } = tokenEndpoint(() =>
      json({ error: 'invalid_client', error_description: 'bad client' }, 401)
    );
    await expect(resolveOAuth2Token(oauth({}), {}, { fetch })).rejects.toThrow('bad client');
  });

  it('refuses a token response larger than the size cap', async () => {
    const huge = 'x'.repeat(300 * 1024);
    const { fetch } = tokenEndpoint(() => json({ access_token: huge }));
    await expect(resolveOAuth2Token(oauth({}), {}, { fetch })).rejects.toThrow(
      /exceeded the size limit/
    );
  });

  it('passes the caller signal through to the token request', async () => {
    const controller = new AbortController();
    const seen: Array<AbortSignal | null | undefined> = [];
    const fetch = vi.fn(async (_u: unknown, init?: RequestInit) => {
      seen.push(init?.signal);
      return json({ access_token: 'AT' });
    }) as unknown as typeof globalThis.fetch;
    await resolveOAuth2Token(oauth({}), {}, { fetch, signal: controller.signal });
    expect(seen[0]).toBe(controller.signal);
  });
});

describe('resolveOAuth2Token: redirect and transport failures', () => {
  it('refuses a 3xx from the token endpoint instead of following it with the secret', async () => {
    const cancel = vi.fn(async () => undefined);
    const fetch = vi.fn(async () => ({
      type: 'basic',
      status: 307,
      body: { cancel },
    })) as unknown as typeof globalThis.fetch;
    await expect(resolveOAuth2Token(oauth({}), {}, { fetch })).rejects.toThrow(
      /redirect \(307\); refusing to follow/
    );
    expect(cancel).toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith(TOKEN_URL, expect.objectContaining({ redirect: 'manual' }));
  });

  it('refuses an opaque redirect response', async () => {
    const fetch = vi.fn(async () => ({
      type: 'opaqueredirect',
      status: 0,
      body: null,
    })) as unknown as typeof globalThis.fetch;
    await expect(resolveOAuth2Token(oauth({}), {}, { fetch })).rejects.toBeInstanceOf(
      CliRefusalError
    );
  });

  it('wraps a thrown transport error so --retry-on network can match it', async () => {
    const fetch = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED');
    }) as unknown as typeof globalThis.fetch;
    const err = await resolveOAuth2Token(oauth({}), {}, { fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransportFailureError);
    expect((err as Error).message).toBe('connect ECONNREFUSED');
  });
});

describe('resolveOAuth2Token: refresh_token grant', () => {
  const expired = (o: Partial<OAuth2> = {}) =>
    oauth({ accessToken: 'STALE', refreshToken: 'RT1', expiresAt: Date.now() - 1000, ...o });

  it('sends the refresh_token grant with secret and scope and keeps a rotated refresh token', async () => {
    const { fetch, forms } = tokenEndpoint(() =>
      json({
        access_token: 'NEW',
        token_type: 'MAC',
        expires_in: 3600,
        refresh_token: 'RT2',
      })
    );
    const out = await resolveOAuth2Token(expired({ scope: 's1' }), {}, { fetch });
    expect(Object.fromEntries(forms[0] ?? [])).toEqual({
      grant_type: 'refresh_token',
      client_id: 'cid',
      client_secret: 'sec',
      refresh_token: 'RT1',
      scope: 's1',
    });
    expect(out?.oauth2).toMatchObject({
      accessToken: 'NEW',
      tokenType: 'MAC',
      refreshToken: 'RT2',
    });
    expect(out?.oauth2?.expiresAt).toBeGreaterThan(Date.now() + 3_000_000);
  });

  it('omits secret and scope when the config has neither', async () => {
    const { fetch, forms } = tokenEndpoint(() => json({ access_token: 'NEW' }));
    await resolveOAuth2Token(expired({ clientSecret: undefined }), {}, { fetch });
    expect(Object.fromEntries(forms[0] ?? [])).toEqual({
      grant_type: 'refresh_token',
      client_id: 'cid',
      refresh_token: 'RT1',
    });
  });

  it('keeps the stored refresh token, token type and expiry when the server returns none', async () => {
    const stored = Date.now() - 1000;
    const { fetch } = tokenEndpoint(() => json({ access_token: 'NEW' }));
    const out = await resolveOAuth2Token(
      expired({ tokenType: 'DPoP', expiresAt: stored }),
      {},
      { fetch }
    );
    expect(out?.oauth2).toMatchObject({
      accessToken: 'NEW',
      tokenType: 'DPoP',
      refreshToken: 'RT1',
      expiresAt: stored,
    });
  });

  it('defaults the token type to Bearer when neither server nor config names one', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: 'NEW' }));
    const out = await resolveOAuth2Token(expired(), {}, { fetch });
    expect(out?.oauth2?.tokenType).toBe('Bearer');
  });

  it('omits expiry when neither the server nor the stored token has one', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: 'NEW' }));
    // expiresAt must exist to trigger a refresh, so go through a zero value.
    const out = await resolveOAuth2Token(expired({ expiresAt: 0 }), {}, { fetch });
    expect(out?.oauth2?.expiresAt).toBe(0);
  });

  it('reuses the cached refreshed token for the same stored refresh token within the run', async () => {
    const cache: OAuth2TokenCache = new Map();
    const { fetch } = tokenEndpoint(() =>
      json({ access_token: 'NEW', expires_in: 3600, refresh_token: 'RT2' })
    );
    const first = await resolveOAuth2Token(expired(), {}, { fetch, cache });
    const second = await resolveOAuth2Token(expired(), {}, { fetch, cache });
    expect(second?.oauth2).toMatchObject({ accessToken: 'NEW', refreshToken: 'RT2' });
    expect(first?.oauth2?.accessToken).toBe('NEW');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('replays the rotated refresh token, not the spent one, once the cached access token is near expiry', async () => {
    const cache: OAuth2TokenCache = new Map();
    let n = 0;
    const { fetch, forms } = tokenEndpoint(() => {
      n += 1;
      // The first refresh hands back a token that is already inside the skew.
      return json({
        access_token: `NEW${n}`,
        expires_in: n === 1 ? 30 : 3600,
        refresh_token: `RT${n + 1}`,
      });
    });
    await resolveOAuth2Token(expired(), {}, { fetch, cache });
    const out = await resolveOAuth2Token(expired(), {}, { fetch, cache });
    expect(forms.map((f) => f.get('refresh_token'))).toEqual(['RT1', 'RT2']);
    expect(out?.oauth2?.accessToken).toBe('NEW2');
  });

  it('does not reuse a cached access token for a different stored refresh token or secret', async () => {
    const cache: OAuth2TokenCache = new Map();
    const { fetch, forms } = tokenEndpoint(() =>
      json({ access_token: 'NEW', expires_in: 3600, refresh_token: 'ROT' })
    );
    await resolveOAuth2Token(expired({ refreshToken: 'RT1' }), {}, { fetch, cache });
    await resolveOAuth2Token(expired({ refreshToken: 'RTX' }), {}, { fetch, cache });
    await resolveOAuth2Token(
      expired({ refreshToken: 'RTX', clientSecret: 'other' }),
      {},
      { fetch, cache }
    );
    // A different stored token starts from itself; a rotated secret refetches but,
    // as the stored token is the same one, continues from the rotated refresh token.
    expect(forms.map((f) => f.get('refresh_token'))).toEqual(['RT1', 'RTX', 'ROT']);
  });

  it('treats a cached refresh entry without an expiry as still valid', async () => {
    const cache: OAuth2TokenCache = new Map();
    cache.set(`${TOKEN_URL}|cid||refresh`, {
      accessToken: 'CACHED',
      tokenType: 'Bearer',
      clientSecret: 'sec',
      sourceRefreshToken: 'RT1',
    });
    const { fetch } = tokenEndpoint(() => json({ access_token: 'NEW' }));
    const out = await resolveOAuth2Token(expired(), {}, { fetch, cache });
    expect(out?.oauth2?.accessToken).toBe('CACHED');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('falls back to the stored refresh token when a matching cache entry holds no rotated one', async () => {
    const cache: OAuth2TokenCache = new Map();
    cache.set(`${TOKEN_URL}|cid||refresh`, {
      accessToken: 'OLD',
      tokenType: 'Bearer',
      clientSecret: 'sec',
      expiresAt: Date.now() - 1,
      sourceRefreshToken: 'RT1',
    });
    const { fetch, forms } = tokenEndpoint(() => json({ access_token: 'NEW' }));
    await resolveOAuth2Token(expired(), {}, { fetch, cache });
    expect(forms[0]?.get('refresh_token')).toBe('RT1');
  });

  it('keys the refresh cache by scope', async () => {
    const cache: OAuth2TokenCache = new Map();
    const { fetch } = tokenEndpoint(() => json({ access_token: 'NEW', expires_in: 3600 }));
    await resolveOAuth2Token(expired({ scope: 'a' }), {}, { fetch, cache });
    await resolveOAuth2Token(expired({ scope: 'b' }), {}, { fetch, cache });
    expect([...cache.keys()]).toEqual([`${TOKEN_URL}|cid|a|refresh`, `${TOKEN_URL}|cid|b|refresh`]);
  });

  it('sends the stale token unchanged when the refresh token is a keychain handle', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: 'NEW' }));
    const auth = expired({ refreshToken: { kind: 'handle', id: 'k' } as never });
    expect(await resolveOAuth2Token(auth, {}, { fetch })).toBe(auth);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends the stale token unchanged when the refresh token is an unresolved external ref or empty', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: 'NEW' }));
    const external = expired({ refreshToken: { kind: 'external', id: 'v' } as never });
    expect(await resolveOAuth2Token(external, {}, { fetch })).toBe(external);
    const emptyInline = expired({ refreshToken: { kind: 'inline', value: '' } as never });
    expect(await resolveOAuth2Token(emptyInline, {}, { fetch })).toBe(emptyInline);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('throws when the refresh fails instead of sending the stale token', async () => {
    const { fetch } = tokenEndpoint(() =>
      json({ error: 'invalid_grant', error_description: 'refresh token revoked' }, 400)
    );
    await expect(resolveOAuth2Token(expired(), {}, { fetch })).rejects.toThrow(
      'refresh token revoked'
    );
  });

  it('applies the SSRF guard to the token endpoint of a refresh', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: 'NEW' }));
    const auth = expired({ tokenUrl: 'http://169.254.169.254/token' });
    await expect(resolveOAuth2Token(auth, {}, { fetch })).rejects.toBeInstanceOf(CliRefusalError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses a refresh response whose token holds a variable reference', async () => {
    const { fetch } = tokenEndpoint(() => json({ access_token: '{{secret}}' }));
    await expect(resolveOAuth2Token(expired(), {}, { fetch })).rejects.toThrow(
      /variable reference/
    );
  });
});

describe('the run token transport (undici)', () => {
  let server: Server;
  let base: string;
  const hits: Array<{ method?: string; url?: string; contentType?: string; body: string }> = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        hits.push({
          method: req.method,
          url: req.url,
          contentType: req.headers['content-type'],
          body,
        });
        if (req.url === '/redirect') {
          res.writeHead(302, { location: 'http://169.254.169.254/' }).end();
        } else if (req.url === '/nocontent') {
          res.writeHead(204, { 'x-multi': ['a', 'b'] }).end();
        } else if (req.url === '/hang') {
          // never answers
        } else {
          res.writeHead(200, { 'content-type': 'application/json', 'x-multi': ['a', 'b'] });
          res.end(JSON.stringify({ access_token: 'WIRE', token_type: 'Bearer', expires_in: 60 }));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const run = (tokenUrl: string, extra: Partial<Parameters<typeof oauth2TokenOptions>[0]> = {}) =>
    resolveOAuth2Token(
      oauth({ tokenUrl }),
      {},
      oauth2TokenOptions({ timeoutMs: 2000, allowLocalhost: true, ...extra })
    );

  it('POSTs a form-encoded body over real HTTP and reads the JSON token', async () => {
    hits.length = 0;
    const out = await run(`${base}/token`);
    expect(out?.oauth2?.accessToken).toBe('WIRE');
    expect(hits[0]).toMatchObject({
      method: 'POST',
      url: '/token',
      contentType: 'application/x-www-form-urlencoded',
    });
    expect(new URLSearchParams(hits[0]?.body).get('grant_type')).toBe('client_credentials');
  });

  it('does not follow a redirect from the token endpoint', async () => {
    hits.length = 0;
    await expect(run(`${base}/redirect`)).rejects.toThrow(/redirect \(302\)/);
    expect(hits.map((h) => h.url)).toEqual(['/redirect']);
  });

  it('reports a null-body answer as an invalid token response', async () => {
    await expect(run(`${base}/nocontent`)).rejects.toThrow(/non-JSON response \(204\)/);
  });

  it('reports a refused connection as a retryable transport failure', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const err = await run(`http://127.0.0.1:${port}/token`).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransportFailureError);
  });

  it('is bounded by the run timeout', async () => {
    await expect(run(`${base}/hang`, { timeoutMs: 100 })).rejects.toBeInstanceOf(
      TransportFailureError
    );
  });

  it('is cancelled by the caller signal', async () => {
    const controller = new AbortController();
    const pending = run(`${base}/hang`, { signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    await expect(pending).rejects.toBeInstanceOf(TransportFailureError);
  });

  it('lets the SSRF-guarded default dispatcher refuse a localhost token URL without allowLocalhost', async () => {
    await expect(run(`${base}/token`, { allowLocalhost: false })).rejects.toBeInstanceOf(
      CliRefusalError
    );
  });
});

describe('toProtocolAuth: unreadable secrets', () => {
  it('defaults an unreadable AWS secret key, NTLM / digest / WSSE password to empty text', () => {
    const unreadable = { kind: 'inline' };
    expect(
      toProtocolAuth({
        type: 'aws-signature',
        awsSignature: { accessKey: 'AK', secretKey: unreadable, region: 'r', service: 's' },
      } as unknown as AuthConfig)?.awsSignature?.secretKey
    ).toBe('');
    expect(
      toProtocolAuth({
        type: 'ntlm',
        ntlm: { username: 'u', password: unreadable },
      } as unknown as AuthConfig)?.ntlm?.password
    ).toBe('');
    expect(
      toProtocolAuth({
        type: 'digest',
        digest: { username: 'u', password: unreadable },
      } as unknown as AuthConfig)?.digest?.password
    ).toBe('');
    expect(
      toProtocolAuth({
        type: 'wsse',
        wsse: { username: 'u', password: unreadable },
      } as unknown as AuthConfig)?.wsse?.password
    ).toBe('');
  });
});

describe('the token transport input shapes (undici)', () => {
  let server: Server;
  let base: string;
  const hits: Array<{ method?: string; headers: Record<string, unknown>; body: string }> = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        hits.push({ method: req.method, headers: req.headers, body });
        res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': ['a=1', 'b=2'] });
        res.end('ok');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const transport = () =>
    oauth2TokenOptions({ timeoutMs: 2000, allowLocalhost: true }).fetch as typeof fetch;

  it('accepts a URL object and defaults to GET with no body, keeping repeated response headers', async () => {
    hits.length = 0;
    const res = await transport()(new URL(`${base}/u`));
    expect(await res.text()).toBe('ok');
    expect(hits[0]?.method).toBe('GET');
    expect(hits[0]?.body).toBe('');
    expect(res.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
  });

  it('accepts a string URL with init method / headers / body, and a Request object', async () => {
    hits.length = 0;
    const res = await transport()(`${base}/s`, {
      method: 'PUT',
      headers: [['x-test', 'yes']],
      body: 'payload',
    });
    expect(res.status).toBe(200);
    expect(hits[0]).toMatchObject({ method: 'PUT', body: 'payload' });
    expect(hits[0]?.headers['x-test']).toBe('yes');
    const viaRequest = await transport()(new Request(`${base}/r`));
    expect(viaRequest.status).toBe(200);
    expect(hits[1]?.method).toBe('GET');
  });

  it('rejects a body that is not a string', async () => {
    await expect(
      transport()(`${base}/b`, { method: 'POST', body: new Uint8Array([1, 2]) })
    ).rejects.toThrow('OAuth2 token request body must be a string');
  });
});

describe('resolveOAuth2Token: default transport', () => {
  it('builds the guarded run transport itself when no fetch is injected (client_credentials)', async () => {
    const err = await resolveOAuth2Token(
      oauth({ tokenUrl: 'https://token.nonexistent.invalid/token' }),
      {},
      { signal: AbortSignal.timeout(5000) }
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransportFailureError);
  });

  it('builds the guarded run transport itself when no fetch is injected (refresh)', async () => {
    const err = await resolveOAuth2Token(
      oauth({
        tokenUrl: 'https://token.nonexistent.invalid/token',
        accessToken: 'STALE',
        refreshToken: 'RT',
        expiresAt: 1,
      }),
      {},
      { signal: AbortSignal.timeout(5000), allowPrivateIps: false }
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransportFailureError);
  });
});
