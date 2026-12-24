// Sign-at-wire auth signers — pure Web Crypto / pure JS, runs in both Worker
// and Electron environments. Adapted from the legacy renderer-side awsSigV4.ts.
//
// Why sign-at-wire:
//   - AWS SigV4 hashes the body bytes; if the renderer signs a reconstructed
//     body and the worker (or any intermediary) re-encodes it (e.g. multipart
//     boundary regenerated, JSON whitespace normalised), the upstream sees a
//     payload hash mismatch and returns SignatureDoesNotMatch.
//   - OAuth 1.0a's signature includes the request URL (with query params),
//     method, and — for an application/x-www-form-urlencoded body — its fields.
//     Signing inside the proxy guarantees the URL we sign is the URL we send.
//   - WSSE doesn't depend on the body, but living next to the others keeps
//     the auth pipeline in one place.
//
// Signing inside the proxy — after body construction, before the fetcher —
// keeps the renderer ignorant of wire-byte details and centralises the auth
// pipeline so Electron + Worker behave identically.

import { buildOAuth1Header } from './oauth1-signer';
import { isProtocolSecretHandle } from './secret-value-schema';
import type { ProtocolAuthConfig, ProtocolSecretValue } from './types';
import { buildWsseHeader } from './wsse-header';

/**
 * Resolves a ProtocolSecretValue to plaintext. Default behaviour:
 *  - plain string → returned as-is
 *  - `{kind:'inline', value}` → value
 *  - `{kind:'handle', id}` → throws (Worker has no keychain; Electron passes
 *    `unwrapSecretValueMain` as the resolver to look up handles)
 */
export type SecretResolver = (value: ProtocolSecretValue | undefined) => string;

/** Default resolver — inline-only. Throws on handle so the Worker fails loudly. */
export const inlineOnlySecretResolver: SecretResolver = (value) => {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  if (isProtocolSecretHandle(value)) {
    throw new Error(
      'Secret handle encountered at sign-at-wire boundary but no resolver was supplied — ' +
        'this typically means the Worker is processing a desktop-only handle. Use the desktop app.'
    );
  }
  if (value.kind === 'external') {
    throw new Error(
      'External secret encountered at sign-at-wire boundary but no trusted provider resolver was supplied.'
    );
  }
  return value.value;
};

export interface ApplyAuthArgs {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: BodyInit | undefined;
  /**
   * Resolves SecretValue fields to plaintext. Electron passes
   * `unwrapSecretValueMain`; Worker omits this (or passes `inlineOnlySecretResolver`)
   * so handles throw rather than silently signing with empty creds.
   */
  resolveSecret?: SecretResolver;
  /**
   * Optional override for the AWS SigV4 signing step. Electron passes a signer
   * backed by the official `@smithy/signature-v4` (Node-only); the Worker omits
   * this and falls back to the built-in pure-Web-Crypto `signSigV4` so the
   * Worker bundle stays free of the AWS SDK.
   */
  sigV4Signer?: SigV4Signer;
}

export interface AppliedAuth {
  /** Headers to merge into the outbound request. */
  headers: Record<string, string>;
}

/** Credentials + scope for an AWS SigV4 signature. */
export interface SigV4Credentials {
  accessKey: string;
  secretKey: string;
  region: string;
  service: string;
  /** Temporary-credential token; sent and signed as `x-amz-security-token`. */
  sessionToken?: string;
  /**
   * Normalise the path and URI-encode it again for the canonical URI, as every
   * AWS service except S3 expects (e.g. Bedrock model ids containing `:`).
   * Defaults from `service` ({@link isS3SigningService}); set it only to
   * override that.
   */
  doubleEncodePath?: boolean;
}

/**
 * Produces the SigV4 auth headers (Authorization, x-amz-date, …) for a request.
 * The built-in `signSigV4` implements this with Web Crypto; Electron may inject
 * an `@smithy/signature-v4`-backed implementation via {@link ApplyAuthArgs}.
 */
export type SigV4Signer = (
  args: ApplyAuthArgs,
  creds: SigV4Credentials
) => Promise<Record<string, string>>;

// ---------------------------------------------------------------------------
// Crypto primitives (Web Crypto only — no Node Buffer required)
// ---------------------------------------------------------------------------

const UNSIGNED_PAYLOAD_HASH = 'UNSIGNED-PAYLOAD';
/** SHA-256 of zero bytes: the payload hash of a request with no body. */
const EMPTY_BODY_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function bufToHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256HexFromBytes(bytes: Uint8Array): Promise<string> {
  // Crypto requires a fresh ArrayBuffer view; passing the Uint8Array's underlying
  // buffer can include unrelated bytes if it's a sub-view. Slice first.
  const view = bytes.slice();
  const hash = await crypto.subtle.digest('SHA-256', view);
  return bufToHex(hash);
}

async function sha256HexFromString(s: string): Promise<string> {
  const bytes = new TextEncoder().encode(s);
  return sha256HexFromBytes(bytes);
}

async function hmacSha256(key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
  const keyBuf = key instanceof Uint8Array ? (key.slice().buffer as ArrayBuffer) : key;
  const importedKey = await crypto.subtle.importKey(
    'raw',
    keyBuf,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return crypto.subtle.sign('HMAC', importedKey, new TextEncoder().encode(data));
}

async function deriveSigningKey(
  secretKey: string,
  date: string,
  region: string,
  service: string
): Promise<ArrayBuffer> {
  const encoder = new TextEncoder();
  const kDate = await hmacSha256(encoder.encode(`AWS4${secretKey}`), date);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

// ---------------------------------------------------------------------------
// Body → bytes for hashing
// ---------------------------------------------------------------------------

/**
 * Hash the request body for use in the SigV4 canonical request.
 *
 * Returns `UNSIGNED-PAYLOAD` for body shapes whose wire encoding is not
 * deterministic at this stage (FormData generates a fresh boundary at fetch
 * time, ReadableStream is consumed once). AWS supports unsigned payloads
 * via the `x-amz-content-sha256: UNSIGNED-PAYLOAD` header for streaming /
 * multipart use cases, so this preserves functionality at the cost of a
 * slightly weaker integrity guarantee for those shapes.
 */
async function hashBody(body: BodyInit | undefined): Promise<string> {
  if (body === undefined || body === null) {
    return sha256HexFromString('');
  }
  if (typeof body === 'string') {
    return sha256HexFromString(body);
  }
  // ArrayBufferView (Uint8Array and other TypedArrays). We use ArrayBuffer.isView
  // rather than `instanceof Uint8Array` because cross-realm TypedArrays (e.g.
  // produced by TextEncoder under jsdom vs the test runtime) can fail an
  // instanceof check while still being valid Uint8Arrays structurally.
  if (ArrayBuffer.isView(body)) {
    const view = body as ArrayBufferView;
    return sha256HexFromBytes(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  }
  if (body instanceof ArrayBuffer) {
    return sha256HexFromBytes(new Uint8Array(body));
  }
  // FormData / Blob / URLSearchParams / ReadableStream — wire encoding isn't
  // accessible here without consuming/serialising. Fall back to UNSIGNED-PAYLOAD.
  return UNSIGNED_PAYLOAD_HASH;
}

// ---------------------------------------------------------------------------
// SigV4 canonical request + string-to-sign + signature
// ---------------------------------------------------------------------------

export async function signSigV4(
  args: Pick<ApplyAuthArgs, 'method' | 'url' | 'headers' | 'body'> & {
    /**
     * Sign `x-amz-content-sha256: UNSIGNED-PAYLOAD` instead of the body hash:
     * for a body that isn't known when the headers are signed (a gRPC stream,
     * #1098), and for services that don't support payload signing (VPC Lattice).
     */
    unsignedPayload?: boolean;
    /**
     * The `host` to sign when the wire value differs from `URL.host`: Node's
     * HTTP/2 client always sends the port in `:authority` (`host:443`), which
     * `URL.host` drops for a default port (#1098).
     */
    authority?: string;
  },
  creds: SigV4Credentials
): Promise<Record<string, string>> {
  if (!creds.accessKey || !creds.secretKey || !creds.region || !creds.service) {
    throw new Error('AWS SigV4 requires accessKey, secretKey, region, and service');
  }

  const parsedUrl = new URL(args.url);
  const now = new Date();
  // ISO 8601 basic format: 20060102T150405Z (no dashes / colons / millis).
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);

  const bodyHash = args.unsignedPayload ? UNSIGNED_PAYLOAD_HASH : await hashBody(args.body);

  // Build canonical headers (must be sorted, lowercase keys, trimmed values).
  // host + x-amz-date + x-amz-content-sha256 are always part of the signed set.
  // Use `host` (not `hostname`) so a non-default port is included — the signed
  // value must match the wire `Host` header, which carries the port (e.g.
  // `localhost:8080`). URL.host omits the port only for default 80/443.
  const canonicalHeadersMap: Record<string, string> = {
    host: args.authority ?? parsedUrl.host,
    'x-amz-content-sha256': bodyHash,
    'x-amz-date': amzDate,
    ...(creds.sessionToken ? { 'x-amz-security-token': creds.sessionToken } : {}),
  };

  for (const [k, v] of Object.entries(args.headers)) {
    const lk = k.toLowerCase();
    if (!isUnsignableSigV4Header(lk) && !(lk in canonicalHeadersMap)) {
      canonicalHeadersMap[lk] = canonicalSigV4HeaderValue(v);
    }
  }

  const sortedHeaderKeys = Object.keys(canonicalHeadersMap).sort();
  const canonicalHeaders = `${sortedHeaderKeys.map((k) => `${k}:${canonicalHeadersMap[k]}`).join('\n')}\n`;
  const signedHeaders = sortedHeaderKeys.join(';');

  // Canonical query string (AWS SigV4): RFC 3986-encode key and value, then
  // sort by encoded key and, for repeated keys, by encoded value — both in
  // code-unit order (not locale order), as @smithy/signature-v4 does.
  const queryParams = Array.from(parsedUrl.searchParams, ([k, v]): [string, string] => [
    encodeRfc3986(k),
    encodeRfc3986(v),
  ])
    .sort(([ak, av], [bk, bv]) => compareCodeUnits(ak, bk) || compareCodeUnits(av, bv))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  // The method goes in exactly as it is sent (#857): RFC 9110 methods are
  // case-sensitive, extension tokens go out verbatim, and AWS (like
  // @smithy/signature-v4 on desktop) canonicalises the received method as-is.
  // Known methods are already upper-cased by normalizeHttpMethod upstream.
  const canonicalRequest = [
    args.method,
    canonicalSigV4Uri(
      parsedUrl.pathname || '/',
      creds.doubleEncodePath ?? !isS3SigningService(creds.service)
    ),
    queryParams,
    canonicalHeaders,
    signedHeaders,
    bodyHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${creds.region}/${creds.service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256HexFromString(canonicalRequest),
  ].join('\n');

  const signingKey = await deriveSigningKey(
    creds.secretKey,
    dateStamp,
    creds.region,
    creds.service
  );
  const signatureBytes = await hmacSha256(signingKey, stringToSign);
  const signature = bufToHex(signatureBytes);

  return {
    Authorization: `AWS4-HMAC-SHA256 Credential=${creds.accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Content-Sha256': bodyHash,
    ...(creds.sessionToken ? { 'X-Amz-Security-Token': creds.sessionToken } : {}),
  };
}

/** SigV4 query-string presigning caps `X-Amz-Expires` at 7 days. */
export const MAX_PRESIGN_EXPIRES_SECONDS = 7 * 24 * 60 * 60;

export interface PresignSigV4Options {
  /** Lifetime in seconds, 1 to {@link MAX_PRESIGN_EXPIRES_SECONDS}. */
  expiresIn: number;
  /** Signing time; defaults to now. Injected by tests (AWS example vectors). */
  now?: Date;
  /**
   * Payload hash in the canonical request: `UNSIGNED-PAYLOAD` (the S3 rule,
   * default) or the SHA-256 of an empty body, which AWS MSK IAM tokens use
   * (`@smithy/signature-v4` presigns a body-less request that way).
   */
  payloadHash?: 'unsigned' | 'empty-body';
}

/**
 * Query-string (presigned URL) SigV4: the signature and credential scope go
 * in the query, only `host` is signed and the payload is `UNSIGNED-PAYLOAD`
 * (unless `payloadHash` says otherwise), as the S3 "Authenticating Requests:
 * Using Query Parameters" spec defines.
 * The returned URL is a bearer credential for its lifetime: never log it.
 */
export async function presignSigV4Url(
  args: { method: string; url: string },
  creds: SigV4Credentials,
  options: PresignSigV4Options
): Promise<string> {
  if (!creds.accessKey || !creds.secretKey || !creds.region || !creds.service) {
    throw new Error('AWS SigV4 requires accessKey, secretKey, region, and service');
  }
  const { expiresIn } = options;
  if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > MAX_PRESIGN_EXPIRES_SECONDS) {
    throw new Error('Presigned URL expiry must be between 1 second and 7 days');
  }
  const parsedUrl = new URL(args.url);
  const amzDate = (options.now ?? new Date()).toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${creds.region}/${creds.service}/aws4_request`;

  const params: Array<[string, string]> = Array.from(parsedUrl.searchParams);
  params.push(
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${creds.accessKey}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expiresIn)],
    ['X-Amz-SignedHeaders', 'host']
  );
  if (creds.sessionToken) params.push(['X-Amz-Security-Token', creds.sessionToken]);
  const canonicalQuery = params
    .map(([k, v]): [string, string] => [encodeRfc3986(k), encodeRfc3986(v)])
    .sort(([ak, av], [bk, bv]) => compareCodeUnits(ak, bk) || compareCodeUnits(av, bv))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  const canonicalRequest = [
    args.method,
    canonicalSigV4Uri(
      parsedUrl.pathname || '/',
      creds.doubleEncodePath ?? !isS3SigningService(creds.service)
    ),
    canonicalQuery,
    `host:${parsedUrl.host}\n`,
    'host',
    options.payloadHash === 'empty-body' ? EMPTY_BODY_HASH : UNSIGNED_PAYLOAD_HASH,
  ].join('\n');
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256HexFromString(canonicalRequest),
  ].join('\n');
  const signingKey = await deriveSigningKey(
    creds.secretKey,
    dateStamp,
    creds.region,
    creds.service
  );
  const signature = bufToHex(await hmacSha256(signingKey, stringToSign));
  return `${parsedUrl.origin}${parsedUrl.pathname}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/**
 * Services whose SigV4 canonical URI is the request path as sent: encoded
 * once, not normalised (S3 object keys may legitimately contain `//` or `..`).
 * Every other AWS service normalises the path and encodes it again.
 */
const S3_SIGNING_SERVICES = new Set(['s3', 's3-object-lambda', 's3express']);

export function isS3SigningService(service: string): boolean {
  return S3_SIGNING_SERVICES.has(service.trim().toLowerCase());
}

/**
 * Canonical URI for SigV4 from the wire path (`URL.pathname`, already
 * percent-encoded once). With `doubleEncode` (every service but S3) the path
 * is normalised — empty and `.` segments dropped, `..` resolved, a trailing
 * slash kept — then URI-encoded again with `/` preserved; otherwise it is used
 * as sent. This is `@smithy/signature-v4`'s `getCanonicalPath`, which the
 * desktop signer uses, so web, desktop and CLI sign the same bytes.
 */
export function canonicalSigV4Uri(path: string, doubleEncode: boolean): string {
  if (!doubleEncode) return path;
  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') segments.pop();
    else segments.push(segment);
  }
  const trailing = segments.length > 0 && path.endsWith('/') ? '/' : '';
  const normalized = `${path.startsWith('/') ? '/' : ''}${segments.join('/')}${trailing}`;
  return encodeRfc3986(normalized).replace(/%2F/g, '/');
}

/**
 * Canonical SigV4 header value: line breaks become spaces, runs of spaces and
 * tabs collapse to one space, and the ends are trimmed (AWS SigV4 spec, as
 * `@smithy/signature-v4` does).
 */
export function canonicalSigV4HeaderValue(value: string): string {
  return value
    .replace(/[\r\n]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/^ | $/g, '');
}

/**
 * Headers left out of the signed set: `@smithy/signature-v4`'s always-
 * unsignable list and `proxy-*` / `sec-*`, plus ones fetch/undici may rewrite
 * mid-flight (content-length, accept-encoding). The desktop signer passes
 * {@link SIGV4_EXTRA_UNSIGNABLE_HEADERS} to smithy so both sign the same set.
 */
const SIGV4_ALWAYS_UNSIGNABLE_HEADERS = new Set([
  'authorization',
  'cache-control',
  'connection',
  'expect',
  'from',
  'keep-alive',
  'max-forwards',
  'pragma',
  'referer',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
  'x-amzn-trace-id',
]);
export const SIGV4_EXTRA_UNSIGNABLE_HEADERS: ReadonlySet<string> = new Set([
  'content-length',
  'accept-encoding',
]);

function isUnsignableSigV4Header(lowerName: string): boolean {
  return (
    SIGV4_ALWAYS_UNSIGNABLE_HEADERS.has(lowerName) ||
    SIGV4_EXTRA_UNSIGNABLE_HEADERS.has(lowerName) ||
    lowerName.startsWith('proxy-') ||
    lowerName.startsWith('sec-')
  );
}

/** RFC 3986 percent-encoding (encodeURIComponent leaves !'()* unescaped). */
function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

/** Code-unit (byte order for the ASCII-only encoded form) string comparison. */
function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** True when the request's Content-Type (any header casing) is form-urlencoded. */
function isFormUrlEncoded(headers: Record<string, string>): boolean {
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== 'content-type') continue;
    return value.split(';')[0]?.trim().toLowerCase() === 'application/x-www-form-urlencoded';
  }
  return false;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Apply auth that needs to be computed against the canonical request that
 * the proxy will actually emit (URL with query params, body bytes, etc.):
 *
 *   - AWS SigV4 — hashes body bytes; must sign post-body-construction.
 *   - OAuth 1.0a — signature includes URL + method (and optionally body
 *     params); building the header against the renderer-side URL would
 *     miss query params the proxy may add via spec.params.
 *   - WSSE — independent of body, but lives here so the auth pipeline is
 *     centralised and the renderer doesn't have to replicate the SHA-1
 *     digest logic.
 *
 * Bearer / Basic / API-key / OAuth2 are still applied client-side because
 * they don't depend on URL canonicalisation or body bytes (see
 * src/features/http/lib/applyAuthHeaders.ts).
 *
 * Returns the headers to merge into the outbound request. Throws on
 * misconfiguration so the caller can surface a 500 to the renderer.
 */
export async function applyAuth(
  auth: ProtocolAuthConfig | undefined,
  args: ApplyAuthArgs
): Promise<AppliedAuth> {
  if (!auth || auth.type === 'none') {
    return { headers: {} };
  }
  const resolve = args.resolveSecret ?? inlineOnlySecretResolver;

  if (auth.type === 'aws-signature') {
    if (!auth.awsSignature) {
      throw new Error('AWS SigV4 auth selected but awsSignature config missing');
    }
    const sign = args.sigV4Signer ?? signSigV4;
    const headers = await sign(args, {
      accessKey: auth.awsSignature.accessKey,
      secretKey: resolve(auth.awsSignature.secretKey),
      region: auth.awsSignature.region,
      service: auth.awsSignature.service,
      ...(auth.awsSignature.sessionToken !== undefined
        ? { sessionToken: resolve(auth.awsSignature.sessionToken) }
        : {}),
    });
    return { headers };
  }

  if (auth.type === 'oauth1') {
    if (!auth.oauth1) {
      // Defensive: missing config shouldn't crash the proxy. Log and skip so
      // the request still goes through (auth will fail upstream with 401,
      // surfacing the misconfiguration to the user).
      console.warn('OAuth1 auth selected but oauth1 config missing — skipping');
      return { headers: {} };
    }
    // RFC 5849 §3.4.1.3.1: a single-part body whose Content-Type is
    // application/x-www-form-urlencoded contributes its fields to the
    // signature — always, whatever `addParamsToBody` says (Postman behaves the
    // same; a server verifying per the RFC rejects a signature without them).
    // Any other body is never parsed. Repeated keys keep every value
    // (§3.4.1.3) — URLSearchParams never throws on a string.
    const bodyParams: Record<string, string | string[]> = {};
    const formText = typeof args.body === 'string' ? args.body : undefined;
    const formBody = formText !== undefined && isFormUrlEncoded(args.headers);
    if (formBody) {
      const form = new URLSearchParams(formText);
      for (const key of new Set(form.keys())) {
        const values = form.getAll(key);
        bodyParams[key] = values.length > 1 ? values : (values[0] ?? '');
      }
    }
    const o1 = auth.oauth1;
    const resolvedOauth1 = {
      consumerKey: o1.consumerKey,
      consumerSecret: resolve(o1.consumerSecret),
      ...(o1.accessToken !== undefined ? { accessToken: resolve(o1.accessToken) } : {}),
      ...(o1.accessTokenSecret !== undefined
        ? { accessTokenSecret: resolve(o1.accessTokenSecret) }
        : {}),
      ...(o1.signatureMethod !== undefined ? { signatureMethod: o1.signatureMethod } : {}),
      ...(o1.realm !== undefined ? { realm: o1.realm } : {}),
      ...(o1.nonce !== undefined ? { nonce: o1.nonce } : {}),
      ...(o1.timestamp !== undefined ? { timestamp: o1.timestamp } : {}),
      // The signer folds `bodyParams` in only under this flag; they are
      // non-empty only for a form body (decided above).
      addParamsToBody: formBody,
    };
    const authHeader = buildOAuth1Header(args.method, args.url, resolvedOauth1, bodyParams);
    return { headers: { Authorization: authHeader } };
  }

  if (auth.type === 'wsse') {
    if (!auth.wsse) {
      console.warn('WSSE auth selected but wsse config missing — skipping');
      return { headers: {} };
    }
    const wsseValue = await buildWsseHeader({
      username: auth.wsse.username,
      password: resolve(auth.wsse.password),
      ...(auth.wsse.passwordType !== undefined ? { passwordType: auth.wsse.passwordType } : {}),
    });
    return { headers: { 'X-WSSE': wsseValue } };
  }

  // Other auth types are handled in the renderer (applyAuthHeaders.ts).
  return { headers: {} };
}
