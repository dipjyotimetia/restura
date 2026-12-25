/**
 * Minimal S3-compatible object client (AWS S3, Cloudflare R2, MinIO, B2,
 * Wasabi) for collection sync (ADR 0047, phase 4). Pure: requests go through
 * an injected {@link S3Transport}. {@link createSigningTransport} signs with
 * the shared SigV4 signer and sends through a backend {@link Fetcher}
 * (Electron's DNS-pinned fetch, the Worker's fetch, undici in the CLI); the
 * web renderer uses a transport that calls the Worker's narrow sync route.
 *
 * Error messages never contain credentials, signed URLs, the bucket host or
 * the upstream error message: only the status and S3's error code.
 */
import { signSigV4 } from '../../protocol/auth-signer';
import type { Fetcher, FetcherResponse } from '../../protocol/types';
import {
  isLoopbackAddress,
  isPrivateAddress,
  type URLValidationOptions,
  validateURL,
} from '../../protocol/url-validation';
import { SyncConflictError } from '../types';
import { parseListObjectsV2, parseS3ErrorCode, type S3ListedObject, type S3ListPage } from './xml';

export { parseListObjectsV2, parseS3ErrorCode, type S3ListedObject, type S3ListPage };

export type S3Addressing = 'path' | 'virtual';

export interface S3Location {
  /** Service endpoint origin, e.g. `https://s3.eu-west-1.amazonaws.com`. */
  endpoint: string;
  region: string;
  bucket: string;
  addressing: S3Addressing;
}

export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export type S3ErrorCode =
  | 'invalid-config'
  | 'access-denied'
  | 'not-found'
  | 'too-large'
  | 'bad-response'
  | 'cas-unsupported'
  | 'http';

export class S3Error extends Error {
  readonly code: S3ErrorCode;
  readonly status: number | undefined;
  constructor(code: S3ErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'S3Error';
    this.code = code;
    this.status = status;
  }
}

export type S3Method = 'GET' | 'PUT' | 'HEAD' | 'DELETE';

export interface S3ConditionalHeaders {
  'if-match'?: string;
  'if-none-match'?: string;
  'content-type'?: string;
}

export interface S3WireRequest {
  method: S3Method;
  /** Object key; empty for bucket-level requests (ListObjectsV2). */
  key: string;
  query?: Record<string, string>;
  headers?: S3ConditionalHeaders;
  body?: Uint8Array;
  signal?: AbortSignal;
}

export interface S3WireResponse {
  status: number;
  etag?: string;
  /** `Retry-After` on a throttled (429 / 503 SlowDown) reply. */
  retryAfter?: string;
  body: Uint8Array;
}

export type S3Transport = (req: S3WireRequest) => Promise<S3WireResponse>;

/** Default per-object cap: collection layout files are small YAML documents. */
export const DEFAULT_MAX_OBJECT_BYTES = 8 * 1024 * 1024;

/* -------------------------------- addressing -------------------------------- */

const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const REGION_RE = /^[a-z0-9-]{1,32}$/;

export function assertValidBucketName(bucket: string, addressing: S3Addressing): void {
  if (
    typeof bucket !== 'string' ||
    !BUCKET_RE.test(bucket) ||
    bucket.includes('..') ||
    bucket.includes('.-') ||
    bucket.includes('-.') ||
    IPV4_RE.test(bucket)
  ) {
    throw new S3Error('invalid-config', 'The bucket name is not a valid S3 bucket name.');
  }
  if (addressing === 'virtual' && bucket.includes('.')) {
    throw new S3Error(
      'invalid-config',
      'Bucket names with dots need path-style addressing (TLS certificates do not cover them).'
    );
  }
}

const LAN_SUFFIXES = ['.lan', '.local', '.internal', '.home.arpa', '.localdomain'];

function plainHttpAllowed(hostname: string, validation: URLValidationOptions): boolean {
  const host = hostname.toLowerCase();
  if (isLoopbackAddress(host)) return validation.allowLocalhost === true;
  if (!validation.allowPrivateIPs) return false;
  const bare = host.replace(/^\[|\]$/g, '');
  const ipLiteral = /^[\d.]+$/.test(bare) || bare.includes(':');
  if (ipLiteral) return isPrivateAddress(bare);
  // Single-label names (http://minio, but also http://ai or http://com) are not
  // provably private, so only reserved LAN suffixes qualify.
  return LAN_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/** Validates the endpoint (SSRF guard included) and returns its origin. */
export function validateS3Endpoint(endpoint: string, validation: URLValidationOptions = {}): URL {
  const result = validateURL(endpoint, validation);
  if (!result.valid) {
    throw new S3Error(
      'invalid-config',
      `The endpoint is not allowed: ${result.error ?? 'invalid'}.`
    );
  }
  const url = new URL(endpoint);
  // Plain HTTP only for a host that is actually local (loopback, when local
  // is allowed) or private (RFC 1918 / ULA literals and LAN-only names such as
  // minio.lan, when private networks are allowed). Every public host needs https.
  if (url.protocol === 'http:' && !plainHttpAllowed(url.hostname, validation)) {
    const host = url.hostname.toLowerCase();
    // e.g. a docker-compose service name: say how to reach it instead.
    if (/^[a-z0-9-]+$/.test(host) && !isLoopbackAddress(host)) {
      throw new S3Error(
        'invalid-config',
        `Plain http needs a LAN address: "${host}" is a single-label name. Use its LAN IP, a .internal or .lan alias (e.g. ${host}.internal), or https.`
      );
    }
    throw new S3Error('invalid-config', 'The endpoint must use https.');
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== '/' && url.pathname !== '')
  ) {
    throw new S3Error(
      'invalid-config',
      'The endpoint must be a bare origin (scheme, host and optional port).'
    );
  }
  return url;
}

function encodeKey(key: string): string {
  const segments = key.split('/');
  if (segments.some((seg) => seg === '.' || seg === '..')) {
    throw new S3Error('invalid-config', 'Object keys cannot contain "." or ".." segments.');
  }
  return segments
    .map((seg) =>
      encodeURIComponent(seg).replace(
        /[!'()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
      )
    )
    .join('/');
}

export function resolveS3ObjectUrl(
  location: S3Location,
  key: string,
  validation: URLValidationOptions = {},
  query?: Record<string, string>
): string {
  if (!REGION_RE.test(location.region)) {
    throw new S3Error('invalid-config', 'The region is not valid.');
  }
  assertValidBucketName(location.bucket, location.addressing);
  if (key.length > 1024) throw new S3Error('invalid-config', 'Object key too long.');
  const origin = validateS3Endpoint(location.endpoint, validation);
  const path = key ? `/${encodeKey(key)}` : '';
  let url: string;
  if (location.addressing === 'virtual') {
    url = `${origin.protocol}//${location.bucket}.${origin.host}${path || '/'}`;
    const virtualCheck = validateURL(url, validation);
    if (!virtualCheck.valid) {
      throw new S3Error('invalid-config', 'The bucket host is not allowed.');
    }
  } else {
    url = `${origin.protocol}//${origin.host}/${location.bucket}${path}`;
  }
  if (query && Object.keys(query).length > 0) {
    url += `?${new URLSearchParams(query).toString()}`;
  }
  return url;
}

/* -------------------------------- transport --------------------------------- */

export interface SigningTransportOptions {
  location: S3Location;
  credentials: S3Credentials;
  fetcher: Fetcher;
  validation?: URLValidationOptions;
  maxResponseBytes?: number;
  /** Per-request timeout in ms. Default 30 s. */
  timeoutMs?: number;
}

async function readBody(res: FetcherResponse, max: number): Promise<Uint8Array> {
  const declared = Number(res.contentLengthHeader ?? 'NaN');
  if (Number.isFinite(declared) && declared > max) {
    throw new S3Error('too-large', 'The object is too large to sync.');
  }
  if (res.body) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => undefined);
        throw new S3Error('too-large', 'The object is too large to sync.');
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }
  const bytes = res.arrayBuffer
    ? new Uint8Array(await res.arrayBuffer())
    : new TextEncoder().encode(await res.text());
  if (bytes.byteLength > max) throw new S3Error('too-large', 'The object is too large to sync.');
  return bytes;
}

function headerValue(headers: FetcherResponse['headers'], name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === name) return Array.isArray(v) ? v[0] : v;
  }
  return undefined;
}

/** Signs each request with SigV4 (service `s3`) and sends it through `fetcher`. */
export function createSigningTransport(options: SigningTransportOptions): S3Transport {
  const max = options.maxResponseBytes ?? DEFAULT_MAX_OBJECT_BYTES + 64 * 1024;
  return async (req) => {
    const url = resolveS3ObjectUrl(options.location, req.key, options.validation, req.query);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers ?? {})) if (v !== undefined) headers[k] = v;
    const body = req.body ? (req.body.slice() as Uint8Array<ArrayBuffer>) : undefined;
    const signed = await signSigV4(
      { method: req.method, url, headers, body },
      {
        accessKey: options.credentials.accessKeyId,
        secretKey: options.credentials.secretAccessKey,
        region: options.location.region,
        service: 's3',
        ...(options.credentials.sessionToken
          ? { sessionToken: options.credentials.sessionToken }
          : {}),
      }
    );
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 30_000);
    const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
    let res: FetcherResponse;
    try {
      res = await options.fetcher({
        url,
        method: req.method,
        headers: { ...headers, ...signed },
        body,
        signal,
      });
    } catch (error) {
      if (error instanceof S3Error) throw error;
      // Never echo the fetch error: it can include the signed URL.
      throw new S3Error('http', 'Could not reach the bucket endpoint.');
    }
    const etag = headerValue(res.headers, 'etag');
    const retryAfter = headerValue(res.headers, 'retry-after');
    const bytes = req.method === 'HEAD' ? new Uint8Array(0) : await readBody(res, max);
    return {
      status: res.status,
      ...(etag ? { etag } : {}),
      ...(retryAfter ? { retryAfter } : {}),
      body: bytes,
    };
  };
}

/** 409 ConditionalRequestConflict: a concurrent conditional write to the same key. */
export class S3ConcurrentWriteError extends SyncConflictError {
  constructor(expected: string | null) {
    super(expected, null, 'A concurrent write to the same object is in progress; sync again.');
    this.name = 'S3ConcurrentWriteError';
  }
}

/* ---------------------------------- client ---------------------------------- */

export interface S3ClientOptions {
  transport: S3Transport;
  maxObjectBytes?: number;
  /** Tests replace the backoff timer and the jitter source. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
}

const THROTTLE_RETRIES = 3;
const THROTTLE_BASE_MS = 500;
const THROTTLE_MAX_MS = 20_000;

/**
 * Safe to repeat: reads, and writes that are conditional (a repeat fails its
 * precondition instead of overwriting) or content-addressed (same bytes).
 */
/** `<prefix>collections/<id>/blobs/<64 hex>`: the only content-addressed keys. */
const BLOB_KEY = /(^|\/)collections\/[^/]+\/blobs\/[0-9a-f]{64}$/;

function idempotent(req: S3WireRequest): boolean {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'DELETE') return true;
  if (req.method !== 'PUT') return false;
  const h = req.headers ?? {};
  return Boolean(h['if-match'] || h['if-none-match'] || BLOB_KEY.test(req.key));
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function retryDelay(retryAfter: string | undefined, attempt: number, random: () => number) {
  const seconds = retryAfter === undefined ? Number.NaN : Number(retryAfter);
  const dated = retryAfter === undefined ? Number.NaN : Date.parse(retryAfter) - Date.now();
  const hinted = Number.isFinite(seconds) ? seconds * 1000 : Number.isFinite(dated) ? dated : NaN;
  const backoff = THROTTLE_BASE_MS * 2 ** attempt;
  const wait = Number.isFinite(hinted) && hinted >= 0 ? hinted : backoff;
  return Math.min(wait + Math.floor(random() * THROTTLE_BASE_MS), THROTTLE_MAX_MS);
}

/**
 * Bounded backoff with jitter on 429 / 503 (S3 SlowDown) for idempotent
 * requests, in the shared client so the Worker route, Electron and the CLI
 * all get it. A throttled status inside a Worker wire reply arrives here as
 * that status, so it is unwrapped the same way.
 */
function withThrottleRetry(transport: S3Transport, options: S3ClientOptions): S3Transport {
  const sleep = options.sleep ?? abortableSleep;
  const random = options.random ?? Math.random;
  return async (req) => {
    for (let attempt = 0; ; attempt++) {
      const res = await transport(req);
      const throttled = res.status === 429 || res.status === 503;
      if (!throttled || attempt >= THROTTLE_RETRIES || !idempotent(req)) return res;
      if (req.signal?.aborted) return res;
      await sleep(retryDelay(res.retryAfter, attempt, random), req.signal);
    }
  };
}

export interface PutObjectOptions {
  ifMatch?: string;
  ifNoneMatch?: '*';
  contentType?: string;
  signal?: AbortSignal;
}

export interface S3Client {
  getObject(
    key: string,
    signal?: AbortSignal
  ): Promise<{ bytes: Uint8Array; etag: string | undefined } | null>;
  headObject(key: string, signal?: AbortSignal): Promise<{ etag: string | undefined } | null>;
  putObject(
    key: string,
    bytes: Uint8Array,
    options?: PutObjectOptions
  ): Promise<{ etag: string | undefined }>;
  deleteObject(key: string, signal?: AbortSignal): Promise<void>;
  listObjectsV2(args: {
    prefix: string;
    continuationToken?: string;
    maxKeys?: number;
    signal?: AbortSignal;
  }): Promise<S3ListPage>;
  listAll(prefix: string, signal?: AbortSignal): Promise<S3ListedObject[]>;
}

const textDecoder = new TextDecoder();

const CLOCK_CODES = new Set(['RequestTimeTooSkewed', 'RequestExpired']);
const EXPIRED_CODES = new Set(['ExpiredToken', 'ExpiredTokenException', 'TokenRefreshRequired']);

export function s3ErrorFor(
  status: number,
  body: Uint8Array,
  ifMatch?: string,
  method: S3Method = 'GET'
): Error {
  if (status === 412) return new SyncConflictError(ifMatch ?? null, null);
  if (status === 409 && method === 'PUT') {
    // ConditionalRequestConflict: another conditional write to the same key
    // is in flight. A conflict for the manifest CAS, never "already exists".
    return new S3ConcurrentWriteError(ifMatch ?? null);
  }
  const code = parseS3ErrorCode(textDecoder.decode(body.subarray(0, 64 * 1024)));
  const tag = code ? `${status} ${code}` : String(status);
  // These come as 400 or 403, depending on the provider.
  if (code && CLOCK_CODES.has(code)) {
    return new S3Error(
      'access-denied',
      `The bucket refused the request because the clock is wrong (${tag}). Set the date and time of this computer (or of your Restura server), then try again.`,
      status
    );
  }
  if (code && EXPIRED_CODES.has(code)) {
    return new S3Error(
      'access-denied',
      `The credentials for this bucket have expired (${tag}). Enter new ones, then try again.`,
      status
    );
  }
  if (status === 401 || status === 403) {
    return new S3Error(
      'access-denied',
      `The bucket refused access (${tag}). Check the credentials and bucket policy.`,
      status
    );
  }
  if (status === 404) {
    return new S3Error('not-found', `The bucket or object was not found (${tag}).`, status);
  }
  return new S3Error('http', `The bucket request failed (${tag}).`, status);
}

function ok(status: number) {
  return status >= 200 && status < 300;
}

export function createS3Client(options: S3ClientOptions): S3Client {
  const transport = withThrottleRetry(options.transport, options);
  const max = options.maxObjectBytes ?? DEFAULT_MAX_OBJECT_BYTES;
  const client: S3Client = {
    async getObject(key, signal) {
      const res = await transport({ method: 'GET', key, ...(signal ? { signal } : {}) });
      if (res.status === 404) return null;
      if (!ok(res.status)) throw s3ErrorFor(res.status, res.body);
      if (res.body.byteLength > max)
        throw new S3Error('too-large', 'The object is too large to sync.');
      return { bytes: res.body, etag: res.etag };
    },
    async headObject(key, signal) {
      const res = await transport({ method: 'HEAD', key, ...(signal ? { signal } : {}) });
      if (res.status === 404) return null;
      if (!ok(res.status)) throw s3ErrorFor(res.status, res.body);
      return { etag: res.etag };
    },
    async putObject(key, bytes, opts = {}) {
      if (bytes.byteLength > max)
        throw new S3Error('too-large', 'The object is too large to sync.');
      const headers: S3ConditionalHeaders = {
        ...(opts.contentType ? { 'content-type': opts.contentType } : {}),
        ...(opts.ifMatch ? { 'if-match': opts.ifMatch } : {}),
        ...(opts.ifNoneMatch ? { 'if-none-match': opts.ifNoneMatch } : {}),
      };
      const res = await transport({
        method: 'PUT',
        key,
        headers,
        body: bytes,
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
      if (!ok(res.status)) throw s3ErrorFor(res.status, res.body, opts.ifMatch, 'PUT');
      return { etag: res.etag };
    },
    async deleteObject(key, signal) {
      const res = await transport({ method: 'DELETE', key, ...(signal ? { signal } : {}) });
      if (res.status === 404 || ok(res.status)) return;
      throw s3ErrorFor(res.status, res.body);
    },
    async listObjectsV2({ prefix, continuationToken, maxKeys, signal }) {
      const query: Record<string, string> = { 'list-type': '2', prefix };
      if (continuationToken) query['continuation-token'] = continuationToken;
      if (maxKeys) query['max-keys'] = String(maxKeys);
      const res = await transport({ method: 'GET', key: '', query, ...(signal ? { signal } : {}) });
      if (!ok(res.status)) throw s3ErrorFor(res.status, res.body);
      return parseListObjectsV2(textDecoder.decode(res.body));
    },
    async listAll(prefix, signal) {
      const out: S3ListedObject[] = [];
      let token: string | undefined;
      for (let page = 0; page < 100; page++) {
        const result = await client.listObjectsV2({
          prefix,
          ...(token ? { continuationToken: token } : {}),
          ...(signal ? { signal } : {}),
        });
        out.push(...result.keys);
        if (!result.isTruncated || !result.nextContinuationToken) return out;
        token = result.nextContinuationToken;
      }
      throw new S3Error('bad-response', 'The bucket listing did not end.');
    },
  };
  return client;
}
