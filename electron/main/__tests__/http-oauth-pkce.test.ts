import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { authorizeDesktopHttp as authorizeInMain } from '../security/http-oauth-pkce';
import { OAuthCallbackError, type startLoopbackReceiver } from '../security/mcp-oauth-loopback';

function authorizeDesktopHttp(
  authority: Parameters<typeof authorizeInMain>[0],
  deps: Parameters<typeof authorizeInMain>[1],
  signal: AbortSignal
) {
  return authorizeInMain(authority, deps, { signal, beginCommit: () => signal.throwIfAborted() });
}

const authority = {
  issuer: 'https://idp.example.test',
  authorizationUrl: 'https://idp.example.test/authorize',
  tokenUrl: 'https://idp.example.test/token',
  clientId: 'synthetic-client',
};

function harness(callback: string[][] = [['iss', authority.issuer]]) {
  let callbackState = '';
  let request: URL;
  const close = vi.fn();
  const listen = vi.fn(async (_options?: Parameters<typeof startLoopbackReceiver>[0]) => ({
    redirectUrl: 'http://127.0.0.1:12345/oauth/callback',
    port: 12345,
    waitForCallback(state: string) {
      callbackState = state;
      return Promise.resolve(
        new URLSearchParams([['state', state], ['code', 'synthetic-code'], ...callback])
      );
    },
    close,
  }));
  const openBrowser = vi.fn(async (url: string) => {
    request = new URL(url);
    expect(request.searchParams.get('state')).toBe(callbackState);
    expect(request.searchParams.get('code_challenge_method')).toBe('S256');
  });
  const tokenFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const verifier = new URLSearchParams(String(init?.body)).get('code_verifier') ?? '';
    expect(request.searchParams.get('code_challenge')).toBe(
      createHash('sha256').update(verifier).digest('base64url')
    );
    return Response.json({ access_token: 'synthetic-token', token_type: 'Bearer' });
  });
  const saveTokens = vi.fn(() => undefined);
  const prepareTokens = vi.fn(async (): Promise<() => undefined> => saveTokens);
  return { listen, openBrowser, tokenFetch, saveTokens, prepareTokens, close };
}

describe('desktop HTTP authorization prerequisite', () => {
  it('opens PKCE in the browser and keeps the exchange result in main', async () => {
    const deps = harness();
    await expect(
      authorizeDesktopHttp(authority, deps, new AbortController().signal)
    ).resolves.toBeUndefined();
    expect(deps.tokenFetch).toHaveBeenCalledTimes(1);
    expect(deps.tokenFetch.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' });
    expect(deps.listen.mock.calls[0]?.[0]?.successPage).toEqual({
      title: 'Authorization response received',
      body: 'Return to Restura to see whether sign-in completed.',
    });
    expect(deps.saveTokens).toHaveBeenCalledTimes(1);
    expect(deps.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a different issuer', false, [['iss', 'https://wrong.example.test']]],
    ['a different issuer', true, [['iss', 'https://wrong.example.test']]],
    ['an issuer with a trailing slash', false, [['iss', `${authority.issuer}/`]]],
    [
      'a repeated issuer',
      false,
      [
        ['iss', authority.issuer],
        ['iss', authority.issuer],
      ],
    ],
  ])('refuses %s when iss support is %s', async (_name, issSupported, callback) => {
    const deps = harness(callback);
    const rejected = authorizeDesktopHttp(
      { ...authority, authorizationResponseIssParameterSupported: issSupported },
      deps,
      new AbortController().signal
    );
    await expect(rejected).rejects.toMatchObject({ reason: 'issuer_mismatch' });
    expect(deps.tokenFetch).not.toHaveBeenCalled();
    expect(deps.saveTokens).not.toHaveBeenCalled();
    expect(deps.close).toHaveBeenCalled();
  });

  it('requires iss when the authority advertises RFC 9207 support', async () => {
    const deps = harness([]);
    await expect(
      authorizeDesktopHttp(
        { ...authority, authorizationResponseIssParameterSupported: true },
        deps,
        new AbortController().signal
      )
    ).rejects.toMatchObject({ reason: 'issuer_missing' });
    expect(deps.tokenFetch).not.toHaveBeenCalled();
    expect(deps.saveTokens).not.toHaveBeenCalled();
  });

  it.each([false, undefined])('allows a missing iss when support is %s', async (issSupported) => {
    const deps = harness([]);
    await expect(
      authorizeDesktopHttp(
        { ...authority, authorizationResponseIssParameterSupported: issSupported },
        deps,
        new AbortController().signal
      )
    ).resolves.toBeUndefined();
    expect(deps.saveTokens).toHaveBeenCalledTimes(1);
  });

  it('sends the trimmed client id in both the authorization and token requests', async () => {
    const deps = harness();
    await expect(
      authorizeDesktopHttp(
        { ...authority, clientId: '  synthetic-client\t' },
        deps,
        new AbortController().signal
      )
    ).resolves.toBeUndefined();
    const browserUrl = new URL(String(deps.openBrowser.mock.calls[0]?.[0]));
    expect(browserUrl.searchParams.get('client_id')).toBe('synthetic-client');
    const body = new URLSearchParams(String(deps.tokenFetch.mock.calls[0]?.[1]?.body));
    expect(body.get('client_id')).toBe('synthetic-client');
  });

  it.each([302, 307])('refuses a %s token redirect without persisting', async (status) => {
    const deps = harness();
    deps.tokenFetch.mockImplementationOnce(
      async () =>
        new Response('access_token=leaked', {
          status,
          headers: { location: 'https://elsewhere.example.test/token' },
        })
    );
    await expect(
      authorizeDesktopHttp(authority, deps, new AbortController().signal)
    ).rejects.toMatchObject({ reason: 'token_redirect_refused' });
    expect(deps.tokenFetch).toHaveBeenCalledTimes(1);
    expect(deps.saveTokens).not.toHaveBeenCalled();
  });

  it('reports a refused exchange without the provider diagnostics', async () => {
    const deps = harness();
    deps.tokenFetch.mockImplementationOnce(async () =>
      Response.json(
        { error: 'invalid_grant', error_description: 'code synthetic-code was used' },
        { status: 400 }
      )
    );
    const rejected = authorizeDesktopHttp(authority, deps, new AbortController().signal);
    await expect(rejected).rejects.toMatchObject({
      reason: 'token_exchange_failed',
      message: 'OAuth authorization failed: the token exchange was refused',
    });
  });

  it('reports a browser launch failure by its fixed reason', async () => {
    const deps = harness();
    deps.openBrowser.mockImplementationOnce(async () => {
      throw new Error('upstream detail with synthetic-code');
    });
    await expect(
      authorizeDesktopHttp(authority, deps, new AbortController().signal)
    ).rejects.toMatchObject({ reason: 'browser_failed' });
    expect(deps.tokenFetch).not.toHaveBeenCalled();
  });

  it('reports a token preparation failure by its fixed reason', async () => {
    const deps = harness();
    deps.prepareTokens.mockImplementationOnce(async () => {
      throw new Error('upstream detail with synthetic-token');
    });
    await expect(
      authorizeDesktopHttp(authority, deps, new AbortController().signal)
    ).rejects.toMatchObject({
      reason: 'token_preparation_failed',
      message: 'OAuth authorization failed: the tokens could not be prepared',
    });
    expect(deps.saveTokens).not.toHaveBeenCalled();
  });

  it('reports a denied authorization by its fixed reason', async () => {
    const deps = harness();
    deps.listen.mockImplementationOnce(async () => ({
      redirectUrl: 'http://127.0.0.1:12345/oauth/callback',
      port: 12345,
      waitForCallback: () =>
        Promise.reject(new OAuthCallbackError('Authorization was denied: access_denied')),
      close: deps.close,
    }));
    await expect(
      authorizeDesktopHttp(authority, deps, new AbortController().signal)
    ).rejects.toMatchObject({ reason: 'authorization_denied' });
    expect(deps.tokenFetch).not.toHaveBeenCalled();
  });

  it('does not open a browser for untrusted token destinations', async () => {
    const deps = harness();
    await expect(
      authorizeDesktopHttp(
        { ...authority, tokenUrl: 'https://wrong.example.test/token' },
        deps,
        new AbortController().signal
      )
    ).rejects.toThrow('configured authority');
    expect(deps.listen).not.toHaveBeenCalled();
    expect(deps.openBrowser).not.toHaveBeenCalled();
  });

  it('does not persist tokens if cancellation races the exchange', async () => {
    const deps = harness();
    const controller = new AbortController();
    deps.tokenFetch.mockImplementationOnce(async () => {
      controller.abort();
      return Response.json({ access_token: 'synthetic-token', token_type: 'Bearer' });
    });
    await expect(authorizeDesktopHttp(authority, deps, controller.signal)).rejects.toThrow(
      'cancelled'
    );
    expect(deps.saveTokens).not.toHaveBeenCalled();
    expect(deps.close).toHaveBeenCalled();
  });
});

it('uses the real receiver and shared token exchange with a synthetic provider', async () => {
  let challenge: string | null = null;
  let expectedRedirect: string | null = null;
  const tokenFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = new URLSearchParams(String(init?.body));
    expect(body.get('redirect_uri')).toBe(expectedRedirect);
    expect(body.get('code')).toBe('fixture-code');
    const verifier = body.get('code_verifier');
    expect(verifier).not.toBeNull();
    expect(
      createHash('sha256')
        .update(verifier ?? '')
        .digest('base64url')
    ).toBe(challenge);
    return Response.json({ access_token: 'fixture-token', token_type: 'Bearer' });
  });
  const saveTokens = vi.fn(() => undefined);
  const prepareTokens = vi.fn(async (): Promise<() => undefined> => saveTokens);
  await expect(
    authorizeDesktopHttp(
      authority,
      {
        async openBrowser(url) {
          const auth = new URL(url);
          challenge = auth.searchParams.get('code_challenge');
          expectedRedirect = auth.searchParams.get('redirect_uri');
          const callback = new URL(expectedRedirect ?? '');
          callback.searchParams.set('state', 'unrelated-state');
          callback.searchParams.set('code', 'fixture-code');
          callback.searchParams.set('iss', authority.issuer);
          const unrelated = await fetch(callback);
          expect(unrelated.status).toBe(400);
          await unrelated.text();
          callback.searchParams.set('state', auth.searchParams.get('state') ?? '');
          const valid = await fetch(callback);
          expect(valid.status).toBe(200);
          const page = await valid.text();
          expect(page).toContain('Authorization response received');
          expect(page).not.toContain('Signed in to the MCP server');
        },
        tokenFetch,
        prepareTokens,
      },
      new AbortController().signal
    )
  ).resolves.toBeUndefined();
  expect(tokenFetch).toHaveBeenCalledTimes(1);
  expect(saveTokens).toHaveBeenCalledTimes(1);
});

it('times out an exchange even if its implementation does not settle on abort', async () => {
  const deps = harness();
  let signal: AbortSignal | undefined;
  deps.tokenFetch.mockImplementationOnce((_url, init) => {
    signal = init?.signal ?? undefined;
    return new Promise(() => {});
  });
  await expect(
    authorizeDesktopHttp(authority, { ...deps, timeoutMs: 100 }, new AbortController().signal)
  ).rejects.toThrow('timed out');
  expect(signal?.aborted).toBe(true);
  expect(deps.saveTokens).not.toHaveBeenCalled();
  expect(deps.close).toHaveBeenCalled();
});

it('drops a prepared persistence operation if cancellation occurs before commit', async () => {
  const deps = harness();
  const controller = new AbortController();
  const entered = Promise.withResolvers<void>();
  const prepared = Promise.withResolvers<() => undefined>();
  deps.prepareTokens.mockImplementationOnce(() => {
    entered.resolve();
    return prepared.promise;
  });
  const pending = authorizeDesktopHttp(authority, deps, controller.signal);
  await entered.promise;
  controller.abort();
  await expect(pending).rejects.toThrow('cancelled');
  prepared.resolve(deps.saveTokens);
  await Promise.resolve();
  expect(deps.saveTokens).not.toHaveBeenCalled();
});
