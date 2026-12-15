import { buildAuthorizationUrl, exchangeCodeForToken } from '@shared/auth/oauth2';
import type { HttpOAuthAttempt } from './http-oauth-attempts';
import { OAuthCallbackError, startLoopbackReceiver } from './mcp-oauth-loopback';

interface TrustedAuthority {
  issuer: string;
  authorizationUrl: string;
  tokenUrl: string;
  clientId: string;
  scope?: string;
  /**
   * RFC 9207 `authorization_response_iss_parameter_supported`, from trusted local
   * configuration or the issuer's own metadata. When true, every authorization
   * response must carry `iss`. A present `iss` must always equal `issuer`.
   */
  authorizationResponseIssParameterSupported?: boolean;
}

interface DesktopPkceDependencies {
  openBrowser(url: string): Promise<void>;
  // Supplied only by main: a DNS-pinned, policy-guarded transport for the token
  // endpoint. Redirects are refused here whatever the transport does.
  tokenFetch: typeof globalThis.fetch;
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

/** Fixed, non-secret reasons. Upstream errors may carry codes, verifiers or tokens. */
export type DesktopOAuthFailure =
  | 'invalid_authority'
  | 'invalid_timeout'
  | 'cancelled'
  | 'timed_out'
  | 'listener_failed'
  | 'browser_failed'
  | 'authorization_denied'
  | 'callback_failed'
  | 'callback_mismatch'
  | 'issuer_missing'
  | 'issuer_mismatch'
  | 'token_redirect_refused'
  | 'token_exchange_failed'
  | 'token_preparation_failed'
  | 'token_publish_failed';

const FAILURE_MESSAGES: Record<DesktopOAuthFailure, string> = {
  invalid_authority: 'OAuth endpoints must belong to the configured authority',
  invalid_timeout: 'Invalid OAuth attempt timeout',
  cancelled: 'OAuth authorization cancelled',
  timed_out: 'OAuth authorization timed out',
  listener_failed: 'OAuth authorization failed: the loopback listener could not start',
  browser_failed: 'OAuth authorization failed: the system browser could not be opened',
  authorization_denied: 'OAuth authorization failed: the authority denied the request',
  callback_failed: 'OAuth authorization failed: no usable authorization response',
  callback_mismatch: 'OAuth authorization failed: the authorization response was malformed',
  issuer_missing: 'OAuth authorization failed: the authorization response named no issuer',
  issuer_mismatch: 'OAuth authorization failed: the response issuer did not match the authority',
  token_redirect_refused: 'OAuth authorization failed: the token endpoint redirected',
  token_exchange_failed: 'OAuth authorization failed: the token exchange was refused',
  token_preparation_failed: 'OAuth authorization failed: the tokens could not be prepared',
  token_publish_failed: 'OAuth authorization failed: the tokens could not be saved',
};

export class DesktopOAuthError extends Error {
  readonly reason: DesktopOAuthFailure;

  constructor(reason: DesktopOAuthFailure) {
    super(FAILURE_MESSAGES[reason]);
    this.name = 'DesktopOAuthError';
    this.reason = reason;
  }
}

// The callback page reports receipt only: sign-in completes after exchange and persistence.
const RECEIPT_PAGE = {
  title: 'Authorization response received',
  body: 'Return to Restura to see whether sign-in completed.',
} as const;

function trustedEndpoint(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new DesktopOAuthError('invalid_authority');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new DesktopOAuthError('invalid_authority');
  }
  return url;
}

function refuseRedirects(transport: typeof globalThis.fetch): typeof globalThis.fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await transport(input, { ...init, redirect: 'manual' });
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => undefined);
      throw new DesktopOAuthError('token_redirect_refused');
    }
    return response;
  }) as typeof globalThis.fetch;
}

function withinAttempt<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    if (signal.aborted) onAbort();
  });
}

function failAs<T>(promise: Promise<T>, reason: DesktopOAuthFailure): Promise<T> {
  return promise.catch((err: unknown) => {
    throw err instanceof DesktopOAuthError ? err : new DesktopOAuthError(reason);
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
  const clientId = authority.clientId.trim();
  const issRequired = authority.authorizationResponseIssParameterSupported ?? false;
  if (
    issuer.search ||
    authorizationUrl.origin !== issuer.origin ||
    tokenUrl.origin !== issuer.origin ||
    !clientId ||
    typeof issRequired !== 'boolean'
  ) {
    throw new DesktopOAuthError('invalid_authority');
  }
  const timeoutMs = deps.timeoutMs ?? 300_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) {
    throw new DesktopOAuthError('invalid_timeout');
  }
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  const signal = AbortSignal.any([attempt.signal, deadline.signal]);
  let listener: Awaited<ReturnType<typeof startLoopbackReceiver>> | undefined;
  let stage: DesktopOAuthFailure = 'listener_failed';
  try {
    signal.throwIfAborted();
    const pending = (deps.listen ?? startLoopbackReceiver)({
      signal,
      timeoutMs,
      successPage: RECEIPT_PAGE,
    });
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
      clientId,
      scope: authority.scope ?? '',
      redirectUri: listener.redirectUrl,
    };
    stage = 'invalid_authority';
    const { url, state, codeVerifier } = await withinAttempt(buildAuthorizationUrl(config), signal);
    signal.throwIfAborted();
    const callback = listener.waitForCallback(state).catch((err: unknown) => {
      const denied =
        err instanceof OAuthCallbackError && err.message.startsWith('Authorization was denied');
      throw new DesktopOAuthError(denied ? 'authorization_denied' : 'callback_failed');
    });
    // Browser-launch failure may close the listener before the callback is awaited.
    void callback.catch(() => {});
    const [, params] = await withinAttempt(
      Promise.all([failAs(deps.openBrowser(url), 'browser_failed'), callback]),
      signal
    );
    signal.throwIfAborted();
    const code = params.get('code');
    if (
      params.getAll('state').length !== 1 ||
      params.get('state') !== state ||
      params.getAll('code').length !== 1 ||
      !code
    ) {
      throw new DesktopOAuthError('callback_mismatch');
    }
    // RFC 9207: exact string match against the configured issuer, never one from the response.
    const issuers = params.getAll('iss');
    if (issuers.length > 1 || (issuers.length === 1 && issuers[0] !== issuerId)) {
      throw new DesktopOAuthError('issuer_mismatch');
    }
    if (issuers.length === 0 && issRequired) throw new DesktopOAuthError('issuer_missing');
    stage = 'token_exchange_failed';
    const tokens = await withinAttempt(
      exchangeCodeForToken(config, code, codeVerifier, {
        fetch: refuseRedirects(deps.tokenFetch),
        signal,
        maxResponseBytes: 64 * 1024,
      }),
      signal
    );
    signal.throwIfAborted();
    stage = 'token_preparation_failed';
    const publish = await withinAttempt(deps.prepareTokens(tokens, signal), signal);
    signal.throwIfAborted();
    attempt.beginCommit();
    stage = 'token_publish_failed';
    publish();
  } catch (err) {
    // Only fixed reasons leave this function; upstream diagnostics are dropped.
    if (attempt.signal.aborted) throw new DesktopOAuthError('cancelled');
    if (deadline.signal.aborted) throw new DesktopOAuthError('timed_out');
    throw new DesktopOAuthError(err instanceof DesktopOAuthError ? err.reason : stage);
  } finally {
    clearTimeout(timer);
    listener?.close();
  }
}
