import { resolveAuthVariables } from '@shared/auth/resolve-variables';
import { mergeIncrementalGraphQLResponse } from '@shared/graphql/incremental-response';
import { executeHttpProxy } from '@shared/protocol/http-proxy';
import { prepareHttpRequest, toRequestSpec } from '@shared/protocol/http-request';
import { megabytes, RESPONSE_LIMIT_MB } from '@shared/protocol/proxy-limits';
import type { LoadedRequest } from '../collectionLoader';
import { createUndiciFetcher, guardedUndiciFetcher } from '../undiciFetcher';
import { resolveVarsDeep } from '../varResolver';
import { CLI_CREDENTIAL_HOST, oauth2TokenOptions, resolveOAuth2Token } from './auth';
import { materializeExternalSecretsInAuth } from './external-secret-materializer';
import { failureLabel, sharedCoreFailure, thrownOutcome } from './failure';
import { isKeylessClientCert, requestDispatcher } from './http-transport';
import type { ExecuteOptions, ExecuteOutcome } from './types';
import { preflightRefusal, refusedOutcome } from './variable-guard';

/**
 * HTTP + GraphQL executor. GraphQL is represented internally as an HttpRequest
 * with `body.type === 'graphql'` (see `ocToInternal`), so the same code path
 * serves both. Auth that needs wire-level signing (AWS SigV4, OAuth1, WSSE,
 * Digest) is forwarded to `executeHttpProxy`; NTLM is refused (desktop-only).
 * Renderer-applied auth (Bearer, Basic, API-key, OAuth2) is materialised
 * here into headers/query params before the call.
 */
export async function executeHttp(
  item: LoadedRequest,
  opts: ExecuteOptions
): Promise<ExecuteOutcome> {
  if (item.type !== 'http') {
    return refusedOutcome(`HTTP executor received non-http request: ${item.type}`);
  }
  // Refused before any I/O, from every entry point (collection runner, OWS
  // workflows, agent tools): blocked at load time (e.g. a Postman auth type the
  // CLI cannot sign), or a private / secret / handle variable with no value.
  // Literal mode (Arazzo steps): `{{…}}` in step data is data, never a variable.
  const refused = opts.literal
    ? item.blocked
      ? refusedOutcome(item.blocked)
      : undefined
    : preflightRefusal(item, opts.vars);
  if (refused) return refused;
  const req = item.request;
  const resolveVars = (text: string) => resolveVarsDeep(text, opts.vars, undefined, opts.helper);
  const prepared = prepareHttpRequest(
    req,
    opts.literal ? (text: string) => text : resolveVars,
    resolveVars
  );
  if (!prepared.ok) {
    return refusedOutcome(
      'unresolvedHost' in prepared
        ? `not sent: unresolved variable {{${prepared.unresolvedHost}}} in the URL; provide it with --env, --env-var or --data.`
        : prepared.error
    );
  }

  // Per-request proxy / TLS settings (verifySsl, caCert, clientCert,
  // minTlsVersion, cipherSuites, serverCipherOrder, proxy) get their own
  // dispatcher over the run's flags, or refuse the request — never ignored.
  // Agent tools pass a DNS-pinned `opts.fetcher` that such settings would
  // bypass, so there they refuse instead.
  // A keyless saved certificate needs no dispatcher of its own, so
  // `requestDispatcher` lets it through; on the pinned transport no run-level
  // certificate exists either, and nothing warns up front, so refuse rather
  // than send without mTLS silently. Checked first so no dispatcher is built
  // (and left unclosed) for a request that is refused anyway.
  if (opts.fetcher && isKeylessClientCert(req.settings)) {
    return refusedOutcome(
      'The saved client certificate has no private key (only the desktop app stores one) and this pinned transport cannot present one; the request was not sent.'
    );
  }
  const transport = requestDispatcher(req.settings, prepared.url, opts);
  if (!transport.ok) return refusedOutcome(transport.error);
  const requestOwnDispatcher = transport.dispatcher;
  if (requestOwnDispatcher && opts.fetcher) {
    void requestOwnDispatcher.close().catch(() => {});
    return refusedOutcome(
      'Per-request proxy / TLS settings cannot be applied on this pinned transport; the request was not sent.'
    );
  }

  const start = Date.now();
  try {
    const fetcher =
      opts.fetcher ??
      (requestOwnDispatcher
        ? createUndiciFetcher(requestOwnDispatcher)
        : opts.dispatcher
          ? createUndiciFetcher(opts.dispatcher)
          : guardedUndiciFetcher(opts.allowLocalhost, opts.allowPrivateIps === true));
    // Auth that the renderer normally applies before hitting the proxy. Bearer
    // / Basic / API-key / OAuth2 are header-only; AWS SigV4 / OAuth1 / WSSE are
    // signed at the wire by executeHttpProxy. Resolved here (inside the try) so
    // an unresolvable secret-handle ref surfaces as a refused outcome.
    // Acquire an OAuth2 client_credentials token when the auth declares a token
    // endpoint but carries no access token (e.g. a CI collection). No-op for
    // every other auth type.
    // `{{vars}}` resolve in every auth type first (same shared field map as the
    // app), so external-secret plaintext is never itself template-expanded.
    const varResolvedAuth = req.auth ? resolveAuthVariables(req.auth, resolveVars) : req.auth;
    const externalMaterializedAuth = await materializeExternalSecretsInAuth(
      varResolvedAuth,
      opts.externalSecretResolver
    );
    const resolvedAuth = await resolveOAuth2Token(
      externalMaterializedAuth,
      oauth2TokenOptions(opts, requestOwnDispatcher)
    );
    // NTLM needs the desktop fetcher's pinned-connection handshake (#1069);
    // refuse rather than send the request unauthenticated.
    if (resolvedAuth?.type === 'ntlm') {
      return refusedOutcome(
        'NTLM authentication is desktop-only; the CLI cannot send this request'
      );
    }
    const result = await executeHttpProxy(
      // Per-request timeout overrides the global --timeout; falls back to it.
      toRequestSpec(prepared, resolvedAuth, CLI_CREDENTIAL_HOST, opts.timeoutMs),
      fetcher,
      {
        allowLocalhost: opts.allowLocalhost,
        allowPrivateIPs: opts.allowPrivateIps === true,
        maxResponseBytes: opts.maxResponseBytes ?? megabytes(RESPONSE_LIMIT_MB.default),
        ...(opts.signal ? { signal: opts.signal } : {}),
      }
    );
    const durationMs = Date.now() - start;

    if (result.ok) {
      // GraphQL `@defer` / `@stream` asks for `multipart/mixed` (shared wire
      // builder): fold the parts into one JSON result, as the app does, so
      // tests' `pm.response.json()` sees the merged data.
      const response = prepared.graphql
        ? mergeIncrementalGraphQLResponse(result.response)
        : result.response;
      const passed = response.status >= 200 && response.status < 300;
      return {
        status: response.status,
        passed,
        durationMs,
        bodyBytes: response.size,
        responseHeaders: response.headers,
        ...(response.setCookies ? { setCookies: response.setCookies } : {}),
        responseBody: response.body,
        ...(response.bodyEncoding ? { responseBodyEncoding: response.bodyEncoding } : {}),
        sentUrl: prepared.baseUrl,
      };
    }
    return {
      status: result.status,
      passed: false,
      durationMs,
      bodyBytes: 0,
      errorMessage: `${failureLabel(result.payload.error, Boolean(opts.proxy))}${flagHint(result, opts)}`,
      ...sharedCoreFailure(result.status, result.payload.error),
    };
  } catch (err) {
    return thrownOutcome(err, Date.now() - start);
  } finally {
    // The response is fully buffered by now; release this request's sockets.
    if (requestOwnDispatcher) void requestOwnDispatcher.close().catch(() => {});
  }
}

/** Only `restura run` has the flags, and it always passes the limit. */
function flagHint(
  { status, payload }: { status: number; payload: { error: string } },
  opts: ExecuteOptions
): string {
  if (
    opts.maxResponseBytes !== undefined &&
    payload.error.includes('Localhost URLs are not allowed')
  ) {
    return '. Permit them with --allow-localhost';
  }
  if (status !== 413 || opts.maxResponseBytes === undefined) return '';
  return opts.maxResponseBytes >= megabytes(RESPONSE_LIMIT_MB.max)
    ? ''
    : '. Raise it with --max-response-size <mb>';
}
