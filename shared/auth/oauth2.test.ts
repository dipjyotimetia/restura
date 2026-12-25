import { describe, expect, it, vi } from 'vitest';
import { SECRET_HANDLE_PLACEHOLDER } from '../secrets/secret-ref';
import {
  exchangeCodeForToken,
  fetchClientCredentialsToken,
  fetchDeviceCode,
  fetchPasswordToken,
  fetchRefreshToken,
  OAuth2TokenError,
  pollForDeviceToken,
} from './oauth2';

const config = {
  grantType: 'client_credentials' as const,
  clientId: 'c',
  clientSecret: 's',
  tokenUrl: 'https://idp.example.com/token',
};

function respond(body: BodyInit | null, init: ResponseInit = {}) {
  return vi.fn(async () => new Response(body, { status: 200, ...init })) as unknown as typeof fetch;
}

function streamOf(totalBytes: number, chunk = 64 * 1024): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      const size = Math.min(chunk, totalBytes - sent);
      sent += size;
      controller.enqueue(new Uint8Array(size).fill(0x20));
    },
  });
}

describe('postToken response handling', () => {
  it('returns the token for a normal response with and without a size cap', async () => {
    const body = JSON.stringify({ access_token: 'abc', expires_in: 60 });
    await expect(
      fetchClientCredentialsToken(config, { fetch: respond(body) })
    ).resolves.toMatchObject({ access_token: 'abc' });
    await expect(
      fetchClientCredentialsToken(config, { fetch: respond(body), maxResponseBytes: 1024 })
    ).resolves.toMatchObject({ access_token: 'abc' });
  });

  it('coerces a numeric-string expires_in and keeps vendor extras', async () => {
    const body = JSON.stringify({ access_token: 'abc', expires_in: '3600', id_token: 'x' });
    await expect(fetchClientCredentialsToken(config, { fetch: respond(body) })).resolves.toEqual({
      access_token: 'abc',
      expires_in: 3600,
      id_token: 'x',
    });
  });

  it('drops a non-numeric expires_in instead of failing the token', async () => {
    const body = JSON.stringify({ access_token: 'abc', expires_in: 'soon' });
    const token = await fetchClientCredentialsToken(config, { fetch: respond(body) });
    expect(token.expires_in).toBeUndefined();
  });

  it('rejects a success response without an access_token', async () => {
    const error = await fetchClientCredentialsToken(config, {
      fetch: respond(JSON.stringify({ token_type: 'Bearer' })),
    }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(OAuth2TokenError);
    expect((error as OAuth2TokenError).errorCode).toBe('invalid_response');
    expect((error as OAuth2TokenError).message).toMatch(/access_token/);
  });

  it('aborts an oversized response announced by content-length', async () => {
    const error = await fetchClientCredentialsToken(config, {
      fetch: respond('x'.repeat(10), { headers: { 'content-length': String(2 * 1024 * 1024) } }),
      maxResponseBytes: 1024 * 1024,
    }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(OAuth2TokenError);
    expect((error as OAuth2TokenError).errorCode).toBe('response_too_large');
  });

  it('aborts a streamed response once it passes the cap', async () => {
    const stream = streamOf(4 * 1024 * 1024);
    const cancel = vi.spyOn(stream, 'getReader');
    await expect(
      fetchClientCredentialsToken(config, {
        fetch: respond(stream),
        maxResponseBytes: 1024 * 1024,
      })
    ).rejects.toThrow('Token response exceeded the size limit');
    expect(cancel).toHaveBeenCalled();
  });

  it('rejects null, array and primitive JSON bodies with a clear error', async () => {
    for (const body of ['null', '[]', '"token"', '42']) {
      for (const maxResponseBytes of [undefined, 1024]) {
        const error = await fetchClientCredentialsToken(config, {
          fetch: respond(body),
          ...(maxResponseBytes ? { maxResponseBytes } : {}),
        }).catch((err: unknown) => err);
        expect(error).toBeInstanceOf(OAuth2TokenError);
        expect((error as OAuth2TokenError).errorCode).toBe('invalid_response');
      }
    }
  });

  it('reports non-JSON bodies when capped', async () => {
    await expect(
      fetchClientCredentialsToken(config, {
        fetch: respond('<html>gateway</html>', { status: 502 }),
        maxResponseBytes: 1024,
      })
    ).rejects.toThrow('Token endpoint answered 502');
  });

  it('still surfaces RFC 6749 error bodies', async () => {
    await expect(
      fetchClientCredentialsToken(config, {
        fetch: respond(JSON.stringify({ error: 'invalid_client', error_description: 'nope' }), {
          status: 401,
        }),
        maxResponseBytes: 1024,
      })
    ).rejects.toThrow('nope');
  });
});

describe('masked secret placeholder never reaches a token endpoint', () => {
  const ok = () => respond(JSON.stringify({ access_token: 'at' }));

  it('refuses a masked client secret before sending', async () => {
    const fetch = ok();
    const error = await fetchClientCredentialsToken(
      { ...config, clientSecret: SECRET_HANDLE_PLACEHOLDER },
      { fetch }
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(OAuth2TokenError);
    expect((error as OAuth2TokenError).errorCode).toBe('secret_unavailable');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses a masked refresh token before sending', async () => {
    const fetch = ok();
    await expect(
      fetchRefreshToken({
        clientId: 'c',
        tokenUrl: config.tokenUrl,
        refreshToken: SECRET_HANDLE_PLACEHOLDER,
        fetch,
      })
    ).rejects.toMatchObject({ errorCode: 'secret_unavailable' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses a masked password before sending', async () => {
    const fetch = ok();
    await expect(
      fetchPasswordToken(
        { ...config, grantType: 'password', username: 'u', password: SECRET_HANDLE_PLACEHOLDER },
        { fetch }
      )
    ).rejects.toMatchObject({ errorCode: 'secret_unavailable' });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('injected token transport', () => {
  it('sends every grant through the injected fetch, not the global one', async () => {
    const globalFetch = vi.fn();
    vi.stubGlobal('fetch', globalFetch);
    try {
      const fetch = respond(JSON.stringify({ access_token: 'at' }));
      await fetchPasswordToken(
        { ...config, grantType: 'password', username: 'u', password: 'p' },
        { fetch }
      );
      await exchangeCodeForToken({ ...config, redirectUri: 'https://app/cb' }, 'code', 'v', {
        fetch,
      });
      await fetchRefreshToken({
        clientId: 'c',
        tokenUrl: config.tokenUrl,
        refreshToken: 'r',
        fetch,
      });
      const deviceFetch = respond(
        JSON.stringify({ device_code: 'd', user_code: 'u', verification_uri: 'v', expires_in: 5 })
      );
      await fetchDeviceCode(
        { ...config, grantType: 'device_code', deviceAuthorizationUrl: 'https://idp/device' },
        { fetch: deviceFetch }
      );
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(deviceFetch).toHaveBeenCalledTimes(1);
      expect(globalFetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('device code client authentication', () => {
  it('never sends the placeholder of a secret that cannot be read', async () => {
    const fetch = respond('{}');
    await expect(
      fetchDeviceCode({ ...device, clientSecret: SECRET_HANDLE_PLACEHOLDER }, { fetch })
    ).rejects.toMatchObject({ errorCode: 'secret_unavailable' });
    expect(fetch).not.toHaveBeenCalled();
  });

  const device = {
    ...config,
    grantType: 'device_code' as const,
    deviceAuthorizationUrl: 'https://idp/device',
  };
  const sent = (fetch: typeof globalThis.fetch) =>
    vi
      .mocked(fetch)
      .mock.calls.map(([, init]) => Object.fromEntries(new URLSearchParams(init?.body as string)));

  it.each([
    ['confidential', device, 's'],
    ['public', { ...device, clientSecret: undefined }, undefined],
  ])('a %s client', async (_kind, client, secret) => {
    const deviceFetch = respond('{}');
    await fetchDeviceCode(client as typeof device, { fetch: deviceFetch });
    expect(sent(deviceFetch)[0]?.client_secret).toBe(secret);

    const fetch = respond(JSON.stringify({ access_token: 'at' }));
    await pollForDeviceToken(client as typeof device, 'dc', 0, 1, { fetch });
    expect(sent(fetch)[0]).toMatchObject({ client_id: 'c', device_code: 'dc' });
    expect(sent(fetch)[0]?.client_secret).toBe(secret);
  });
});

describe('client authentication with Basic (RFC 6749 section 2.3.1)', () => {
  const basic = {
    ...config,
    clientId: 'my app:1',
    clientSecret: 'p@ss w+rd é',
    clientAuthentication: 'basic' as const,
    username: 'u',
    password: 'p',
    redirectUri: 'https://app/cb',
    refreshToken: 'rt',
    deviceAuthorizationUrl: 'https://idp/device',
  };
  const header = `Basic ${btoa('my+app%3A1:p%40ss+w%2Brd+%C3%A9')}`;
  type Options = { fetch: typeof fetch };

  it.each<[string, (options: Options) => Promise<unknown>]>([
    ['client credentials', (o) => fetchClientCredentialsToken(basic, o)],
    ['password', (o) => fetchPasswordToken({ ...basic, grantType: 'password' }, o)],
    [
      'authorization code',
      (o) => exchangeCodeForToken({ ...basic, grantType: 'authorization_code' }, 'c', 'v', o),
    ],
    ['refresh', (o) => fetchRefreshToken({ ...basic, ...o })],
    ['device code', (o) => fetchDeviceCode({ ...basic, grantType: 'device_code' }, o)],
    [
      'device token',
      (o) => pollForDeviceToken({ ...basic, grantType: 'device_code' }, 'd', 0, 1, o),
    ],
  ])('puts the form-encoded id and secret in the header alone: %s', async (_grant, run) => {
    const fetch = respond(JSON.stringify({ access_token: 'at', expires_in: 1 }));
    await run({ fetch });
    const init = vi.mocked(fetch).mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('authorization')).toBe(header);
    const form = new URLSearchParams(init?.body as string);
    expect(form.has('client_id') || form.has('client_secret')).toBe(false);
  });
});

describe('answers that are not the JSON of RFC 6749', () => {
  const token = (fetch: typeof globalThis.fetch) => fetchClientCredentialsToken(config, { fetch });

  it('reads a form-encoded token or error, as GitHub sends', async () => {
    await expect(
      token(respond('access_token=gho_1&scope=repo&token_type=bearer'))
    ).resolves.toEqual({ access_token: 'gho_1', scope: 'repo', token_type: 'bearer' });
    await expect(
      token(respond('error=bad_verification_code&error_description=Too+old'))
    ).rejects.toThrow('Too old');
  });

  it.each([
    [503, '<html>down</html>', 'Token endpoint answered 503'],
    [307, '', 'Token endpoint answered 307'],
    [200, 'just=words', 'Token endpoint returned a non-JSON response (200)'],
  ])('names the status %i of anything else', async (status, body, message) => {
    await expect(token(respond(body, { status }))).rejects.toThrow(message);
  });
});

describe('the device flow in plain words', () => {
  const device = {
    ...config,
    grantType: 'device_code' as const,
    deviceAuthorizationUrl: 'https://idp/device',
  };

  it.each([
    ['access_denied', 'The sign-in was refused.'],
    ['expired_token', /The code expired/],
  ])('explains %s', async (error, message) => {
    const fetch = respond(JSON.stringify({ error }), { status: 400 });
    await expect(pollForDeviceToken(device, 'd', 0, 1, { fetch })).rejects.toThrow(message);
  });

  it('reads the numbers of a form-encoded code', async () => {
    const fetch = respond(
      'device_code=d&user_code=U-1&verification_uri=v&expires_in=900&interval=5'
    );
    await expect(fetchDeviceCode(device, { fetch })).resolves.toMatchObject({
      user_code: 'U-1',
      expires_in: 900,
      interval: 5,
    });
  });
});
