import type { FormField, ProxyBodyType } from './body-builder';

/**
 * Local mirror of `SecretValue` from `shared/secrets/secret-ref.ts`. When that
 * type changes, this must move in lockstep — it's two declarations of the same
 * wire shape.
 */
export type ProtocolSecretRef =
  | { kind: 'inline'; value: string }
  | { kind: 'handle'; id: string; label?: string }
  | {
      /** A provider-owned reference; resolved only by a trusted runtime. */
      kind: 'external';
      provider: 'aws-secrets-manager' | 'google-secret-manager' | 'azure-key-vault';
      /** Platform-owned profile; never carries credentials in a collection. */
      profileId: string;
      /** Provider secret name/path (not the resolved value). */
      secretId: string;
      /** Provider version, stage, or key selector. */
      selector?: string;
      /** Renderer-safe human-readable description. */
      label?: string;
    };

export type ProtocolSecretValue = string | ProtocolSecretRef;

/**
 * Auth configuration consumed by the shared protocol core.
 *
 * This is a structural subset of `AuthConfig` from `src/types/index.ts`. It
 * lives here (rather than being imported from `@/types`) so the shared core
 * has no compile-time dependency on the renderer source tree — keeping the
 * Worker bundle and Electron build self-contained.
 *
 * Sign-at-wire auth (currently AWS SigV4) is applied by `applyAuth` against
 * the exact body bytes the upstream receives. Other auth types (Bearer,
 * Basic, API-key, OAuth2) are still applied by the renderer before the
 * request reaches the proxy — they don't depend on wire-byte fidelity.
 */
export type ProtocolAuthType =
  | 'none'
  | 'basic'
  | 'bearer'
  | 'api-key'
  | 'oauth2'
  | 'digest'
  | 'aws-signature'
  | 'oauth1'
  | 'ntlm'
  | 'wsse';

export interface ProtocolAuthConfig {
  type: ProtocolAuthType;
  awsSignature?: {
    accessKey: string;
    secretKey: ProtocolSecretValue;
    region: string;
    service: string;
  };
  oauth1?: {
    consumerKey: string;
    consumerSecret: ProtocolSecretValue;
    accessToken?: ProtocolSecretValue;
    accessTokenSecret?: ProtocolSecretValue;
    signatureMethod?: 'HMAC-SHA1' | 'HMAC-SHA256' | 'PLAINTEXT';
    realm?: string;
    nonce?: string;
    timestamp?: string;
    addParamsToBody?: boolean;
  };
  ntlm?: {
    username: string;
    password: ProtocolSecretValue;
    domain?: string;
    workstation?: string;
  };
  wsse?: {
    username: string;
    password: ProtocolSecretValue;
    passwordType?: 'PasswordDigest' | 'PasswordText';
  };
  /** Digest (RFC 7616) — answered by one retry after a 401 challenge; see digest-auth.ts. */
  digest?: {
    username: string;
    password: ProtocolSecretValue;
  };
  // Other auth shapes (basic/bearer/apiKey/oauth2) intentionally omitted —
  // the shared core only acts on `aws-signature`, `oauth1`, `ntlm`, `wsse`, `digest`.
  // Passing through unknown auth types is a no-op.
}

/**
 * Per-request redirect policy. Mirrors RequestSettings fields in
 * src/types/index.ts — duplicated here to keep `shared/protocol/` decoupled
 * from the renderer's type tree (per CLAUDE.md). When the renderer's type
 * changes, this must move in lockstep.
 */
export interface RedirectPolicy {
  followOriginalMethod?: boolean;
  followAuthHeader?: boolean;
  stripReferer?: boolean;
  maxRedirects?: number;
  /** Header names removed on a redirect to another origin, beyond the built-in set. */
  stripOnOriginChange?: string[];
}

export interface RequestSpec {
  method: string;
  url: string;
  headers?: Record<string, string>;
  params?: Record<string, string>;
  bodyType?: ProxyBodyType;
  data?: string;
  formData?: FormField[];
  timeout?: number;
  /**
   * Per-request redirect policy. Threaded into the shared redirect-follower.
   * Absent means default behaviour (cross-origin strip Authorization/Cookie/
   * Proxy-Authorization, downgrade 301/302 non-HEAD to GET, max 5 hops).
   */
  redirectPolicy?: RedirectPolicy;
  /**
   * If false, do NOT WHATWG-normalise the wire URL — emit `spec.url` raw.
   * `params` (auth-added credentials, materialized secrets) are still appended
   * fully percent-encoded: they are opaque data, not typed text. Validation still parses
   * the URL (SSRF guards bind on the parsed host/scheme). Default true
   * (current behaviour).
   *
   * The OFF case is a foot-gun: validator sees the canonicalised URL while
   * the upstream sees the raw bytes. Only the path/query bytes can differ
   * (host/scheme are caught by validation), so this is acceptable as an
   * explicit opt-in for upstreams that reject %-encoded special chars.
   */
  encodeUrl?: boolean;
  /**
   * Auth that requires sign-at-wire fidelity (AWS SigV4 hashes the body bytes,
   * so the signature must be computed against the exact bytes the fetcher sends
   * — not a renderer-side reconstruction the worker may transform).
   *
   * Bearer / Basic / API-key / OAuth2 are still applied by the renderer before
   * the request reaches the proxy; they don't depend on wire-byte fidelity.
   * Callers still send them, as a bare `{ type }` at least: any non-`none`
   * type tells the core that auth is configured, so `user:pass@` in the URL
   * is never turned into `Authorization: Basic` (see `moveUrlUserinfo`).
   */
  auth?: ProtocolAuthConfig;
  /**
   * Correlation id threaded renderer → Fetcher → upstream. Surfaces in:
   *   - the outbound `x-restura-request-id` header (sent upstream),
   *   - the Worker `c.var.requestId` (logged via tail),
   *   - the Electron `request-logger` JSONL,
   *   - the renderer's DiskTab UI.
   *
   * If absent at execute time, executors mint one with `crypto.randomUUID()`
   * so every span has a key. Stable per request; do not re-mint on retry.
   */
  requestId?: string;
}

/** Standard header name for the correlation id. Lowercase per HTTP/2 norms. */
export const REQUEST_ID_HEADER = 'x-restura-request-id';

/**
 * Mint a request id if the spec doesn't already carry one. Returns the
 * existing id when present so retries/redirects keep the same correlation
 * across hops.
 */
export function ensureRequestId(spec: Pick<RequestSpec, 'requestId'>): string {
  if (spec.requestId) return spec.requestId;
  // crypto.randomUUID() is available in Worker, Electron main (Node ≥ 19),
  // and the renderer (secure context). No polyfill needed.
  return crypto.randomUUID();
}

export interface NormalizedResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  /**
   * Every `Set-Cookie` header field, one entry each (RFC 6265 §3 — never
   * folded). `headers` is a flat string map and can only hold one/joined
   * value; this is the authoritative list for cookie jars and the Headers
   * view. Absent when the response set no cookies.
   */
  setCookies?: string[];
  /**
   * The URL of the final response, when redirects were followed (absent when
   * the first response was final). A cookie jar stores `setCookies` against
   * this URL, not the one requested.
   */
  finalUrl?: string;
  /**
   * Every response in a followed redirect chain that set cookies, in order, with
   * the URL that sent it — 3xx hops included, the final response last. A cookie
   * jar stores each hop's cookies against its own URL. Absent when no redirect
   * was followed.
   */
  cookieHops?: Array<{ url: string; setCookies: string[] }>;
  body: string;
  size: number;
  /**
   * How `body` is encoded. Absent (or 'utf8') means `body` is the response text
   * as-is. 'base64' means the upstream returned a binary content type and `body`
   * is the base64 of the raw bytes — the renderer must decode before use (e.g.
   * to build a `data:` URL for image preview). `size` is the decoded byte count.
   */
  bodyEncoding?: 'base64';
  /**
   * Negotiated ALPN protocol when known. The Worker doesn't have direct ALPN
   * visibility (the runtime negotiates), so this is populated only by Electron
   * (via undici) and surfaced informationally in the response viewer.
   */
  negotiatedAlpn?: 'h1.1' | 'h2' | 'h3';
  /**
   * Human-readable notice about how the body was (not) decoded — e.g. an
   * unsupported Content-Encoding left the bytes raw. Populated by Electron's
   * undici fetcher; the response viewer shows it above the body.
   */
  bodyNotice?: string;
  /** Timing breakdown measured by the shared proxy (see ResponseTimings). */
  timings?: ResponseTimings;
}

export interface FetcherRequest {
  url: string;
  method: string;
  /**
   * Headers for the outgoing request. The shared protocol's first hop passes a
   * `Record<string, string>` (post-`sanitizeRequestHeaders`). The redirect
   * follower passes a `Headers` instance on subsequent hops because rebuilding
   * a stripped-credentials map is cleaner against the standard API. Fetchers
   * forward this to native `RequestInit.headers` / undici `headers` — both
   * accept `HeadersInit` so either shape is wire-equivalent.
   */
  headers: Record<string, string> | Headers;
  body: BodyInit | undefined;
  signal: AbortSignal;
  /**
   * Hook for backend-specific extensions. Electron passes its proxy / mTLS / interceptor
   * config through here without the shared core caring. Worker fetcher ignores it.
   */
  backendOptions?: unknown;
}

export interface FetcherResponse {
  status: number;
  statusText: string;
  headers: Headers | Record<string, string | string[]>;
  /**
   * Buffered text body. For streaming responses, use the optional `body`
   * stream instead — the two are mutually exclusive (the body reads once).
   */
  text: () => Promise<string>;
  /**
   * Buffered raw bytes. The buffered path prefers the `body` stream (read
   * with a byte cap so an oversized body is rejected before it is held in
   * memory) and uses this only when a runtime does not surface `body`.
   * Consumes the body once, same as `text()`.
   */
  arrayBuffer?: () => Promise<ArrayBuffer>;
  contentLengthHeader: string | null;
  /**
   * Optional access to the raw response stream. When present, the shared core
   * may choose to stream-through instead of buffering via text(). Streaming
   * consumers MUST NOT also call text() on the same response (the body can
   * only be read once). Populated by fetchers that support streaming
   * (Worker fetch is always streamable; Electron's undici fetcher exposes it).
   */
  body?: ReadableStream<Uint8Array> | null;
  /** Negotiated ALPN for this response. Populated by Electron's undici fetcher. */
  negotiatedAlpn?: 'h1.1' | 'h2' | 'h3';
  /** See NormalizedResponse.bodyNotice. Set when the fetcher couldn't decode the body. */
  bodyNotice?: string;
  /**
   * Connection phases of the final hop, when the fetcher can observe them
   * (Electron's direct connections). Absent for runtimes that hide sockets
   * (Workers) and for proxied connections, where they'd describe the proxy.
   */
  connectionTimings?: ConnectionTimings;
}

/** Milliseconds spent establishing the connection for the final hop. */
export interface ConnectionTimings {
  /** DNS lookup. */
  dns?: number;
  /** TCP connect, plus the TLS handshake for HTTPS. */
  connect?: number;
}

/** Where the time of a request went, in milliseconds. */
export interface ResponseTimings extends ConnectionTimings {
  /** Request start to response headers (includes connect and any redirects). */
  ttfb: number;
  /** Response headers to the end of the body. */
  download: number;
}

export type Fetcher = (req: FetcherRequest) => Promise<FetcherResponse>;

export interface ProtocolErrorPayload {
  error: string;
  status?: number;
}

export type ExecuteResult =
  | { ok: true; response: NormalizedResponse }
  | { ok: false; status: number; payload: ProtocolErrorPayload };
