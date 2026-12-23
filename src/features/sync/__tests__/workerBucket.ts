import { base64UrlEncode } from '@shared/sync/crypto';
import type { S3SyncWireRequest } from '@shared/sync/s3';
import { vi } from 'vitest';

/** The Worker route in front of an in-memory bucket that honours conditional writes. */
export function workerBucket(
  options: { honourConditions?: boolean; throttleOnce?: boolean; retryAfter?: string } = {}
) {
  const store = new Map<string, { body: string; etag: string }>();
  let n = 0;
  let throttled = false;
  const reply = (status: number, json: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(json), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
    if (options.throttleOnce && !throttled) {
      throttled = true;
      return reply(
        429,
        { error: 'Too many requests' },
        { 'retry-after': options.retryAfter ?? '2' }
      );
    }
    const wire = JSON.parse(String(init.body)) as S3SyncWireRequest;
    const current = store.get(wire.key);
    if (wire.op === 'get' || wire.op === 'head') {
      if (!current) return reply(200, { status: 404 });
      return reply(200, {
        status: 200,
        etag: current.etag,
        ...(wire.op === 'get' && current.body ? { body: current.body } : {}),
      });
    }
    if (wire.op === 'put') {
      const conflict =
        (wire.ifNoneMatch === '*' && current) ||
        (wire.ifMatch !== undefined && wire.ifMatch !== current?.etag);
      if (conflict && options.honourConditions !== false) return reply(200, { status: 412 });
      const etag = `"${++n}"`;
      store.set(wire.key, { body: wire.body ?? '', etag });
      return reply(200, { status: 200, etag });
    }
    if (wire.op === 'delete') {
      store.delete(wire.key);
      return reply(200, { status: 204 });
    }
    return reply(200, {
      status: 200,
      body: base64UrlEncode(new TextEncoder().encode('<ListBucketResult></ListBucketResult>')),
    });
  });
  return { store, fetchImpl };
}
