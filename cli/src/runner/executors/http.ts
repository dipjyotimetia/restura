import { resolveAuthVariables } from '@shared/auth/resolve-variables';
import { mergeIncrementalGraphQLResponse } from '@shared/graphql/incremental-response';
import { injectGraphQLBody } from '@shared/graphql/inject';
import {
  buildGraphQLWireRequest,
  type GraphQLEnvelope,
  graphqlEnvelopeFromBody,
} from '@shared/graphql/wire';
import { withDefaultScheme } from '@shared/protocol/default-scheme';
import { executeHttpProxy } from '@shared/protocol/http-proxy';
import { applyPathVariables } from '@shared/protocol/path-variables';
import { megabytes, RESPONSE_LIMIT_MB } from '@shared/protocol/proxy-limits';
import {
  appendQueryPairs,
  applyBodyDefaultHeaders,
  authHeaderNames,
  buildProxyBody,
  collectEnabledHeaders,
  collectQueryPairs,
  type ProxyBody,
} from '@shared/protocol/request-spec';
import type { RedirectPolicy } from '@shared/protocol/types';
import type { HttpRequest, KeyValue } from '@shared/types';
import { unresolvedHostVariable } from '@shared/variables/tokens';
import type { LoadedRequest } from '../collectionLoader';
import { createUndiciFetcher, guardedUndiciFetcher } from '../undiciFetcher';
import { resolveVarsDeep } from '../varResolver';
import { applyAuthHeaders, oauth2TokenOptions, resolveOAuth2Token, toProtocolAuth } from './auth';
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
  let req = item.request;

  // GraphQL: shape the wire request exactly as the app does (shared
  // `buildGraphQLWireRequest`) — spec Accept header, and for GET the query /
  // variables / operationName / extensions move into URL params (#1109).
  let graphqlBuilt: ProxyBody | undefined;
  const preResolvedParams = new Set<KeyValue>();
  if (req.body.type === 'graphql') {
    const shaped = shapeGraphQL(req, opts.vars);
    if (!shaped.ok) return refusedOutcome(shaped.error);
    req = shaped.request;
    graphqlBuilt = shaped.built;
    for (const p of shaped.addedParams) preResolvedParams.add(p);
  }

  const resolve = opts.literal
    ? (text: string) => text
    : (text: string) => resolveVarsDeep(text, opts.vars);
  // Repeated header rows combine (`, `; Cookie `; `), as in the app.
  // `{{vars}}` in header names resolve too (as in the app).
  const headers = applyBodyDefaultHeaders(
    req.body.type,
    collectEnabledHeaders(
      req.headers.map((h) => ({ ...h, key: resolve(h.key) })),
      (h) => resolve(h.value)
    )
  );
  // GraphQL GET params were built from already-resolved values; resolving
  // them again would re-expand `{{…}}` text inside the resolved document.
  // Query rows go into the URL in order, repeated keys kept (as in the app);
  // `params` carries only what auth adds.
  // User-typed rows go out as typed; GraphQL GET params are fully encoded.
  // `:name` path segments take their resolved path-variable values (the shared
  // rule the app and the code generators use).
  const encodeUrl = { encode: req.settings?.encodeUrlAutomatically !== false };
  // Same scheme default as the app's send path (shared/protocol/default-scheme).
  const baseUrl = withDefaultScheme(
    applyPathVariables(resolve(req.url), req.pathVariables, {
      resolve: (row) => resolve(row.value),
      ...encodeUrl,
    })
  );
  // Same rule as the app: a {{var}} left in the host is refused, not sent.
  const unresolvedHost = unresolvedHostVariable(baseUrl, (name) => name.startsWith('handle:'));
  if (unresolvedHost !== undefined) {
    return refusedOutcome(
      `not sent: unresolved variable {{${unresolvedHost}}} in the URL; provide it with --env, --env-var or --data.`
    );
  }
  // Param names resolve `{{vars}}` as well; GraphQL-built rows are already final.
  const queryPairs = collectQueryPairs(
    req.params.map((p) => ({
      ...p,
      key: preResolvedParams.has(p) ? p.key : resolve(p.key),
      source: p,
    })),
    (p) => (preResolvedParams.has(p.source) ? p.value : resolve(p.value))
  );
  const url = appendQueryPairs(baseUrl, queryPairs, encodeUrl);
  const params: Record<string, string> = {};

  // CLI-only, kept deliberately: a form field name and a binary body may hold a
  // `{{var}}` (the app sends the name as written and treats binary as bytes).
  const built =
    graphqlBuilt ??
    buildProxyBody(req.body, { resolve, resolveFieldName: resolve, resolveBinary: resolve });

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
  const transport = requestDispatcher(req.settings, url, opts);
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
    const varResolvedAuth = req.auth
      ? resolveAuthVariables(req.auth, (text) => resolveVarsDeep(text, opts.vars))
      : req.auth;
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
    applyAuthHeaders(resolvedAuth, headers, params);
    // An API key sent in the query replaces same-named query rows (as in the
    // app), instead of going out next to them.
    const wireUrl =
      Object.keys(params).length > 0
        ? appendQueryPairs(
            baseUrl,
            queryPairs.filter(([key]) => !Object.hasOwn(params, key)),
            encodeUrl
          )
        : url;
    const proxyAuth = toProtocolAuth(resolvedAuth);

    // Per-request settings (legacy collections carry these) override the global
    // flags. Mirrors the desktop renderer's settings→spec mapping in
    // `src/features/http/lib/requestExecutor.ts`: redirect knobs are emitted
    // only when set. `followRedirects:false` maps to `maxRedirects:0`, which the
    // shared redirect-follower honours as "return the 3xx unfollowed".
    const settings = req.settings;
    const redirectPolicy: RedirectPolicy = {};
    if (settings?.followOriginalMethod !== undefined)
      redirectPolicy.followOriginalMethod = settings.followOriginalMethod;
    if (settings?.followAuthHeader !== undefined)
      redirectPolicy.followAuthHeader = settings.followAuthHeader;
    if (settings?.stripReferer !== undefined) redirectPolicy.stripReferer = settings.stripReferer;
    if (settings?.followRedirects === false) {
      redirectPolicy.maxRedirects = 0;
    } else if (settings?.maxRedirects !== undefined) {
      redirectPolicy.maxRedirects = settings.maxRedirects;
    }
    const authHeaders = authHeaderNames(resolvedAuth);
    if (authHeaders.length > 0) redirectPolicy.stripOnOriginChange = authHeaders;

    const result = await executeHttpProxy(
      {
        method: req.method,
        url: wireUrl,
        headers,
        params,
        ...(built.bodyType !== 'none' ? { bodyType: built.bodyType } : {}),
        ...(built.data !== undefined ? { data: built.data } : {}),
        ...(built.formData !== undefined ? { formData: built.formData } : {}),
        // Per-request timeout overrides the global --timeout; falls back to it.
        timeout: settings?.timeout ?? opts.timeoutMs,
        ...(proxyAuth ? { auth: proxyAuth } : {}),
        ...(Object.keys(redirectPolicy).length > 0 ? { redirectPolicy } : {}),
        ...(settings?.encodeUrlAutomatically !== undefined
          ? { encodeUrl: settings.encodeUrlAutomatically }
          : {}),
      },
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
      const response = graphqlBuilt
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
        sentUrl: baseUrl,
      };
    }
    return {
      status: result.status,
      passed: false,
      durationMs,
      bodyBytes: 0,
      errorMessage: `${failureLabel(result.payload.error, Boolean(opts.proxy))}${raiseLimitHint(result.status, opts)}`,
      ...sharedCoreFailure(result.status, result.payload.error),
    };
  } catch (err) {
    return thrownOutcome(err, Date.now() - start);
  } finally {
    // The response is fully buffered by now; release this request's sockets.
    if (requestOwnDispatcher) void requestOwnDispatcher.close().catch(() => {});
  }
}

/** Only `restura run` has the flag, and it always passes the limit. */
function raiseLimitHint(status: number, opts: ExecuteOptions): string {
  if (status !== 413 || opts.maxResponseBytes === undefined) return '';
  return opts.maxResponseBytes >= megabytes(RESPONSE_LIMIT_MB.max)
    ? ''
    : '. Raise it with --max-response-size <mb>';
}

type ShapedGraphQL =
  | { ok: true; request: HttpRequest; built: ProxyBody; addedParams: KeyValue[] }
  | { ok: false; error: string };

/**
 * Resolve `{{vars}}` in the GraphQL document + variables, build the envelope
 * (stored envelope, or the document via the shared envelope builder) and shape
 * it for the wire with the same builder the app uses. GET refuses mutations /
 * subscriptions (spec-unsafe) before anything is sent.
 */
function shapeGraphQL(req: HttpRequest, vars: Record<string, string>): ShapedGraphQL {
  // JSON-safe substitution (shared with the app): a value holding `"` or `\`
  // can't break the variables JSON.
  const resolvedBody = injectGraphQLBody(req.body, (text) => resolveVarsDeep(text, vars));
  let envelope: GraphQLEnvelope;
  try {
    envelope = graphqlEnvelopeFromBody(resolvedBody);
  } catch (err) {
    // Invalid variables JSON fails the request instead of sending `{}`.
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const wire = buildGraphQLWireRequest(req, envelope);
  if (!wire.ok) return wire;
  const existing = new Set(req.params);
  const addedParams = wire.request.params.filter((p) => !existing.has(p));
  const built: ProxyBody =
    wire.method === 'GET'
      ? { bodyType: 'none' }
      : {
          bodyType: 'json',
          ...(wire.request.body.raw !== undefined ? { data: wire.request.body.raw } : {}),
        };
  return { ok: true, request: wire.request, built, addedParams };
}
