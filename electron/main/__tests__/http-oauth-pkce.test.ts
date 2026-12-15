import { createHash } from 'node:crypto';
import { exchangeCodeForToken } from '@shared/auth/oauth2';
import { describe, expect, it, vi } from 'vitest';
import { authorizeDesktopHttp as authorizeInMain } from '../security/http-oauth-pkce';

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

function harness(callbackIssuer = authority.issuer) {
  let callbackState = '';
  let request: URL;
  const close = vi.fn();
  const listen = vi.fn(async () => ({
    redirectUrl: 'http://127.0.0.1:12345/oauth/callback',
    port: 12345,
    waitForCallback(state: string) {
      callbackState = state;
      return Promise.resolve(
        new URLSearchParams({
          state,
          iss: callbackIssuer,
          code: 'synthetic-code',
        })
      );
    },
    close,
  }));
  const openBrowser = vi.fn(async (url: string) => {
    request = new URL(url);
    expect(request.searchParams.get('state')).toBe(callbackState);
    expect(request.searchParams.get('code_challenge_method')).toBe('S256');
  });
  const redeem = vi.fn(
    async (_config, _code, verifier: string, _opts?: { signal?: AbortSignal }) => {
      expect(request.searchParams.get('code_challenge')).toBe(
        createHash('sha256').update(verifier).digest('base64url')
      );
      return { access_token: 'synthetic-token', token_type: 'Bearer' };
    }
  );
  const saveTokens = vi.fn(() => undefined);
  const prepareTokens = vi.fn(async (): Promise<() => undefined> => saveTokens);
  return { listen, openBrowser, redeem, saveTokens, prepareTokens, close };
}

describe('desktop HTTP authorization prerequisite', () => {
  it('opens PKCE in the browser and keeps the exchange result in main', async () => {
    const deps = harness();
    await expect(
      authorizeDesktopHttp(authority, deps, new AbortController().signal)
    ).resolves.toBeUndefined();
    expect(deps.redeem).toHaveBeenCalledTimes(1);
    expect(deps.saveTokens).toHaveBeenCalledTimes(1);
    expect(deps.close).toHaveBeenCalledTimes(1);
  });

  it('refuses a different callback issuer without exchange or persistence', async () => {
    const deps = harness('https://wrong.example.test');
    await expect(
      authorizeDesktopHttp(authority, deps, new AbortController().signal)
    ).rejects.toThrow('OAuth authorization failed');
    expect(deps.redeem).not.toHaveBeenCalled();
    expect(deps.saveTokens).not.toHaveBeenCalled();
    expect(deps.close).toHaveBeenCalled();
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
    deps.redeem.mockImplementationOnce(async () => {
      controller.abort();
      return { access_token: 'synthetic-token', token_type: 'Bearer' };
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
        redeem: (config, code, verifier, opts) =>
          exchangeCodeForToken(config, code, verifier, { ...opts, fetch: tokenFetch }),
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
  deps.redeem.mockImplementationOnce((_config, _code, _verifier, opts) => {
    signal = opts?.signal;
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
