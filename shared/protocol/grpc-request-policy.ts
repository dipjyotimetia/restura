/**
 * gRPC request pre-flight policy shared by every harness that prepares a call
 * (renderer `prepareGrpcRequest`, CLI `executeGrpc`): which auth types gRPC
 * can't apply (#900) and the aggregate metadata cap (#895). Both are checked
 * before anything is sent.
 */

import { unsupportedAuthLabels } from './auth-capabilities';
import { MAX_GRPC_METADATA_BYTES, sanitizeRequestHeaders } from './header-policy';

/**
 * Auth types with no gRPC binding (#900), from the shared auth capability
 * table. Each needs the exact wire bytes (OAuth 1.0 signs the encoded URL) or
 * a challenge/response round-trip (Digest, NTLM). Rather than silently
 * sending without credentials, the send is blocked with this explanation
 * (FAILED_PRECONDITION). WSSE and AWS SigV4 are computed per call (#1098).
 */
export const GRPC_UNSUPPORTED_AUTH: Readonly<Record<string, string>> =
  unsupportedAuthLabels('grpc');

/** What the harness preparing the call can apply beyond the header types. */
export interface GrpcAuthHarness {
  /**
   * The backend that dials the call signs AWS SigV4 (`grpc-sigv4.ts`): the
   * desktop main process and the CLI. The web relays and the browser's direct
   * streams don't, so the default refuses it.
   */
  signsSigV4?: boolean;
}

/**
 * User-facing reason a gRPC call can't apply this auth, or `null` when the
 * auth type is supported (none / basic / bearer / header api-key / oauth2 /
 * wsse, and aws-signature where `harness.signsSigV4`).
 */
export function grpcUnsupportedAuthMessage(
  auth: { type: string; apiKey?: { in?: string } | undefined; awsSignature?: unknown } | undefined,
  harness: GrpcAuthHarness = {}
): string | null {
  // Selected but never filled in (the picker sets only the type): fail like
  // HTTP does rather than send the call unsigned.
  if (auth?.type === 'aws-signature' && harness.signsSigV4 && !auth.awsSignature) {
    return (
      "AWS Signature is selected but its settings are empty, and Restura won't send the call " +
      'without credentials. Fill in the access key, secret key, region and service, or pick ' +
      'another auth type.'
    );
  }
  if (auth?.type === 'aws-signature' && !harness.signsSigV4) {
    return (
      'AWS Signature authentication is not supported for gRPC in the web app (the desktop app and ' +
      "the CLI sign it), and Restura won't send the call without credentials. Run it from the " +
      'desktop app or the CLI.'
    );
  }
  // gRPC has no URL query string, so a query API key would be dropped (#894).
  if (auth?.type === 'api-key' && auth.apiKey?.in === 'query') {
    return (
      "An API key sent as a query parameter can't be sent on a gRPC call (gRPC has no " +
      "query string), and Restura won't send the call without it. Set the key's Add to " +
      'option to Header to send it as metadata.'
    );
  }
  if (!auth || !Object.hasOwn(GRPC_UNSUPPORTED_AUTH, auth.type)) return null;
  const label = GRPC_UNSUPPORTED_AUTH[auth.type];
  return (
    `${label} authentication is not supported for gRPC, and Restura won't send the call ` +
    'without credentials. Use Bearer, Basic, API Key, OAuth 2.0, WSSE or AWS Signature, or set Auth to No Auth ' +
    '(including any folder or collection it inherits from) and add a pre-computed ' +
    'credential as a metadata entry.'
  );
}

/** Aggregate UTF-8 size of metadata keys + values. */
export function grpcMetadataBytes(metadata: Record<string, string>): number {
  const encoder = new TextEncoder();
  let total = 0;
  for (const [key, value] of Object.entries(metadata)) {
    total += encoder.encode(key).length + encoder.encode(value).length;
  }
  return total;
}

/**
 * Why the metadata is too large to send, or `null` when it fits. No per-entry
 * cap — a 2 KB bearer JWT is ordinary — only a total-bytes ceiling
 * (`MAX_GRPC_METADATA_BYTES`), measured in UTF-8. Callers map this to
 * INVALID_ARGUMENT.
 */
export function grpcMetadataSizeError(metadata: Record<string, string>): string | null {
  const total = grpcMetadataBytes(metadata);
  if (total <= MAX_GRPC_METADATA_BYTES) return null;
  return `Total metadata size (${total} bytes) exceeds maximum of ${MAX_GRPC_METADATA_BYTES} bytes`;
}

// Standard or URL-safe base64, padded or not (gRPC receivers MUST accept both).
const BASE64_VALUE_RE = /^(?:[A-Za-z0-9+/]+|[A-Za-z0-9_-]+)={0,2}$/;

/** True when `value` is already base64 a gRPC receiver can decode. */
function isSingleBase64Value(value: string): boolean {
  if (value === '') return true;
  const unpadded = value.replace(/=+$/, '');
  // A single trailing base64 char can never complete a byte.
  return BASE64_VALUE_RE.test(value) && unpadded.length % 4 !== 1;
}

/** One base64 value, or several of the same key joined with commas (see `addGrpcMetadata`). */
export function isBase64MetadataValue(value: string): boolean {
  return value.split(',').every(isSingleBase64Value);
}

function encodeUtf8Base64(value: string): string {
  let bin = '';
  for (const b of new TextEncoder().encode(value)) bin += String.fromCharCode(b);
  return btoa(bin);
}

/**
 * Binary metadata (`*-bin` keys) travels base64-encoded on every gRPC wire
 * protocol (gRPC, gRPC-Web and Connect). A value that is already base64 is
 * sent unchanged; anything else is treated as UTF-8 text and encoded, so a
 * typed `trace-bin: hello world` reaches the server as those bytes instead of
 * as an undecodable header the server rejects.
 */
export function normalizeBinaryMetadata(metadata: Record<string, string>): Record<string, string> {
  let out: Record<string, string> | undefined;
  for (const [key, value] of Object.entries(metadata)) {
    if (!key.toLowerCase().endsWith('-bin') || isBase64MetadataValue(value)) continue;
    out ??= { ...metadata };
    out[key] = encodeUtf8Base64(value);
  }
  return out ?? metadata;
}

/**
 * Add one metadata entry. A key that is already there keeps both values, joined
 * with a comma: the gRPC HTTP/2 spec makes that equivalent to repeating the
 * header, so it holds on every wire. `-bin` values are encoded one by one first;
 * a comma typed inside one is text (`John,Mary`), not a list.
 */
export function addGrpcMetadata(
  metadata: Record<string, string>,
  key: string,
  value: string
): void {
  const name = key.toLowerCase();
  const encoded =
    name.endsWith('-bin') && !isSingleBase64Value(value) ? encodeUtf8Base64(value) : value;
  metadata[name] = Object.hasOwn(metadata, name) ? `${metadata[name]},${encoded}` : encoded;
}

/**
 * Protocol headers a gRPC transport owns, across the native gRPC, Connect and
 * gRPC-Web wires: a superset of the relays' own reserved sets
 * (`CONNECT_RESERVED_REQUEST_HEADERS`, `GRPC_WEB_RESERVED_REQUEST_HEADERS`).
 */
export const GRPC_TRANSPORT_RESERVED_HEADERS: ReadonlySet<string> = new Set([
  'content-type',
  'content-encoding',
  'accept',
  'accept-encoding',
  'te',
  'grpc-timeout',
  'grpc-encoding',
  'grpc-accept-encoding',
  'x-grpc-web',
  'connect-protocol-version',
  'connect-timeout-ms',
  'connect-content-encoding',
  'connect-accept-encoding',
]);

const TRANSPORT_OWNED = 'Restura sets this header itself for every gRPC call.';
const UNSENT_REASONS: Readonly<Record<string, string>> = {
  'grpc-timeout': 'The Timeout field sets the deadline.',
  'grpc-encoding': 'Compression is set in the Settings tab.',
};

/** Why {@link sanitizeGrpcCallMetadata} leaves a metadata key out, if it does. */
export function unsentGrpcMetadataReason(key: string): string | undefined {
  const name = key.trim().toLowerCase();
  if (!name || Object.keys(sanitizeGrpcCallMetadata({ [name]: '' })).length > 0) return undefined;
  return UNSENT_REASONS[name] ?? TRANSPORT_OWNED;
}

/**
 * User call metadata for a backend that dials gRPC itself (the desktop main
 * process, which speaks all three wires): hop-by-hop / proxy headers dropped
 * as the relays do (`sanitizeRequestHeaders`), and the transport-owned headers
 * above. Apply before merging backend-resolved auth, so that auth is kept.
 */
export function sanitizeGrpcCallMetadata(
  metadata: Record<string, string> | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(sanitizeRequestHeaders(metadata))) {
    if (!GRPC_TRANSPORT_RESERVED_HEADERS.has(k.toLowerCase())) out[k] = v;
  }
  return out;
}
