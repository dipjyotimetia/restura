import { COLLECTION_SYNC_FLAG } from '@shared/feature-flags-types';
import type { Fetcher, FetcherResponse } from '@shared/protocol/types';
import {
  createSigningTransport,
  DEFAULT_MAX_OBJECT_BYTES,
  S3Error,
  type S3SyncWireRequest,
} from '@shared/sync/s3';
import { fromWireRequest, toWireResponse } from '@shared/sync/s3/wire';
import type { Context } from 'hono';
import { z } from 'zod';
import { type NodeGuardedFetch, upstreamFetch } from '../adapters';
import type { Env } from '../env';
import { nodeDnsGuardOptions } from '../shared/env';
import { parseJsonBody } from '../shared/validate-body';
import { isFeatureFlagEnabled } from './feature-flags';

/** base64url of an 8 MiB object plus JSON framing. */
const MAX_ROUTE_BODY_BYTES = Math.ceil((DEFAULT_MAX_OBJECT_BYTES * 4) / 3) + 16 * 1024;

const SyncS3Schema = z
  .object({
    op: z.enum(['get', 'head', 'put', 'delete', 'list']),
    location: z.object({
      endpoint: z.string().min(1).max(512),
      region: z.string().min(1).max(32),
      bucket: z.string().min(3).max(63),
      addressing: z.enum(['path', 'virtual']),
    }),
    credentials: z.object({
      accessKeyId: z.string().min(1).max(256),
      secretAccessKey: z.string().min(1).max(512),
      sessionToken: z.string().min(1).max(8192).optional(),
    }),
    key: z.string().max(1024),
    ifMatch: z.string().min(1).max(256).optional(),
    ifNoneMatch: z.literal('*').optional(),
    contentType: z.enum(['application/json', 'application/octet-stream']).optional(),
    body: z
      .string()
      .max(MAX_ROUTE_BODY_BYTES)
      .regex(/^[A-Za-z0-9_-]*$/)
      .optional(),
    prefix: z.string().max(1024).optional(),
    continuationToken: z.string().max(2048).optional(),
  })
  .strict()
  .refine((v) => (v.op === 'list' ? v.key === '' : v.key.length > 0), 'Invalid key for op.')
  .refine((v) => v.op === 'put' || v.body === undefined, 'Only put carries a body.');

/**
 * Narrow bucket-sync route for the web and self-host renderer (ADR 0047,
 * phase 4). Deliberately not the generic proxy: the caller picks one of five
 * S3 operations on one object key; the endpoint goes through the SSRF guard
 * (hosted refuses private networks, self-host follows ALLOW_PRIVATE_IPS); the
 * request is signed here; no redirects are followed. Credentials arrive per
 * request, are used once and are never stored, logged or echoed.
 */
export function createSyncS3Handler(nodeFetch?: NodeGuardedFetch) {
  return async function syncS3Handler(c: Context<{ Bindings: Env }>) {
    // The collections.sync kill switch is enforced here too, not only in the UI.
    if (!isFeatureFlagEnabled(COLLECTION_SYNC_FLAG)) {
      return c.json({ error: 'Collection sync is turned off on this server.' }, 501);
    }
    const parsed = await parseJsonBody(c.req.raw, SyncS3Schema, {
      maxBytes: MAX_ROUTE_BODY_BYTES + 32 * 1024,
    });
    if (!parsed.ok) return c.json({ error: parsed.error }, parsed.status);
    const wire = parsed.value as S3SyncWireRequest;
    const guard = nodeDnsGuardOptions(c.env);
    const fetcher: Fetcher = async (req) => {
      const res = await upstreamFetch(
        nodeFetch,
        req.url,
        {
          method: req.method,
          headers: req.headers as HeadersInit,
          body: req.body ?? null,
          signal: req.signal,
          redirect: 'manual',
        },
        guard
      );
      return {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
        body: res.body,
        contentLengthHeader: res.headers.get('content-length'),
        text: () => res.text(),
      } satisfies FetcherResponse;
    };
    try {
      const transport = createSigningTransport({
        location: wire.location,
        credentials: wire.credentials,
        fetcher,
        validation: guard,
      });
      const request = fromWireRequest(wire);
      const res = await transport({ ...request, signal: c.req.raw.signal });
      // 3xx is never followed: report it as an upstream failure status.
      return c.json(toWireResponse(res));
    } catch (error) {
      if (error instanceof S3Error) return c.json({ error: error.message }, 400);
      return c.json({ error: 'The bucket request failed.' }, 502);
    }
  };
}
