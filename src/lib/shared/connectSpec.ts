/**
 * Connect specs for live connections (SSE, WebSocket, MCP, gRPC reflection).
 *
 * A live connect resolves the same Variable scope a single send does — the
 * active request's globals < environment chain < collection < folders — plus
 * auth inheritance and the Postman send guard, then hands the resolved values
 * to the protocol manager. Builders call one `resolve*Connect` function and
 * either connect with the result or surface its refusal; nothing here renders
 * React or connects.
 *
 * Every value goes through `resolveRequestScopeText` (the HTTP executor's
 * resolver) via the single `resolveField` helper; auth fields resolve before a
 * credential is encoded, so a Basic header can't hide a token. Header names stay
 * as written, as in the CLI. Stored templates are never mutated: the functions
 * return new values.
 *
 * SecretRef-backed variables stay opaque (ADR-0007). A desktop WebSocket
 * connect keeps their tokens in the URL, headers, subprotocols and auth and
 * hands the referenced SecretRefs to Electron main, which substitutes them at
 * the wire edge (#890). Every other connect, and WebSocket on web, refuses a
 * field that still references one instead of sending a literal `{{name}}`
 * placeholder, and SSE refuses a credential only main could apply instead of
 * connecting anonymously.
 */

import { resolveEffectiveAuth } from '@shared/auth/inheritance';
import { redactUrlCredentialsForStorage } from '@shared/collections/postman/text-redaction';
import { withStreamScheme, withWebSocketScheme } from '@shared/protocol/default-scheme';
import {
  authHeaderNames,
  mergeAuthHeaders,
  withConnectionQuery,
} from '@shared/protocol/request-spec';
import { websocketUnsupportedAuthError } from '@shared/protocol/streaming-auth';
import { mergeWsSubprotocols } from '@shared/protocol/ws-subprotocols';
import type { SecretValue } from '@shared/secrets/secret-ref';
import { referencesSecretVariable } from '@shared/variables/secret-variable-token';
import { scanVariableTokens } from '@shared/variables/tokens';
import { withEffectiveAuth } from '@/features/auth/lib/authInheritance';
import { buildAuthCredential } from '@/features/auth/lib/buildAuthCredential';
import { pickHeaderAuth } from '@/features/auth/lib/headerAuth';
import { withNewestToken } from '@/features/auth/lib/loginSessions';
import { resolveAuthVariables } from '@/features/auth/lib/resolveAuthVariables';
import {
  postmanSendBlockedReason,
  resolveInheritedAuthFor,
} from '@/features/auth/lib/resolveInheritedAuthFor';
import { savedItemRequestId } from '@/features/auth/lib/savedItemRequestId';
import {
  type ReflectionCredentials,
  reflectionCredentialsFor,
} from '@/features/grpc/lib/grpcReflection';
import { secretValueMasker } from '@/features/http/lib/requestEvidence';
import { buildMcpConnectAuth } from '@/features/mcp/lib/mcpAuth';
import type { McpClientStdioOptions } from '@/features/mcp/lib/mcpClient';
import { buildStdioLaunch } from '@/features/mcp/lib/mcpStdioLaunch';
import { sseUnsupportedAuthError } from '@/features/sse/lib/sseAuth';
import {
  buildActiveRequestVariableResolution,
  collectionScopedResolver,
} from '@/lib/shared/activeRequestScopes';
import { hasCapability } from '@/lib/shared/capabilityHere';
import { isElectron } from '@/lib/shared/platform';
import { type RequestScope, resolveRequestScopeText } from '@/lib/shared/resolveRequestScope';
import { keyValuePairsToRecord } from '@/lib/shared/utils';
import type { AuthConfig, GrpcRequest, KeyValue, McpRequest, SseRequest } from '@/types';

/** An explicit refusal: nothing may connect. `error` is user-facing. */
export interface ConnectRefusal {
  ok: false;
  error: string;
}

export type ConnectResult<T> = ({ ok: true } & T) | ConnectRefusal;

/** The resolution scope a connect reads; build once per connect attempt. */
export type ConnectScope = RequestScope;

/** Scope of the ACTIVE request: full Variable scope + the env store's pass. */
export function createConnectScope(): ConnectScope {
  const { values, secretVariables, sendSecretNames, collectionId } =
    buildActiveRequestVariableResolution();
  return {
    values,
    secretVariables,
    secretNames: sendSecretNames,
    // Pinned now: a connect resolves fields after awaits, when another tab
    // (another collection's environment) may be active.
    resolveVariables: collectionScopedResolver(collectionId),
  };
}

class ConnectRefused extends Error {}

const SECRET_REFUSAL =
  'A variable used here is stored as a desktop secret, which live connections cannot resolve yet. Use an inline variable value instead.';

/**
 * Where a desktop-secret token may go: `defer` collects the names main will
 * resolve (desktop WebSocket); without it the field is refused with `refusal`.
 */
interface SecretPolicy {
  defer?: Set<string>;
  refusal?: string;
}

/** The one resolver call site; every connect field goes through here. */
function resolveField(
  scope: ConnectScope,
  text: string,
  field?: string,
  policy: SecretPolicy = {}
): string {
  const resolved = resolveRequestScopeText(text, scope, field);
  const secrets = scope.secretVariables;
  if (!secrets) return resolved;
  const isHandle = (name: string) => Object.hasOwn(secrets, name);
  if (!referencesSecretVariable(resolved, isHandle)) return resolved;
  // resolveRequestScopeText refused any token a value brought in, so each one
  // left here was written in this field: main may resolve it.
  if (!policy.defer) throw new ConnectRefused(policy.refusal ?? SECRET_REFUSAL);
  for (const { name } of scanVariableTokens(resolved)) if (isHandle(name)) policy.defer.add(name);
  return resolved;
}

/** Run `build`; a refusal or a thrown resolver error becomes a refusal result. */
function guarded<T>(build: () => ConnectResult<T>): ConnectResult<T> {
  try {
    return build();
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function resolveHeaders(
  scope: ConnectScope,
  headers: KeyValue[],
  policy?: SecretPolicy
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(keyValuePairsToRecord(headers))) {
    out[key] = resolveField(scope, value, `header "${key}"`, policy);
  }
  return out;
}

/**
 * Display-only resolution (host labels, OAuth status lookups). Never refuses:
 * on any failure the template text is returned unchanged.
 */
export function previewConnectText(
  text: string,
  scope: ConnectScope = createConnectScope()
): string {
  try {
    return resolveField(scope, text);
  } catch {
    return text;
  }
}

/**
 * The URL to show for a connection (log rows, Frames, Timeline, exports):
 * secret-variable values and a query-placed credential are masked.
 */
function displayUrlOf(
  url: string,
  scope: ConnectScope,
  credentialParams: Record<string, string>
): string {
  const values = { ...scope.values };
  const names = [...(scope.secretNames ?? [])];
  for (const [key, value] of Object.entries(credentialParams)) {
    const name = `credential:${key}`;
    names.push(name);
    values[name] = value;
  }
  const mask = secretValueMasker(names, values, (text) => resolveRequestScopeText(text, scope));
  return redactUrlCredentialsForStorage(mask(url));
}

export interface SseConnectSpec {
  url: string;
  /** `url` with its secrets masked, for anything the user can see or export. */
  displayUrl: string;
  headers: Record<string, string>;
  /** Auth-added header names, removed on a redirect to another origin. */
  stripOnOriginChange: string[];
  /** Auth of the request or its folders goes out, as a header or in the query. */
  credentialed: boolean;
}

/**
 * Own configured auth wins; otherwise folder/Collection auth is inherited.
 * Sign-at-wire types (sigv4/oauth1/wsse/digest/ntlm) are refused: an SSE
 * transport signs nothing, and connecting anonymously would hide that.
 */
export function resolveSseConnect(
  request: SseRequest,
  scope: ConnectScope = createConnectScope()
): ConnectResult<SseConnectSpec> {
  return guarded<SseConnectSpec>(() => {
    const blocked = postmanSendBlockedReason(request);
    if (blocked) return { ok: false, error: blocked };
    const inherited = resolveInheritedAuthFor(request);
    const effective = inherited ? withEffectiveAuth(request, inherited.auth) : request;

    const resolve = (text: string) => resolveField(scope, text);
    const headers = resolveHeaders(scope, request.headers);
    // Header-based auth (basic/bearer/api-key/oauth2), already resolved.
    const unsupported = sseUnsupportedAuthError(effective.auth);
    if (unsupported) return { ok: false, error: unsupported };
    const auth = effective.auth && withNewestToken(resolveAuthVariables(effective.auth, resolve));
    const credential = buildAuthCredential(auth);
    if (credential.requiresMainSideApply) {
      return {
        ok: false,
        error:
          'This auth uses a keychain-stored or external secret, which SSE connections cannot apply yet. Enter the credential inline, or set auth on this request.',
      };
    }
    Object.assign(headers, credential.headers);

    // Enabled query params plus any query-placed auth credential.
    const url = withConnectionQuery(
      withStreamScheme(resolveField(scope, request.url, 'URL')),
      request.params
        .filter((p) => p.enabled !== false && p.key)
        .map((p) => [resolveField(scope, p.key), resolveField(scope, p.value)] as const),
      credential.params
    );
    return {
      ok: true,
      url,
      displayUrl: displayUrlOf(url, scope, credential.params),
      headers,
      stripOnOriginChange: authHeaderNames(auth),
      credentialed: effective.auth !== undefined && effective.auth.type !== 'none',
    };
  });
}

export interface WebSocketConnectSpec {
  url: string;
  /** `url` with its secrets masked, for anything the user can see or export. */
  displayUrl: string;
  /** Resolved handshake headers, auth headers included (empty when none). */
  headers: Record<string, string>;
  /** Resolved subprotocols; absent when none are configured. */
  protocols?: string[];
  /**
   * Desktop only: SecretRefs of the secret variables whose tokens the URL,
   * headers, subprotocols or auth still hold; Electron main resolves them.
   */
  secretVariables?: Record<string, SecretValue>;
  /**
   * Header auth whose secret only the desktop main process can read (keychain
   * handle or external ref): it resolves and applies it to the handshake.
   */
  mainSideAuth?: AuthConfig;
  /**
   * Auth applies to this handshake (own or inherited), so a cleartext `ws://`
   * connect must confirm even when no header name looks like a credential.
   */
  credentialed: boolean;
}

/**
 * WebSocket handshake URL + headers, resolved with the full active scope, plus
 * the connection's auth (#894): its own, or the folder / collection auth the
 * saved item inherits. Header auth becomes handshake headers (an API key in the
 * query goes on the URL); sign-at-wire auth is refused, since an upgrade
 * request has nothing to sign.
 */
export function resolveWebSocketConnect(
  connection: {
    url: string;
    headers: KeyValue[];
    protocols?: readonly string[];
    auth?: AuthConfig;
    savedRequestId?: string;
  },
  scope: ConnectScope = createConnectScope(),
  desktop: boolean = hasCapability('websocket.auth')
): ConnectResult<WebSocketConnectSpec> {
  return guarded<WebSocketConnectSpec>(() => {
    const own: AuthConfig = connection.auth ?? { type: 'none' };
    const requestId = savedItemRequestId(connection.savedRequestId);
    // The Postman send guard (#1232) refuses as for SSE and HTTP, instead of
    // opening the handshake without the folder's auth.
    const blocked = requestId ? postmanSendBlockedReason({ id: requestId, auth: own }) : undefined;
    if (blocked) return { ok: false, error: blocked };
    const inherited = requestId ? resolveInheritedAuthFor({ id: requestId, auth: own }) : undefined;
    const effective = resolveEffectiveAuth(own, inherited?.auth);
    const unsupported = websocketUnsupportedAuthError(effective);
    if (unsupported) return { ok: false, error: unsupported };

    // Desktop: secret-variable tokens stay for main (#890); web refuses them.
    const deferred = new Set<string>();
    const policy: SecretPolicy = desktop
      ? { defer: deferred }
      : {
          refusal:
            'A variable used here is stored as a desktop secret, which only the Restura desktop app can resolve for a WebSocket connection.',
        };
    const resolvedUrl = resolveField(scope, connection.url, 'URL', policy);
    // Adding a query credential re-serializes the URL, which would encode a token
    // left in it for main ({{tok}} to %7B%7Btok%7D%7D): main adds it instead.
    const urlDeferred = deferred.size > 0;
    // A token left in the URL may hold the scheme itself, so only a finished
    // URL gets the default one.
    const url = urlDeferred ? resolvedUrl : withWebSocketScheme(resolvedUrl);
    // An entry that resolves to nothing is dropped, as in the CLI.
    const { headers, protocols } = mergeWsSubprotocols(
      resolveHeaders(scope, connection.headers, policy),
      (connection.protocols ?? [])
        .map((p) => resolveField(scope, p, 'subprotocol', policy))
        .filter(Boolean)
    );
    const authDeferred = new Set<string>();
    const auth = withNewestToken(
      resolveAuthVariables(effective, (text) =>
        resolveField(scope, text, 'auth', desktop ? { defer: authDeferred } : policy)
      )
    );
    for (const name of authDeferred) deferred.add(name);
    const secretVariables = pickSecretRefs(scope, deferred);
    const extra = {
      ...(protocols.length > 0 ? { protocols } : {}),
      ...(secretVariables ? { secretVariables } : {}),
    };
    const credential = buildAuthCredential(auth);
    // A desktop secret on a ws:// handshake goes in cleartext too: confirm it.
    const credentialed = auth.type !== 'none' || deferred.size > 0;
    // A secret-variable token in a credential is applied by main too: Basic
    // must encode the resolved value, not the token.
    const queryNeedsMain = urlDeferred && Object.keys(credential.params).length > 0;
    if (credential.requiresMainSideApply || authDeferred.size > 0 || queryNeedsMain) {
      if (!desktop) {
        return {
          ok: false,
          error:
            'This auth uses a keychain-stored or external secret, which only the Restura desktop app can apply to a WebSocket handshake.',
        };
      }
      return {
        ok: true,
        url,
        displayUrl: displayUrlOf(url, scope, {}),
        headers,
        credentialed,
        mainSideAuth: pickHeaderAuth(auth),
        ...extra,
      };
    }
    mergeAuthHeaders(headers, credential.headers);
    const finalUrl = withConnectionQuery(url, [], credential.params);
    return {
      ok: true,
      url: finalUrl,
      displayUrl: displayUrlOf(finalUrl, scope, credential.params),
      headers,
      credentialed,
      ...extra,
    };
  });
}

/** The SecretRefs for `names`, or undefined when there are none. */
function pickSecretRefs(
  scope: ConnectScope,
  names: ReadonlySet<string>
): Record<string, SecretValue> | undefined {
  if (names.size === 0 || !scope.secretVariables) return undefined;
  const refs: Record<string, SecretValue> = {};
  for (const name of names) refs[name] = scope.secretVariables[name] as SecretValue;
  return refs;
}

export interface McpConnectSpec {
  url: string;
  transport: McpRequest['transport'];
  headers: Record<string, string>;
  mainSideAuth?: NonNullable<ReturnType<typeof buildMcpConnectAuth> & { ok: true }>['mainSideAuth'];
  /** Resolved launch config; only for the stdio transport. */
  stdio?: McpClientStdioOptions;
}

/**
 * MCP url, headers, auth (inline on web, main-resolved on desktop) and, for
 * stdio, the launch. Unappliable auth fails closed — an anonymous connect or
 * conformance probe would report misleading 401s.
 */
export function resolveMcpConnect(
  request: McpRequest,
  scope: ConnectScope = createConnectScope(),
  desktop: boolean = isElectron()
): ConnectResult<McpConnectSpec> {
  return guarded<McpConnectSpec>(() => {
    const blocked = postmanSendBlockedReason(request);
    if (blocked) return { ok: false, error: blocked };
    const resolve = (text: string) => resolveField(scope, text);
    const auth = buildMcpConnectAuth({
      auth: request.auth,
      inherited: resolveInheritedAuthFor(request),
      headers: resolveHeaders(scope, request.headers),
      resolve,
      desktop,
    });
    if (!auth.ok) return { ok: false, error: auth.error };
    return {
      ok: true,
      url: resolveField(scope, request.url, 'URL'),
      transport: request.transport,
      headers: auth.headers,
      ...(auth.mainSideAuth ? { mainSideAuth: auth.mainSideAuth } : {}),
      ...(request.transport === 'stdio' ? { stdio: buildStdioLaunch(request.stdio, resolve) } : {}),
    };
  });
}

export interface GrpcReflectionConnectSpec {
  url: string;
  credentials?: ReflectionCredentials;
}

/**
 * Reflection endpoint + the metadata/auth a call would send. `request` is
 * optional (a bare URL probe has no metadata or auth).
 *
 * Auto-discover runs when a tab opens or its URL changes, so `inheritAuth` stays
 * off unless the user asked: an ancestor's credential must not go to a URL
 * nobody chose to call. The request's own auth is not gated by this.
 */
export function resolveGrpcReflectionConnect(
  rawUrl: string,
  request?: GrpcRequest,
  options: { inheritAuth?: boolean } = {},
  scope: ConnectScope = createConnectScope()
): ConnectResult<GrpcReflectionConnectSpec> {
  return guarded<GrpcReflectionConnectSpec>(() => {
    const resolve = (text: string) => resolveField(scope, text);
    const url = resolveField(scope, rawUrl, 'URL');
    if (!request) return { ok: true, url };
    const blocked = postmanSendBlockedReason(request);
    if (blocked) return { ok: false, error: blocked };
    const inherited = options.inheritAuth ? resolveInheritedAuthFor(request) : undefined;
    const effective = inherited ? withEffectiveAuth(request, inherited.auth) : request;
    const resolved = effective.auth
      ? { ...effective, auth: withNewestToken(resolveAuthVariables(effective.auth, resolve)) }
      : effective;
    return { ok: true, url, credentials: reflectionCredentialsFor(resolved, resolve) };
  });
}
