import { buildAuthorizationUrl, type exchangeCodeForToken } from '@shared/auth/oauth2';
import type { HttpOAuthAttempt } from './http-oauth-attempts';
import { startLoopbackReceiver } from './mcp-oauth-loopback';

interface TrustedAuthority {
  issuer: string;
  authorizationUrl: string;
  tokenUrl: string;
  clientId: string;
  scope?: string;
}

interface DesktopPkceDependencies {
  openBrowser(url: string): Promise<void>;
  // Supplied only by main; must use a guarded, redirect-refusing transport.
  redeem: typeof exchangeCodeForToken;
  // Supplied only by main; never expose the response over IPC.
  // Preparation is cancellable and MUST NOT persist. The returned operation
  // publishes synchronously, once, after the explicit attempt commit point.
  prepareTokens: (
    tokens: Awaited<ReturnType<typeof exchangeCodeForToken>>,
    signal: AbortSignal
  ) => Promise<() => undefined>;
  timeoutMs?: number;
  listen?: typeof startLoopbackReceiver;
}

function trustedEndpoint(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('OAuth authority requires HTTPS endpoints without credentials or fragments');
  }
  return url;
}

function withinAttempt<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    if (signal.aborted) onAbort();
  });
}

/** Main-process prerequisite. Authority must come from trusted local configuration, not a collection. */
export async function authorizeDesktopHttp(
  authority: Readonly<TrustedAuthority>,
  deps: DesktopPkceDependencies,
  attempt: HttpOAuthAttempt
): Promise<void> {
  const issuerId = authority.issuer;
  const issuer = trustedEndpoint(issuerId);
  const authorizationUrl = trustedEndpoint(authority.authorizationUrl);
  const tokenUrl = trustedEndpoint(authority.tokenUrl);
  if (
    issuer.search ||
    authorizationUrl.origin !== issuer.origin ||
    tokenUrl.origin !== issuer.origin ||
    !authority.clientId.trim()
  ) {
    throw new Error('OAuth endpoints must belong to the configured authority');
  }
  const timeoutMs = deps.timeoutMs ?? 300_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) {
    throw new Error('Invalid OAuth attempt timeout');
  }
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  const signal = AbortSignal.any([attempt.signal, deadline.signal]);
  let listener: Awaited<ReturnType<typeof startLoopbackReceiver>> | undefined;
  try {
    signal.throwIfAborted();
    const pending = (deps.listen ?? startLoopbackReceiver)({ signal, timeoutMs });
    void pending.then(
      (opened) => {
        if (signal.aborted) opened.close();
      },
      () => {}
    );
    listener = await withinAttempt(pending, signal);
    signal.throwIfAborted();
    const config = {
      grantType: 'authorization_code' as const,
      authorizationUrl: authorizationUrl.href,
      tokenUrl: tokenUrl.href,
      clientId: authority.clientId,
      scope: authority.scope ?? '',
      redirectUri: listener.redirectUrl,
    };
    const { url, state, codeVerifier } = await withinAttempt(buildAuthorizationUrl(config), signal);
    signal.throwIfAborted();
    const callback = listener.waitForCallback(state);
    // Browser-launch failure may close the listener before the callback is awaited.
    void callback.catch(() => {});
    const [, params] = await withinAttempt(Promise.all([deps.openBrowser(url), callback]), signal);
    signal.throwIfAborted();
    const code = params.get('code');
    if (
      params.getAll('state').length !== 1 ||
      params.get('state') !== state ||
      params.getAll('code').length !== 1 ||
      !code ||
      params.getAll('iss').length !== 1 ||
      params.get('iss') !== issuerId
    ) {
      throw new Error('OAuth callback did not match the configured authority');
    }
    const tokens = await withinAttempt(
      deps.redeem(config, code, codeVerifier, {
        signal,
        maxResponseBytes: 64 * 1024,
      }),
      signal
    );
    signal.throwIfAborted();
    const publish = await withinAttempt(deps.prepareTokens(tokens, signal), signal);
    signal.throwIfAborted();
    attempt.beginCommit();
    publish();
  } catch {
    // Upstream diagnostics may contain codes, query parameters or token payloads.
    throw new Error(
      attempt.signal.aborted
        ? 'OAuth authorization cancelled'
        : deadline.signal.aborted
          ? 'OAuth authorization timed out'
          : 'OAuth authorization failed'
    );
  } finally {
    clearTimeout(timer);
    listener?.close();
  }
}
