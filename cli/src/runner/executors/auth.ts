import { encodeBasicCredentials } from '@shared/auth/basic-credentials';
import {
  fetchClientCredentialsToken,
  fetchRefreshToken,
  tokenExpiresAt,
} from '@shared/auth/oauth2';
import {
  type AuthCredentialOptions,
  buildAuthCredential,
  type CredentialHost,
  mergeAuthHeaders,
} from '@shared/protocol/request-spec';
import type { ProtocolAuthConfig, ProtocolAuthType } from '@shared/protocol/types';
import { validateURL } from '@shared/protocol/url-validation';
import type { AuthConfig } from '@shared/types';
import { type Dispatcher, request as undiciRequest } from 'undici';
import { guardedDefaultDispatcher } from '../undiciFetcher';
import { CliRefusalError, TransportFailureError } from './failure';
import type { ExecuteOptions, OAuth2TokenCache } from './types';

/**
 * Auth helpers shared by every CLI executor.
 *
 * Header/query-based schemes (Bearer, Basic, API-key, OAuth2) are materialised
 * into headers/params here — the renderer normally does this before the proxy.
 * Wire-signed schemes (AWS SigV4, OAuth1, WSSE) need byte-exact signing, and
 * Digest is answered after the server's 401 challenge; both are forwarded as a
 * `ProtocolAuthConfig` to `executeHttpProxy` (HTTP path only).
 */

/**
 * Resolve a `SecretValue` (string | inline-ref | handle-ref) to plaintext.
 *
 * A `handle` ref points at an OS-keychain entry that only the Electron desktop
 * app can decrypt — it is unresolvable in the CLI. We THROW rather than return
 * undefined so the request fails loudly (errored → exit 1) instead of silently
 * going out unauthenticated and passing against a permissive endpoint.
 *
 * The same goes for an `external` ref still here (materialized ones are already
 * strings, see `materializeExternalSecretsInAuth`) and for an object of no known
 * shape: dropping either would send the request unauthenticated, or sign it with
 * an empty secret. Errors never name the secret's identifiers.
 */
export function secretString(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') {
    const r = v as { kind?: string; value?: string };
    if (r.kind === 'inline') return typeof r.value === 'string' ? r.value : undefined;
    if (r.kind === 'handle') {
      throw new CliRefusalError(
        'auth uses a desktop-only secret handle that cannot be resolved in the CLI; ' +
          're-export the collection with inline secret values for CI use'
      );
    }
    if (r.kind === 'external') {
      throw new CliRefusalError(
        'auth uses an external secret reference that was not resolved for this request; ' +
          'HTTP, MCP, SSE and gRPC requests resolve one through an explicit external-secret ' +
          'profile, so configure one for this run or use an inline value'
      );
    }
    throw new CliRefusalError('auth uses an unrecognised secret value; the request was not sent');
  }
  return undefined;
}

const CLI_CREDENTIAL_HOST: CredentialHost = {
  // The CLI has nothing to defer to: `secretString` reads the value or throws.
  readSecret: secretString,
  encodeBasic: encodeBasicCredentials,
};

/**
 * Apply header/query-based auth into the given maps, by the rule the app uses
 * (`shared/protocol/request-spec.ts`). `params` is mutated only for `api-key`
 * with `in: query`; protocols without a query channel (gRPC, MCP) may pass a
 * throwaway object. Wire-signed schemes are intentionally ignored here — see
 * `toProtocolAuth`.
 */
export function applyAuthHeaders(
  auth: AuthConfig | undefined,
  headers: Record<string, string>,
  params: Record<string, string>,
  options: AuthCredentialOptions = {}
): void {
  const credential = buildAuthCredential(auth, CLI_CREDENTIAL_HOST, options);
  // An auth header replaces a same-name header row of any casing, as in the app.
  mergeAuthHeaders(headers, credential.headers);
  Object.assign(params, credential.params);
}

/** How the CLI fetches an OAuth2 token: built from the run by `oauth2TokenOptions`. */
export interface OAuth2TokenOptions {
  allowLocalhost?: boolean;
  allowPrivateIps?: boolean;
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
  /** Run-scoped cache; absent = fetch a token for this call only. */
  cache?: OAuth2TokenCache;
}

/**
 * The one factory every executor uses for the token request, so HTTP, SSE,
 * gRPC and MCP fetch tokens identically: the run's undici dispatcher (`--ca`,
 * `--insecure`, `--cert/--key`, `--proxy`), bounded by `--timeout` and the
 * caller's cancellation, with the run's token cache. A caller-supplied
 * `oauthFetch` (agent tools' DNS-pinned fetch) replaces the transport only:
 * the redirect refusal is applied to every transport by `resolveOAuth2Token`.
 */
export function oauth2TokenOptions(
  opts: Pick<
    ExecuteOptions,
    | 'allowLocalhost'
    | 'allowPrivateIps'
    | 'timeoutMs'
    | 'signal'
    | 'dispatcher'
    | 'oauthFetch'
    | 'oauth2TokenCache'
  >,
  /** The request's own dispatcher (its TLS / proxy settings), preferred over the run's. */
  requestDispatcher?: Dispatcher
): OAuth2TokenOptions {
  const timeout = AbortSignal.timeout(opts.timeoutMs);
  return {
    allowLocalhost: opts.allowLocalhost,
    allowPrivateIps: opts.allowPrivateIps === true,
    fetch:
      opts.oauthFetch ??
      createTokenFetch(
        requestDispatcher ??
          opts.dispatcher ??
          guardedDefaultDispatcher(opts.allowLocalhost, opts.allowPrivateIps === true)
      ),
    signal: opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout,
    ...(opts.oauth2TokenCache ? { cache: opts.oauth2TokenCache } : {}),
  };
}

/**
 * The token request carries the client secret, and `validateURL` checked only
 * the URL as written: following a redirect would POST that secret to a host
 * the SSRF guard never saw (e.g. `307 → http://169.254.169.254/`). A token
 * endpoint has no reason to redirect, so a 3xx is refused. The one refusal for
 * every token transport (the run's undici transport, agent tools' DNS-pinned
 * fetch): the transport is asked not to follow, and a 3xx answer is an error.
 */
function refusingTokenRedirects(transport: typeof globalThis.fetch): typeof globalThis.fetch {
  return async (input, init) => {
    let response: Response;
    try {
      response = await transport(input, { ...init, redirect: 'manual' });
    } catch (err) {
      // No answer from the token endpoint: a transport failure `--retry-on network` retries.
      throw new TransportFailureError(err);
    }
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => undefined);
      throw new CliRefusalError(
        `OAuth2 token endpoint answered with a redirect (${response.status}); refusing to follow it with the client credentials.`
      );
    }
    return response;
  };
}

/** The run's token transport: undici `request` (never follows a redirect) on the run dispatcher. */
function createTokenFetch(dispatcher: Dispatcher | undefined): typeof globalThis.fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (init?.body != null && typeof init.body !== 'string') {
      throw new Error('OAuth2 token request body must be a string');
    }
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const response = await undiciRequest(url, {
      method: (init?.method ?? 'GET') as Dispatcher.HttpMethod,
      headers,
      ...(typeof init?.body === 'string' ? { body: init.body } : {}),
      ...(init?.signal ? { signal: init.signal } : {}),
      ...(dispatcher ? { dispatcher } : {}),
    });
    const nullBodyStatus = [204, 205, 304].includes(response.statusCode);
    const responseHeaders = new Headers();
    for (const [name, value] of Object.entries(response.headers)) {
      if (value === undefined) continue;
      for (const item of Array.isArray(value) ? value : [value]) responseHeaders.append(name, item);
    }
    // Stream the body through so the shared reader's byte cap applies before
    // anything is held in memory (a hostile endpoint cannot make us buffer it).
    if (nullBodyStatus) {
      await response.body.dump();
      return new Response(null, { status: response.statusCode, headers: responseHeaders });
    }
    return new Response(toWebStream(response.body), {
      status: response.statusCode,
      headers: responseHeaders,
    });
  };
}

/**
 * Wrap a Node readable as a web ReadableStream (global, so Response accepts it
 * without a cast). Backpressure comes from pull(); cancel() ends the source.
 */
function toWebStream(body: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> {
  const iterator = body[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await iterator.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

/** A token response is a small JSON document; anything larger is refused, not buffered. */
const MAX_TOKEN_RESPONSE_BYTES = 256 * 1024;

/** Cache key per token endpoint + client + scope; the secret is matched on the entry instead. */
function tokenCacheKey(tokenUrl: string, clientId: string, scope = ''): string {
  return `${tokenUrl}|${clientId}|${scope}`;
}

/**
 * For an OAuth2 auth that has a token endpoint + client id but no access token,
 * fetch one via the **client_credentials** grant — the only non-interactive
 * grant appropriate for CI — and return a copy of the auth carrying the token.
 *
 * Everything else is returned unchanged: a non-oauth2 auth, or an oauth2 config
 * that already has a token. One without a token that names another grant
 * (authorization_code / password / device_code) is refused, since it would go
 * out without credentials. A file need not name its
 * grant, so an unset grantType with a token endpoint is treated as
 * client_credentials. Tokens are cached in the run's cache (per token-url +
 * client + scope, reused only for the same secret) so a run of N requests hits the token endpoint
 * once, not N times.
 */
export async function resolveOAuth2Token(
  auth: AuthConfig | undefined,
  opts: OAuth2TokenOptions = {}
): Promise<AuthConfig | undefined> {
  if (auth?.type !== 'oauth2' || !auth.oauth2) return auth;
  const o = auth.oauth2;
  const now = Date.now();
  const hasToken = Boolean(secretString(o.accessToken));
  if (hasToken) {
    // A stored token is used as is until it is (nearly) expired.
    if (o.expiresAt === undefined || o.expiresAt - now > REFRESH_SKEW_MS) return auth;
    // Expired: refresh it (the app's `refreshOAuth2Auth` semantics) …
    if (o.refreshToken && o.tokenUrl && o.clientId) {
      return (await refreshStoredToken(auth, o, now, opts)) ?? auth;
    }
    // … or, for a client_credentials grant, fetch a fresh token below.
    if ((o.grantType && o.grantType !== 'client_credentials') || !o.tokenUrl || !o.clientId) {
      return auth;
    }
  } else if (o.grantType && o.grantType !== 'client_credentials') {
    throw new CliRefusalError(
      `OAuth2 has no access token, and the CLI cannot get one with the ${o.grantType} grant. Set the access token from a variable, or use the client_credentials grant`
    );
  }

  // Callers resolve `{{vars}}` once with the shared `resolveAuthVariables`
  // BEFORE external secrets are materialized. Re-resolving here would expand
  // external-secret plaintext and variable values that contain `{{…}}`.
  const tokenUrl = o.tokenUrl ?? '';
  const clientId = o.clientId ?? '';
  if (!tokenUrl || !clientId) return auth;

  const clientSecret = secretString(o.clientSecret) || undefined;
  const scope = o.scope || undefined;

  const cache = opts.cache;
  const cacheKey = tokenCacheKey(tokenUrl, clientId, scope);
  const cached = cache?.get(cacheKey);
  if (
    cached &&
    cached.clientSecret === clientSecret &&
    (cached.expiresAt === undefined || cached.expiresAt > now + 5000)
  ) {
    return withAccessToken(auth, o, cached.accessToken, cached.tokenType);
  }

  assertTokenUrlAllowed(tokenUrl, opts);

  const token = await fetchClientCredentialsToken(
    {
      grantType: 'client_credentials',
      clientId,
      tokenUrl,
      ...(clientSecret !== undefined ? { clientSecret } : {}),
      ...(o.clientAuthentication ? { clientAuthentication: o.clientAuthentication } : {}),
      ...(scope !== undefined ? { scope } : {}),
    },
    {
      fetch: refusingTokenRedirects(
        opts.fetch ??
          createTokenFetch(
            guardedDefaultDispatcher(opts.allowLocalhost ?? false, opts.allowPrivateIps === true)
          )
      ),
      maxResponseBytes: MAX_TOKEN_RESPONSE_BYTES,
      ...(opts.signal ? { signal: opts.signal } : {}),
    }
  );
  const tokenType = token.token_type ?? 'Bearer';
  const expiresAt = tokenExpiresAt(now, token.expires_in);
  cache?.set(cacheKey, {
    accessToken: token.access_token,
    tokenType,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(clientSecret !== undefined ? { clientSecret } : {}),
  });
  return withAccessToken(auth, o, token.access_token, tokenType);
}

/** Refresh an expiring token this much early, as the app does. */
const REFRESH_SKEW_MS = 60_000;

/** SSRF guard on the token endpoint, mirroring the request path. */
function assertTokenUrlAllowed(tokenUrl: string, opts: OAuth2TokenOptions): void {
  const validation = validateURL(tokenUrl, {
    allowPrivateIPs: opts.allowPrivateIps === true,
    allowLocalhost: opts.allowLocalhost ?? false,
  });
  if (!validation.valid) {
    throw new CliRefusalError(`OAuth2 token URL blocked: ${validation.error}`);
  }
}

/** A refresh token the CLI can read; a keychain handle / vault ref is treated as absent. */
function readableRefreshToken(value: unknown): string | undefined {
  try {
    return secretString(value) || undefined;
  } catch {
    return undefined;
  }
}

/**
 * `refresh_token` grant for an expired stored token (the semantics of the app's
 * `refreshOAuth2Auth`, `src/features/auth/lib/tokenRefresh.ts`). A server-
 * rotated refresh token is kept in the run cache so the run's later requests
 * do not replay the spent one. Returns undefined when the refresh token cannot
 * be read in the CLI (the stale token is then sent unchanged, as before).
 */
async function refreshStoredToken(
  auth: AuthConfig,
  o: NonNullable<AuthConfig['oauth2']>,
  now: number,
  opts: OAuth2TokenOptions
): Promise<AuthConfig | undefined> {
  const storedRefresh = readableRefreshToken(o.refreshToken);
  if (!storedRefresh) return undefined;
  const tokenUrl = o.tokenUrl ?? '';
  const clientId = o.clientId ?? '';
  const clientSecret = secretString(o.clientSecret) || undefined;
  const scope = o.scope || undefined;

  const cache = opts.cache;
  const cacheKey = `${tokenCacheKey(tokenUrl, clientId, scope)}|refresh`;
  const cached = cache?.get(cacheKey);
  if (
    cached &&
    cached.clientSecret === clientSecret &&
    cached.sourceRefreshToken === storedRefresh &&
    (cached.expiresAt === undefined || cached.expiresAt - now > REFRESH_SKEW_MS)
  ) {
    return withRefreshed(auth, o, cached.accessToken, cached.tokenType, cached);
  }
  const refreshToken =
    cached && cached.sourceRefreshToken === storedRefresh && cached.refreshToken
      ? cached.refreshToken
      : storedRefresh;

  assertTokenUrlAllowed(tokenUrl, opts);
  const res = await fetchRefreshToken(
    {
      clientId,
      tokenUrl,
      refreshToken,
      ...(clientSecret !== undefined ? { clientSecret } : {}),
      ...(o.clientAuthentication ? { clientAuthentication: o.clientAuthentication } : {}),
      ...(scope !== undefined ? { scope } : {}),
      fetch: refusingTokenRedirects(
        opts.fetch ??
          createTokenFetch(
            guardedDefaultDispatcher(opts.allowLocalhost ?? false, opts.allowPrivateIps === true)
          )
      ),
      // Same cap as the client-credentials path: the token URL is collection data.
      maxResponseBytes: MAX_TOKEN_RESPONSE_BYTES,
    },
    opts.signal
  );
  const tokenType = res.token_type ?? o.tokenType ?? 'Bearer';
  const expiresAt = tokenExpiresAt(now, res.expires_in) ?? o.expiresAt;
  const entry = {
    accessToken: res.access_token,
    tokenType,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(clientSecret !== undefined ? { clientSecret } : {}),
    sourceRefreshToken: storedRefresh,
    refreshToken: res.refresh_token ?? refreshToken,
  };
  cache?.set(cacheKey, entry);
  return withRefreshed(auth, o, res.access_token, tokenType, entry);
}

function withRefreshed(
  auth: AuthConfig,
  o: NonNullable<AuthConfig['oauth2']>,
  accessToken: string,
  tokenType: string,
  entry: { expiresAt?: number; refreshToken?: string }
): AuthConfig {
  return {
    ...auth,
    oauth2: {
      ...o,
      accessToken,
      tokenType,
      ...(entry.refreshToken !== undefined ? { refreshToken: entry.refreshToken } : {}),
      ...(entry.expiresAt !== undefined ? { expiresAt: entry.expiresAt } : {}),
    },
  };
}

function withAccessToken(
  auth: AuthConfig,
  o: NonNullable<AuthConfig['oauth2']>,
  accessToken: string,
  tokenType: string
): AuthConfig {
  return { ...auth, oauth2: { ...o, accessToken, tokenType } };
}

/**
 * Project an `AuthConfig` into the `ProtocolAuthConfig` the shared HTTP proxy
 * expects. Wire-signed schemes carry their config. Header/query schemes (basic,
 * bearer, api-key, oauth2) are already applied by `applyAuthHeaders`, so they
 * go as the bare type: the shared core's `applyAuth` adds nothing for them, but
 * it still sees that auth is configured and so never turns `user:pass@` in the
 * URL into `Authorization: Basic` — as for the app, which always sends
 * `spec.auth` for any configured type. Undefined only for no auth / `none`.
 */
export function toProtocolAuth(auth: AuthConfig | undefined): ProtocolAuthConfig | undefined {
  if (!auth || auth.type === 'none') return undefined;
  const wireTypes: ProtocolAuthType[] = ['aws-signature', 'oauth1', 'ntlm', 'wsse', 'digest'];
  if (!wireTypes.includes(auth.type as ProtocolAuthType)) return { type: auth.type };
  const out: ProtocolAuthConfig = { type: auth.type as ProtocolAuthType };
  if (auth.awsSignature) {
    out.awsSignature = {
      accessKey: auth.awsSignature.accessKey,
      secretKey: secretString(auth.awsSignature.secretKey) ?? '',
      region: auth.awsSignature.region,
      service: auth.awsSignature.service,
      ...(auth.awsSignature.sessionToken !== undefined
        ? { sessionToken: secretString(auth.awsSignature.sessionToken) ?? '' }
        : {}),
    };
  }
  if (auth.oauth1) {
    out.oauth1 = {
      consumerKey: auth.oauth1.consumerKey,
      consumerSecret: secretString(auth.oauth1.consumerSecret) ?? '',
      ...(auth.oauth1.accessToken !== undefined
        ? { accessToken: secretString(auth.oauth1.accessToken) ?? '' }
        : {}),
      ...(auth.oauth1.accessTokenSecret !== undefined
        ? { accessTokenSecret: secretString(auth.oauth1.accessTokenSecret) ?? '' }
        : {}),
      ...(auth.oauth1.signatureMethod ? { signatureMethod: auth.oauth1.signatureMethod } : {}),
      ...(auth.oauth1.realm ? { realm: auth.oauth1.realm } : {}),
      ...(auth.oauth1.nonce ? { nonce: auth.oauth1.nonce } : {}),
      ...(auth.oauth1.timestamp ? { timestamp: auth.oauth1.timestamp } : {}),
      ...(auth.oauth1.addParamsToBody !== undefined
        ? { addParamsToBody: auth.oauth1.addParamsToBody }
        : {}),
    };
  }
  if (auth.ntlm) {
    out.ntlm = {
      username: auth.ntlm.username,
      password: secretString(auth.ntlm.password) ?? '',
      ...(auth.ntlm.domain ? { domain: auth.ntlm.domain } : {}),
      ...(auth.ntlm.workstation ? { workstation: auth.ntlm.workstation } : {}),
    };
  }
  if (auth.digest) {
    out.digest = {
      username: auth.digest.username,
      password: secretString(auth.digest.password) ?? '',
    };
  }
  if (auth.wsse) {
    out.wsse = {
      username: auth.wsse.username,
      password: secretString(auth.wsse.password) ?? '',
      ...(auth.wsse.passwordType ? { passwordType: auth.wsse.passwordType } : {}),
    };
  }
  return out;
}
