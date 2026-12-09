/**
 * JSON wire format of the Worker's narrow bucket-sync route
 * (`POST /api/sync/s3`, worker/handlers/sync-s3.ts). The web renderer cannot
 * call a bucket directly (CORS, and the bucket would see the browser origin),
 * so it sends one restricted operation per request; the Worker validates the
 * endpoint, signs server-side and returns status, ETag and body.
 *
 * Credentials travel inline per request and are never stored or logged by
 * the Worker. Bodies are base64url.
 */
import { base64UrlDecode, base64UrlEncode } from '../crypto';
import type {
  S3ConditionalHeaders,
  S3Credentials,
  S3Location,
  S3Transport,
  S3WireRequest,
  S3WireResponse,
} from './client';

export const S3_SYNC_ROUTE = '/api/sync/s3';

export type S3SyncOp = 'get' | 'head' | 'put' | 'delete' | 'list';

export interface S3SyncWireRequest {
  op: S3SyncOp;
  location: S3Location;
  credentials: S3Credentials;
  key: string;
  ifMatch?: string;
  ifNoneMatch?: '*';
  contentType?: string;
  /** base64url, `put` only. */
  body?: string;
  /** `list` only. */
  prefix?: string;
  continuationToken?: string;
}

export interface S3SyncWireResponse {
  status: number;
  etag?: string;
  retryAfter?: string;
  /** base64url. */
  body?: string;
}

const METHOD_FOR_OP: Record<S3SyncOp, S3WireRequest['method']> = {
  get: 'GET',
  head: 'HEAD',
  put: 'PUT',
  delete: 'DELETE',
  list: 'GET',
};

export function toWireRequest(
  req: S3WireRequest,
  location: S3Location,
  credentials: S3Credentials
): S3SyncWireRequest {
  const isList = req.query?.['list-type'] === '2';
  const op: S3SyncOp = isList
    ? 'list'
    : req.method === 'GET'
      ? 'get'
      : req.method === 'HEAD'
        ? 'head'
        : req.method === 'PUT'
          ? 'put'
          : 'delete';
  const h = req.headers ?? {};
  return {
    op,
    location,
    credentials,
    key: req.key,
    ...(h['if-match'] ? { ifMatch: h['if-match'] } : {}),
    ...(h['if-none-match'] === '*' ? { ifNoneMatch: '*' as const } : {}),
    ...(h['content-type'] ? { contentType: h['content-type'] } : {}),
    ...(req.body ? { body: base64UrlEncode(req.body) } : {}),
    ...(isList ? { prefix: req.query?.prefix ?? '' } : {}),
    ...(isList && req.query?.['continuation-token']
      ? { continuationToken: req.query['continuation-token'] }
      : {}),
  };
}

/** Rebuilds the transport request on the Worker. Only the restricted op set exists. */
export function fromWireRequest(wire: S3SyncWireRequest): S3WireRequest {
  const headers: S3ConditionalHeaders = {
    ...(wire.ifMatch ? { 'if-match': wire.ifMatch } : {}),
    ...(wire.ifNoneMatch ? { 'if-none-match': wire.ifNoneMatch } : {}),
    ...(wire.contentType ? { 'content-type': wire.contentType } : {}),
  };
  if (wire.op === 'list') {
    return {
      method: 'GET',
      key: '',
      query: {
        'list-type': '2',
        prefix: wire.prefix ?? '',
        ...(wire.continuationToken ? { 'continuation-token': wire.continuationToken } : {}),
      },
    };
  }
  return {
    method: METHOD_FOR_OP[wire.op],
    key: wire.key,
    headers,
    ...(wire.op === 'put' && wire.body !== undefined ? { body: base64UrlDecode(wire.body) } : {}),
  };
}

export function toWireResponse(res: S3WireResponse): S3SyncWireResponse {
  return {
    status: res.status,
    ...(res.etag ? { etag: res.etag } : {}),
    ...(res.retryAfter ? { retryAfter: res.retryAfter } : {}),
    ...(res.body.byteLength > 0 ? { body: base64UrlEncode(res.body) } : {}),
  };
}

export function fromWireResponse(wire: S3SyncWireResponse): S3WireResponse {
  return {
    status: wire.status,
    ...(wire.etag ? { etag: wire.etag } : {}),
    ...(wire.retryAfter ? { retryAfter: wire.retryAfter } : {}),
    body: wire.body ? base64UrlDecode(wire.body) : new Uint8Array(0),
  };
}

/**
 * Web transport: every operation is one POST to the Worker route. `post`
 * performs the request (the renderer supplies its proxy-auth aware fetch)
 * and rejects with a plain message on a non-2xx route reply.
 */
export function createWorkerS3Transport(options: {
  location: S3Location;
  credentials: S3Credentials;
  post: (body: S3SyncWireRequest, signal?: AbortSignal) => Promise<S3SyncWireResponse>;
}): S3Transport {
  return async (req) =>
    fromWireResponse(
      await options.post(toWireRequest(req, options.location, options.credentials), req.signal)
    );
}
