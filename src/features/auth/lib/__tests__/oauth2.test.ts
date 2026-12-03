import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  authorizeWithPopup,
  buildAuthorizationUrl,
  exchangeCodeForToken,
  fetchClientCredentialsToken,
  fetchRefreshToken,
  OAuth2TokenError,
  tokenExpiresAt,
} from '../oauth2';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const mockTokenResponse = {
  access_token: 'next-token',
  token_type: 'Bearer',
  expires_in: 3600,
  refresh_token: 'refresh-next',
};

const baseConfig = {
  grantType: 'authorization_code' as const,
  clientId: 'client',
  authorizationUrl: 'https://auth.example/authorize',
  tokenUrl: 'https://auth.example/token',
  redirectUri: 'https://app.example/callback',
  scope: 'read write',
};

describe('authorizeWithPopup', () => {
  it('returns null when the browser blocks the popup', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);

    await expect(authorizeWithPopup('https://auth.example', 'expected')).resolves.toBeNull();
  });

  it('returns the authorization code and closes a matching popup', async () => {
    vi.useFakeTimers();
    const close = vi.fn();
    vi.spyOn(window, 'open').mockReturnValue({
      closed: false,
      close,
      location: { href: 'https://app.example/callback?code=code-1&state=expected' },
    } as unknown as Window);

    const result = authorizeWithPopup('https://auth.example', 'expected');
    await vi.advanceTimersByTimeAsync(500);

    await expect(result).resolves.toEqual({ code: 'code-1' });
    expect(close).toHaveBeenCalledOnce();
  });

  it('returns null when the user closes the popup', async () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'open').mockReturnValue({ closed: true } as Window);

    const result = authorizeWithPopup('https://auth.example', 'expected');
    await vi.advanceTimersByTimeAsync(500);

    await expect(result).resolves.toBeNull();
  });

  const popupAt = (href: string) => {
    const close = vi.fn();
    vi.spyOn(window, 'open').mockReturnValue({
      closed: false,
      close,
      location: { href },
    } as unknown as Window);
    return close;
  };

  it('rejects with a state mismatch instead of polling until the timeout', async () => {
    vi.useFakeTimers();
    const close = popupAt('https://app.example/callback?code=code-1&state=forged');

    const result = authorizeWithPopup('https://auth.example', 'expected');
    const assertion = expect(result).rejects.toThrow(/state mismatch/);
    await vi.advanceTimersByTimeAsync(500);

    await assertion;
    expect(close).toHaveBeenCalledOnce();
  });

  it('rejects with the IdP error when the redirect carries error=', async () => {
    vi.useFakeTimers();
    popupAt(
      'https://app.example/callback?error=access_denied&error_description=nope&state=expected'
    );

    const result = authorizeWithPopup('https://auth.example', 'expected');
    const assertion = expect(result).rejects.toThrow(/access_denied.*nope/);
    await vi.advanceTimersByTimeAsync(500);

    await assertion;
  });

  it('reads the code from a hash-routed callback', async () => {
    vi.useFakeTimers();
    popupAt('https://app.example/#/callback?code=code-2&state=expected');

    const result = authorizeWithPopup('https://auth.example', 'expected');
    await vi.advanceTimersByTimeAsync(500);

    await expect(result).resolves.toEqual({ code: 'code-2' });
  });

  it('reads the code from a fragment response', async () => {
    vi.useFakeTimers();
    popupAt('https://app.example/callback#code=code-3&state=expected');

    const result = authorizeWithPopup('https://auth.example', 'expected');
    await vi.advanceTimersByTimeAsync(500);

    await expect(result).resolves.toEqual({ code: 'code-3' });
  });

  it('tolerates cross-origin access and times out safely', async () => {
    vi.useFakeTimers();
    const close = vi.fn();
    const popup = { closed: false, close } as {
      closed: boolean;
      close: () => void;
      location?: Location;
    };
    Object.defineProperty(popup, 'location', {
      get: () => {
        throw new DOMException('Blocked by same-origin policy', 'SecurityError');
      },
    });
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);

    const result = authorizeWithPopup('https://auth.example', 'expected', 400);
    await vi.advanceTimersByTimeAsync(500);

    await expect(result).resolves.toBeNull();
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('buildAuthorizationUrl', () => {
  it('keeps a query the authorization URL already has', async () => {
    const result = await buildAuthorizationUrl({
      ...baseConfig,
      authorizationUrl: 'https://b2c.example/oauth2/authorize?p=B2C_1_signin',
    });

    const url = new URL(result.url);
    expect(url.searchParams.get('p')).toBe('B2C_1_signin');
    expect(url.searchParams.get('client_id')).toBe('client');
    expect(result.url.match(/\?/g)).toHaveLength(1);
  });

  it('builds authorization URL with PKCE challenge and state', async () => {
    const result = await buildAuthorizationUrl(baseConfig);

    const url = new URL(result.url);
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('client');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('redirect_uri')).toBe('https://app.example/callback');
    expect(url.searchParams.get('state')).toBe(result.state);
    expect(result.codeVerifier.length).toBeGreaterThan(30);
  });

  it('throws when authorizationUrl is missing', async () => {
    await expect(
      buildAuthorizationUrl({ ...baseConfig, authorizationUrl: undefined })
    ).rejects.toThrow('Authorization URL is required');
  });

  it('throws when redirectUri is missing', async () => {
    await expect(buildAuthorizationUrl({ ...baseConfig, redirectUri: undefined })).rejects.toThrow(
      'Redirect URI is required'
    );
  });

  it('includes scope when provided', async () => {
    const result = await buildAuthorizationUrl({ ...baseConfig, scope: 'openid profile' });
    const url = new URL(result.url);
    expect(url.searchParams.get('scope')).toBe('openid profile');
  });

  it('omits scope when it is not configured', async () => {
    const result = await buildAuthorizationUrl({ ...baseConfig, scope: undefined });

    expect(new URL(result.url).searchParams.has('scope')).toBe(false);
  });
});

describe('exchangeCodeForToken', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify(mockTokenResponse), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
      )
    );
  });

  it('sends code_verifier in exchange request', async () => {
    await exchangeCodeForToken(baseConfig, 'auth-code', 'my-verifier');

    const body = String((fetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body);
    expect(body).toContain('grant_type=authorization_code');
    expect(body).toContain('code=auth-code');
    expect(body).toContain('code_verifier=my-verifier');
  });

  it('includes the optional client secret in the exchange', async () => {
    await exchangeCodeForToken({ ...baseConfig, clientSecret: 'secret' }, 'code', 'verifier');

    const body = String((fetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body);
    expect(body).toContain('client_secret=secret');
  });

  it('throws when redirectUri is missing', async () => {
    await expect(
      exchangeCodeForToken({ ...baseConfig, redirectUri: undefined }, 'code', 'verifier')
    ).rejects.toThrow('Redirect URI is required');
  });
});

describe('fetchRefreshToken', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify(mockTokenResponse), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
      )
    );
  });

  it('sends grant_type=refresh_token', async () => {
    await fetchRefreshToken({
      clientId: 'client',
      tokenUrl: 'https://auth.example/token',
      refreshToken: 'refresh-old',
    });

    const body = String((fetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body);
    expect(body).toContain('grant_type=refresh_token');
    expect(body).toContain('refresh_token=refresh-old');
    expect(body).toContain('client_id=client');
  });

  it('includes client_secret when provided', async () => {
    await fetchRefreshToken({
      clientId: 'client',
      tokenUrl: 'https://auth.example/token',
      refreshToken: 'refresh-old',
      clientSecret: 'secret',
    });

    const body = String((fetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body);
    expect(body).toContain('client_secret=secret');
  });

  it('includes scope and forwards an abort signal', async () => {
    const signal = new AbortController().signal;
    await fetchRefreshToken(
      {
        clientId: 'client',
        tokenUrl: 'https://auth.example/token',
        refreshToken: 'refresh-old',
        scope: 'read write',
      },
      signal
    );

    const init = (fetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[1];
    expect(String(init?.body)).toContain('scope=read+write');
    expect(init?.signal).toBe(signal);
  });

  it('returns token response on success', async () => {
    const result = await fetchRefreshToken({
      clientId: 'client',
      tokenUrl: 'https://auth.example/token',
      refreshToken: 'refresh-old',
    });

    expect(result.access_token).toBe('next-token');
    expect(result.refresh_token).toBe('refresh-next');
  });
});

describe('fetchClientCredentialsToken', () => {
  it('throws OAuth2TokenError on error response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: 'invalid_client', error_description: 'Bad credentials' }),
            { status: 401, headers: { 'content-type': 'application/json' } }
          )
      )
    );

    await expect(
      fetchClientCredentialsToken({
        grantType: 'client_credentials',
        clientId: 'bad-client',
        tokenUrl: 'https://auth.example/token',
      })
    ).rejects.toThrow(OAuth2TokenError);
  });

  it('uses safe fallbacks for a malformed token error response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } })
      )
    );

    await expect(
      fetchClientCredentialsToken({
        grantType: 'client_credentials',
        clientId: 'client',
        tokenUrl: 'https://auth.example/token',
      })
    ).rejects.toMatchObject({
      errorCode: 'unknown_error',
      message: 'Token request failed: 503',
    });
  });

  it('rejects an OAuth error body even when the HTTP status is successful', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: 'invalid_scope' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
      )
    );

    await expect(
      fetchClientCredentialsToken({
        grantType: 'client_credentials',
        clientId: 'client',
        tokenUrl: 'https://auth.example/token',
      })
    ).rejects.toMatchObject({ errorCode: 'invalid_scope' });
  });

  it('uses an injected fetch implementation when supplied by a secure caller', async () => {
    const secureFetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify(mockTokenResponse), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    );

    await fetchClientCredentialsToken(
      {
        grantType: 'client_credentials',
        clientId: 'client',
        tokenUrl: 'https://auth.example/token',
      },
      { fetch: secureFetch }
    );

    expect(secureFetch).toHaveBeenCalledWith(
      'https://auth.example/token',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('includes optional client credentials fields and forwards an abort signal', async () => {
    const signal = new AbortController().signal;
    const secureFetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify(mockTokenResponse), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    );

    await fetchClientCredentialsToken(
      {
        grantType: 'client_credentials',
        clientId: 'client',
        clientSecret: 'secret',
        scope: 'read write',
        tokenUrl: 'https://auth.example/token',
      },
      { fetch: secureFetch, signal }
    );

    const init = secureFetch.mock.calls[0]?.[1];
    expect(String(init?.body)).toContain('client_secret=secret');
    expect(String(init?.body)).toContain('scope=read+write');
    expect(init?.signal).toBe(signal);
  });
});

describe('fetchPasswordToken', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify(mockTokenResponse), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
      )
    );
  });

  it('throws when username is missing', async () => {
    const { fetchPasswordToken } = await import('../oauth2');
    await expect(
      fetchPasswordToken({
        grantType: 'password',
        clientId: 'client',
        tokenUrl: 'https://auth.example/token',
        username: '',
        password: 'pass',
      })
    ).rejects.toThrow('Username and password are required');
  });

  it('sends grant_type=password with credentials', async () => {
    const { fetchPasswordToken } = await import('../oauth2');
    await fetchPasswordToken({
      grantType: 'password',
      clientId: 'client',
      tokenUrl: 'https://auth.example/token',
      username: 'user',
      password: 'pass',
    });

    const body = String((fetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body);
    expect(body).toContain('grant_type=password');
    expect(body).toContain('username=user');
    expect(body).toContain('password=pass');
  });

  it('includes optional password-grant client secret and scope', async () => {
    const { fetchPasswordToken } = await import('../oauth2');
    await fetchPasswordToken({
      grantType: 'password',
      clientId: 'client',
      clientSecret: 'secret',
      scope: 'read write',
      tokenUrl: 'https://auth.example/token',
      username: 'user',
      password: 'pass',
    });

    const body = String((fetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body);
    expect(body).toContain('client_secret=secret');
    expect(body).toContain('scope=read+write');
  });
});

describe('fetchDeviceCode', () => {
  it('throws when deviceAuthorizationUrl is missing', async () => {
    const { fetchDeviceCode } = await import('../oauth2');
    await expect(
      fetchDeviceCode({
        grantType: 'device_code',
        clientId: 'client',
        tokenUrl: 'https://auth.example/token',
      })
    ).rejects.toThrow('Device Authorization URL is required');
  });

  it('sends device code request', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              device_code: 'device-abc',
              user_code: 'ABCD-1234',
              verification_uri: 'https://device.example/activate',
              expires_in: 300,
              interval: 5,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      )
    );

    const { fetchDeviceCode } = await import('../oauth2');
    const result = await fetchDeviceCode({
      grantType: 'device_code',
      clientId: 'client',
      tokenUrl: 'https://auth.example/token',
      deviceAuthorizationUrl: 'https://auth.example/device_authorization',
    });

    expect(result.device_code).toBe('device-abc');
    expect(result.user_code).toBe('ABCD-1234');
  });

  it('includes scope in the device authorization request', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              device_code: 'device-abc',
              user_code: 'ABCD-1234',
              verification_uri: 'https://device.example/activate',
              expires_in: 300,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      )
    );

    const { fetchDeviceCode } = await import('../oauth2');
    await fetchDeviceCode({
      grantType: 'device_code',
      clientId: 'client',
      scope: 'read write',
      tokenUrl: 'https://auth.example/token',
      deviceAuthorizationUrl: 'https://auth.example/device_authorization',
    });

    const body = String((fetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]?.body);
    expect(body).toContain('scope=read+write');
  });

  it('throws on non-ok response from device endpoint', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('{}', { status: 400, headers: { 'content-type': 'application/json' } })
      )
    );

    const { fetchDeviceCode } = await import('../oauth2');
    await expect(
      fetchDeviceCode({
        grantType: 'device_code',
        clientId: 'client',
        tokenUrl: 'https://auth.example/token',
        deviceAuthorizationUrl: 'https://auth.example/device_authorization',
      })
    ).rejects.toThrow('Device code request failed');
  });
});

describe('pollForDeviceToken', () => {
  it('throws timed out when max attempts reached with 0s interval', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: 'authorization_pending' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          })
      )
    );

    const { pollForDeviceToken } = await import('../oauth2');
    await expect(
      pollForDeviceToken(
        { grantType: 'device_code', clientId: 'client', tokenUrl: 'https://auth.example/token' },
        'device-code-abc',
        0, // 0 second interval avoids slow real timers
        1 // only 1 attempt
      )
    ).rejects.toThrow('timed out');
  });

  it('terminates on non-pending errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: 'access_denied' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          })
      )
    );

    const { pollForDeviceToken } = await import('../oauth2');
    await expect(
      pollForDeviceToken(
        { grantType: 'device_code', clientId: 'client', tokenUrl: 'https://auth.example/token' },
        'device-code-abc',
        0,
        3
      )
    ).rejects.toThrow();
  });
});

describe('pollForDeviceToken timing (RFC 8628 §3.5)', () => {
  it('adds 5 seconds to the interval after slow_down, for every later poll', async () => {
    vi.useFakeTimers();
    try {
      const replies = [{ error: 'slow_down' }, { error: 'authorization_pending' }];
      const fetchMock = vi.fn(async () => {
        const next = replies.shift();
        return next
          ? new Response(JSON.stringify(next), {
              status: 400,
              headers: { 'content-type': 'application/json' },
            })
          : new Response(JSON.stringify({ access_token: 'tok', token_type: 'Bearer' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
      });
      const { pollForDeviceToken } = await import('../oauth2');
      const result = pollForDeviceToken(
        { grantType: 'device_code', clientId: 'client', tokenUrl: 'https://auth.example/token' },
        'device-code-abc',
        1,
        10,
        { fetch: fetchMock as unknown as typeof fetch }
      );
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchMock).toHaveBeenCalledTimes(1); // -> slow_down
      // The next poll waits 1 + 5 = 6s, not 1s.
      await vi.advanceTimersByTimeAsync(5000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchMock).toHaveBeenCalledTimes(2); // -> authorization_pending
      await vi.advanceTimersByTimeAsync(6000);
      await expect(result).resolves.toMatchObject({ access_token: 'tok' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('never polls with a signal that is already aborted', async () => {
    const fetchMock = vi.fn();
    const { pollForDeviceToken } = await import('../oauth2');
    await expect(
      pollForDeviceToken(
        { grantType: 'device_code', clientId: 'client', tokenUrl: 'https://auth.example/token' },
        'device-code-abc',
        5,
        10,
        {
          fetch: fetchMock as unknown as typeof fetch,
          signal: AbortSignal.abort(new Error('gone')),
        }
      )
    ).rejects.toThrow('gone');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops waiting as soon as the signal aborts', async () => {
    const fetchMock = vi.fn();
    const controller = new AbortController();
    const { pollForDeviceToken } = await import('../oauth2');
    const result = pollForDeviceToken(
      { grantType: 'device_code', clientId: 'client', tokenUrl: 'https://auth.example/token' },
      'device-code-abc',
      60,
      10,
      { fetch: fetchMock as unknown as typeof fetch, signal: controller.signal }
    );
    controller.abort(new Error('cancelled by user'));
    await expect(result).rejects.toThrow('cancelled by user');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('tokenExpiresAt', () => {
  it('computes expiry timestamp from now + seconds', () => {
    const now = 1_000_000;
    expect(tokenExpiresAt(now, 3600)).toBe(now + 3_600_000);
  });

  it('returns undefined when expiresInSeconds is falsy', () => {
    expect(tokenExpiresAt(Date.now(), undefined)).toBeUndefined();
    expect(tokenExpiresAt(Date.now(), 0)).toBeUndefined();
  });
});
