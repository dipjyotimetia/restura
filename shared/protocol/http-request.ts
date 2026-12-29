/**
 * A saved HTTP or GraphQL request as the spec `executeHttpProxy` sends. For the hosts that
 * send without the app: the CLI and the VS Code extension. What differs is passed in: how
 * a text's variables are replaced, and how a secret is read.
 */
import { injectGraphQLBody } from '../graphql/inject';
import {
  buildGraphQLWireRequest,
  type GraphQLEnvelope,
  graphqlEnvelopeFromBody,
} from '../graphql/wire';
import type { AuthConfig, HttpRequest, KeyValue } from '../types';
import { unresolvedHostVariable } from '../variables/tokens';
import { withDefaultScheme } from './default-scheme';
import { applyPathVariables } from './path-variables';
import { toProtocolAuthConfig } from './protocol-auth';
import {
  appendQueryPairs,
  applyBodyDefaultHeaders,
  authHeaderNames,
  buildAuthCredential,
  buildProxyBody,
  type CredentialHost,
  collectEnabledHeaders,
  collectQueryPairs,
  mergeAuthHeaders,
  type ProxyBody,
  type QueryPair,
} from './request-spec';
import type { RedirectPolicy, RequestSpec } from './types';

type Resolve = (text: string) => string;

export interface PreparedHttpRequest {
  ok: true;
  method: string;
  /** Without the query rows. */
  baseUrl: string;
  /** With them, before auth. */
  url: string;
  headers: Record<string, string>;
  queryPairs: QueryPair[];
  body: ProxyBody;
  graphql: boolean;
  settings: HttpRequest['settings'];
}

/**
 * Everything but auth, which some hosts have to fetch first. `resolveGraphql` replaces the
 * variables of a GraphQL document, when the host treats the rest of the request as literal.
 */
export function prepareHttpRequest(
  request: HttpRequest,
  resolve: Resolve,
  resolveGraphql: Resolve = resolve
): PreparedHttpRequest | { ok: false; error: string } | { ok: false; unresolvedHost: string } {
  let req = request;
  // GraphQL: shape the wire request exactly as the app does (shared
  // `buildGraphQLWireRequest`) — spec Accept header, and for GET the query /
  // variables / operationName / extensions move into URL params (#1109).
  let graphqlBuilt: ProxyBody | undefined;
  const preResolvedParams = new Set<KeyValue>();
  if (req.body.type === 'graphql') {
    const shaped = shapeGraphQL(req, resolveGraphql);
    if (!shaped.ok) return shaped;
    req = shaped.request;
    graphqlBuilt = shaped.built;
    for (const p of shaped.addedParams) preResolvedParams.add(p);
  }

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
  const encodeUrl = encodeOption(req.settings);
  // Same scheme default as the app's send path (shared/protocol/default-scheme).
  const baseUrl = withDefaultScheme(
    applyPathVariables(resolve(req.url), req.pathVariables, {
      resolve: (row) => resolve(row.value),
      ...encodeUrl,
    })
  );
  // Same rule as the app: a {{var}} left in the host is refused, not sent.
  const unresolvedHost = unresolvedHostVariable(baseUrl, (name) => name.startsWith('handle:'));
  if (unresolvedHost !== undefined) return { ok: false, unresolvedHost };
  // Param names resolve `{{vars}}` as well; GraphQL-built rows are already final.
  const queryPairs = collectQueryPairs(
    req.params.map((p) => ({
      ...p,
      key: preResolvedParams.has(p) ? p.key : resolve(p.key),
      source: p,
    })),
    (p) => (preResolvedParams.has(p.source) ? p.value : resolve(p.value))
  );
  return {
    ok: true,
    method: req.method,
    baseUrl,
    url: appendQueryPairs(baseUrl, queryPairs, encodeUrl),
    headers,
    queryPairs,
    // Kept deliberately: a form field name and a binary body may hold a `{{var}}`
    // (the app sends the name as written and treats binary as bytes).
    body:
      graphqlBuilt ??
      buildProxyBody(req.body, { resolve, resolveFieldName: resolve, resolveBinary: resolve }),
    graphql: graphqlBuilt !== undefined,
    settings: req.settings,
  };
}

const encodeOption = (settings: HttpRequest['settings']) => ({
  encode: settings?.encodeUrlAutomatically !== false,
});

/** `auth` has its variables replaced and its token fetched. NTLM is the caller's to refuse. */
export function toRequestSpec(
  prepared: PreparedHttpRequest,
  auth: AuthConfig | undefined,
  host: CredentialHost,
  timeoutMs: number
): RequestSpec {
  const { settings, body } = prepared;
  const credential = buildAuthCredential(auth, host);
  // An auth header replaces a same-name header row of any casing, as in the app.
  const headers = { ...prepared.headers };
  mergeAuthHeaders(headers, credential.headers);
  const params = { ...credential.params };
  // An API key sent in the query replaces same-named query rows (as in the
  // app), instead of going out next to them.
  const url =
    Object.keys(params).length > 0
      ? appendQueryPairs(
          prepared.baseUrl,
          prepared.queryPairs.filter(([key]) => !Object.hasOwn(params, key)),
          encodeOption(settings)
        )
      : prepared.url;
  const protocolAuth = toProtocolAuthConfig(auth, host.readSecret);
  const redirectPolicy = redirectPolicyOf(settings, auth);
  return {
    method: prepared.method,
    url,
    headers,
    params,
    ...(body.bodyType !== 'none' ? { bodyType: body.bodyType } : {}),
    ...(body.data !== undefined ? { data: body.data } : {}),
    ...(body.formData !== undefined ? { formData: body.formData } : {}),
    timeout: settings?.timeout ?? timeoutMs,
    ...(protocolAuth ? { auth: protocolAuth } : {}),
    ...(Object.keys(redirectPolicy).length > 0 ? { redirectPolicy } : {}),
    ...(settings?.encodeUrlAutomatically !== undefined
      ? { encodeUrl: settings.encodeUrlAutomatically }
      : {}),
  };
}

/**
 * Mirrors the desktop renderer's mapping in `src/features/http/lib/requestExecutor.ts`:
 * knobs are emitted only when set. `followRedirects: false` maps to `maxRedirects: 0`,
 * which the shared redirect-follower honours as "return the 3xx unfollowed".
 */
function redirectPolicyOf(
  settings: HttpRequest['settings'],
  auth: AuthConfig | undefined
): RedirectPolicy {
  const policy: RedirectPolicy = {};
  if (settings?.followOriginalMethod !== undefined)
    policy.followOriginalMethod = settings.followOriginalMethod;
  if (settings?.followAuthHeader !== undefined) policy.followAuthHeader = settings.followAuthHeader;
  if (settings?.stripReferer !== undefined) policy.stripReferer = settings.stripReferer;
  if (settings?.followRedirects === false) {
    policy.maxRedirects = 0;
  } else if (settings?.maxRedirects !== undefined) {
    policy.maxRedirects = settings.maxRedirects;
  }
  const authHeaders = authHeaderNames(auth);
  if (authHeaders.length > 0) policy.stripOnOriginChange = authHeaders;
  return policy;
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
function shapeGraphQL(req: HttpRequest, resolve: (text: string) => string): ShapedGraphQL {
  // JSON-safe substitution (shared with the app): a value holding `"` or `\`
  // can't break the variables JSON.
  const resolvedBody = injectGraphQLBody(req.body, resolve);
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
