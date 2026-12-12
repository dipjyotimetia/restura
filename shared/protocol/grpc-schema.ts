import { z } from 'zod';
import { MAX_GRPC_METADATA_BYTES } from './header-policy';

/**
 * Zod schemas for the JSON bodies POSTed to `/api/grpc` and
 * `/api/grpc/reflection`. These run inside `parseJsonBody` at the Worker
 * boundary so a malformed payload returns a structured 400 instead of
 * landing in `executeGrpcProxy` or `sendReflectionRequest` and surfacing
 * as a 5xx.
 *
 * The shapes mirror `GrpcSpec` from `./grpc-proxy.ts` and the
 * `ReflectionRequest` interface in `worker/handlers/grpc-reflection.ts`.
 */

/**
 * Byte cap on the JSON body POSTed to `/api/grpc`: the renderer's 10 MiB
 * message limit plus metadata and the envelope. Enforced while streaming
 * (Hono `bodyLimit`), so a chunked body can't be materialised unbounded on
 * the Node self-host server.
 */
export const MAX_GRPC_PROXY_BODY_BYTES = 12 * 1024 * 1024;

/** Byte cap on the `/api/grpc/reflection` JSON body (a query + ≤16 KiB metadata). */
export const MAX_GRPC_REFLECTION_BODY_BYTES = 256 * 1024;

/** Max per-call deadline (ms) the Worker relays (`/api/grpc`, `/api/grpc-web`) accept. */
export const GRPC_PROXY_MAX_TIMEOUT_MS = 300_000;

/**
 * Inline WSSE credentials (#1098). The relay builds a fresh `x-wsse` header
 * from them for each upstream call, since a UsernameToken is signed at the wire
 * (ADR-0016), not in the renderer.
 */
export const GrpcWsseCredentialSchema = z.object({
  username: z.string().min(1).max(1024),
  password: z.string().max(4096),
  passwordType: z.enum(['PasswordDigest', 'PasswordText']).optional(),
});

export type GrpcWsseCredential = z.infer<typeof GrpcWsseCredentialSchema>;

/** Mirrors `GrpcSpec` in `./grpc-proxy.ts`. Guarded by `tests/grpc-spec-parity.test.ts`. */
export const GrpcProxyRequestBodySchema = z.object({
  url: z.string().min(1),
  service: z.string().min(1),
  method: z.string().min(1),
  metadata: z.record(z.string(), z.string()).optional(),
  // `message` is opaque to the schema — the grpc handler passes it through to
  // `executeGrpcProxy`, which JSON-stringifies it before sending to Connect.
  // We accept `unknown` so the renderer can send any JSON-serialisable value.
  message: z.unknown().optional(),
  timeout: z.number().int().min(0).max(GRPC_PROXY_MAX_TIMEOUT_MS).optional(),
  wsse: GrpcWsseCredentialSchema.optional(),
});

export type GrpcProxyRequestBody = z.infer<typeof GrpcProxyRequestBodySchema>;

/**
 * Aggregate cap (UTF-8 key + value bytes) — the SAME limit as the call path
 * (`MAX_GRPC_METADATA_BYTES`, #895). No per-entry cap: a 1–2 KB bearer JWT that
 * a call accepts must not be rejected when it is sent with reflection (#887).
 */
export const GRPC_REFLECTION_METADATA_MAX_TOTAL_BYTES = MAX_GRPC_METADATA_BYTES;
const utf8 = new TextEncoder();
// RFC 9110 field-name token; values may not carry CR/LF/NUL (header injection).
const HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const HEADER_VALUE_RE = /^[^\r\n\0]*$/;

/**
 * Request metadata sent with a reflection query (#887), so reflection behind
 * an auth gateway works. Size-capped and token-validated at both boundaries
 * (Worker body + Electron IPC); hop-by-hop / proxy headers are then dropped by
 * `sanitizeRequestHeaders` where the request is built.
 */
export const GrpcReflectionMetadataSchema = z
  .record(
    z.string().regex(HEADER_NAME_RE, 'Invalid metadata key'),
    z.string().regex(HEADER_VALUE_RE, 'Metadata values must not contain CR, LF or NUL')
  )
  .superRefine((metadata, ctx) => {
    let total = 0;
    for (const [key, value] of Object.entries(metadata)) {
      total += utf8.encode(key).length + utf8.encode(value).length;
    }
    if (total > GRPC_REFLECTION_METADATA_MAX_TOTAL_BYTES) {
      ctx.addIssue({
        code: 'custom',
        message: `Total metadata exceeds ${GRPC_REFLECTION_METADATA_MAX_TOTAL_BYTES} bytes`,
      });
    }
  });

/** Body of `/api/grpc/reflection` (see `./grpc-reflection-proxy.ts`). */
export const GrpcReflectionRequestBodySchema = z.object({
  url: z.string().min(1),
  request: z.object({
    listServices: z.string().optional(),
    fileContainingSymbol: z.string().optional(),
    fileByFilename: z.string().optional(),
  }),
  metadata: GrpcReflectionMetadataSchema.optional(),
  timeout: z.number().int().min(1).max(300_000).optional(),
  wsse: GrpcWsseCredentialSchema.optional(),
});

export type GrpcReflectionRequestBody = z.infer<typeof GrpcReflectionRequestBodySchema>;
