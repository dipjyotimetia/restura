/**
 * Zod schemas for the capture data model — the single source of truth for both
 * the static types (re-exported from `types.ts` via `z.infer`) and runtime
 * validation at trust boundaries. The Electron desktop bridge ingests a
 * `CaptureSession` as untrusted JSON over a loopback socket, so it MUST validate
 * with `captureSessionSchema` before doing anything with the payload.
 *
 * Bounds are deliberately generous but finite (defence against a hostile or
 * buggy producer flooding the bridge).
 */
import { z } from 'zod';

/** ~8 MB per textual body; base64 inflates ~4/3 so the cap leaves headroom. */
const MAX_BODY_CHARS = 8 * 1024 * 1024;

/**
 * Text limits the normalizer also cuts to. One over-long value would otherwise
 * fail the whole session, not just the exchange that carries it.
 */
export const CAPTURE_LIMITS = {
  headerName: 1024,
  headerValue: 64 * 1024,
  headers: 1000,
  method: 16,
  url: 64 * 1024,
  statusText: 1024,
  error: 1024,
  operationName: 1024,
  resourceType: 64,
} as const;

export const capturedProtocolSchema = z.enum(['rest', 'graphql', 'grpc-web', 'websocket', 'sse']);

export const capturedHeaderSchema = z.object({
  name: z.string().max(CAPTURE_LIMITS.headerName),
  value: z.string().max(CAPTURE_LIMITS.headerValue),
});

export const capturedBodySchema = z.object({
  text: z.string().max(MAX_BODY_CHARS).optional(),
  base64: z.string().max(MAX_BODY_CHARS).optional(),
  mimeType: z.string().max(256).optional(),
  truncated: z.boolean().optional(),
});

export const capturedFrameSchema = z.object({
  direction: z.enum(['sent', 'received']),
  opcode: z.number().int().optional(),
  payload: capturedBodySchema,
  at: z.number(),
});

export const capturedGraphqlSchema = z.object({
  operationName: z.string().max(CAPTURE_LIMITS.operationName).optional(),
  operationType: z.enum(['query', 'mutation', 'subscription']).optional(),
});

export const capturedExchangeSchema = z.object({
  id: z.string().min(1).max(256),
  protocol: capturedProtocolSchema,
  method: z.string().min(1).max(CAPTURE_LIMITS.method),
  url: z.string().max(CAPTURE_LIMITS.url),
  startedAt: z.number(),
  request: z.object({
    headers: z.array(capturedHeaderSchema).max(CAPTURE_LIMITS.headers),
    body: capturedBodySchema.optional(),
  }),
  response: z
    .object({
      // Any three digits: some sites answer with codes outside the registry (999).
      status: z.number().int().min(0).max(999),
      statusText: z.string().max(CAPTURE_LIMITS.statusText).optional(),
      headers: z.array(capturedHeaderSchema).max(CAPTURE_LIMITS.headers),
      body: capturedBodySchema.optional(),
    })
    .optional(),
  frames: z.array(capturedFrameSchema).max(100_000).optional(),
  /** Older frames were left out. */
  framesTruncated: z.boolean().optional(),
  graphql: capturedGraphqlSchema.optional(),
  /** CDP `Network.ResourceType` in lower case (`fetch`, `document`, `image`, …). */
  resourceType: z.string().max(CAPTURE_LIMITS.resourceType).optional(),
  /** Why no response arrived (`net::ERR_…`). */
  error: z.string().max(CAPTURE_LIMITS.error).optional(),
});

export const captureSessionSchema = z.object({
  id: z.string().min(1).max(256),
  createdAt: z.number(),
  origin: z.string().max(2048).optional(),
  exchanges: z.array(capturedExchangeSchema).max(50_000),
  /** Something was left out to keep the session within its size limit. */
  truncated: z.boolean().optional(),
});
