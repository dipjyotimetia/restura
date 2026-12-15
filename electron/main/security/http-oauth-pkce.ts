import { buildAuthorizationUrl, type exchangeCodeForToken } from '@shared/auth/oauth2';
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
  saveTokens: (tokens: Awaited<ReturnType<typeof exchangeCodeForToken>>) => Promise<void>;
  listen?: typeof startLoopbackReceiver;
}

function trustedEndpoint(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('OAuth authority requires HTTPS endpoints without credentials or fragments');
  }
  return url;
}

/** Main-process prerequisite. Authority must come from trusted local configuration, not a collection. */
export async function authorizeDesktopHttp(
  authority: Readonly<TrustedAuthority>,
  deps: DesktopPkceDependencies,
  signal: AbortSignal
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
  signal.throwIfAborted();
  const listener = await (deps.listen ?? startLoopbackReceiver)({ signal });
  try {
    signal.throwIfAborted();
    const config = {
      grantType: 'authorization_code' as const,
      authorizationUrl: authorizationUrl.href,
      tokenUrl: tokenUrl.href,
      clientId: authority.clientId,
      scope: authority.scope ?? '',
      redirectUri: listener.redirectUrl,
    };
    const { url, state, codeVerifier } = await buildAuthorizationUrl(config);
    signal.throwIfAborted();
    const callback = listener.waitForCallback(state);
    // Browser-launch failure may close the listener before the callback is awaited.
    void callback.catch(() => {});
    const [, params] = await Promise.all([deps.openBrowser(url), callback]);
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
    const tokens = await deps.redeem(config, code, codeVerifier, {
      signal,
      maxResponseBytes: 64 * 1024,
    });
    signal.throwIfAborted();
    await deps.saveTokens(tokens);
  } catch {
    // Upstream diagnostics may contain codes, query parameters or token payloads.
    throw new Error(
      signal.aborted ? 'OAuth authorization cancelled' : 'OAuth authorization failed'
    );
  } finally {
    listener.close();
  }
}
