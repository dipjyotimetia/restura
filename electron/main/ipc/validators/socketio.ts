// Socket.IO IPC schemas (`socketio:*`). Split out of core.ts (size cap).
import { z } from 'zod';
import { ConnectionIdSchema, StreamingSecretVariablesSchema } from './core';

// Socket.IO Schemas

// Hop-by-hop and security-sensitive headers that must not be forwarded to
// arbitrary Socket.IO servers via extraHeaders.
const SOCKETIO_HEADER_DENYLIST = new Set([
  'host',
  'origin',
  'connection',
  'upgrade',
  'transfer-encoding',
  'te',
  'proxy-authorization',
  'proxy-connection',
  'sec-websocket-key',
  'sec-websocket-version',
]);

export const SocketIoConnectionIdSchema = ConnectionIdSchema;

const SOCKETIO_MAX_AUTH_BYTES = 64 * 1024;

function jsonByteLength(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value) ?? '').length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

const NAMESPACE_RE = /^\/[A-Za-z0-9/_-]*$/;
const NAMESPACE_ERROR = 'Namespace must start with / and contain only safe characters';
const PATH_ERROR = 'Path must start with /';
const SOCKETIO_SCHEMES = ['http:', 'https:', 'ws:', 'wss:'];

/**
 * Where a Socket.IO connect may go, checked by the handler on the final values
 * once desktop secret variables (#890) are substituted. Messages never quote a
 * value.
 */
export function socketIoTargetError(target: {
  url: string;
  namespace?: string | undefined;
  path?: string | undefined;
}): string | undefined {
  let protocol: string;
  try {
    protocol = new URL(target.url).protocol;
  } catch {
    return 'Invalid Socket.IO URL';
  }
  if (!SOCKETIO_SCHEMES.includes(protocol)) {
    return 'Only http(s) and ws(s) Socket.IO URLs are allowed';
  }
  if (target.namespace !== undefined && !NAMESPACE_RE.test(target.namespace)) {
    return NAMESPACE_ERROR;
  }
  if (target.path !== undefined && !target.path.startsWith('/')) return PATH_ERROR;
  return undefined;
}

/** A field that still holds a secret-variable token main resolves (#890). */
const deferred = (value: string, vars: Record<string, unknown> | undefined): boolean =>
  vars !== undefined && Object.keys(vars).length > 0 && value.includes('{{');

export const SocketIoConnectSchema = z
  .object({
    connectionId: SocketIoConnectionIdSchema,
    url: z
      .url('Invalid Socket.IO URL')
      .refine((url) => ['http:', 'https:', 'ws:', 'wss:'].includes(new URL(url).protocol), {
        message: 'Only http(s) and ws(s) Socket.IO URLs are allowed',
      }),
    // Checked below: a secret-variable token is allowed until main resolves it.
    namespace: z.string().max(1024).optional(),
    path: z.string().max(1024).optional(),
    // Any JSON-serialisable object (nested auth, numbers, booleans) — SIO-4.
    auth: z
      .record(z.string(), z.unknown())
      .refine((auth) => jsonByteLength(auth) <= SOCKETIO_MAX_AUTH_BYTES, {
        message: `Handshake auth must serialise to at most ${SOCKETIO_MAX_AUTH_BYTES} bytes of JSON`,
      })
      .optional(),
    query: z.record(z.string(), z.string()).optional(),
    extraHeaders: z
      .record(z.string(), z.string())
      .refine(
        (headers) =>
          !Object.keys(headers).some((k) => SOCKETIO_HEADER_DENYLIST.has(k.toLowerCase())),
        {
          message: `Headers must not include hop-by-hop or security-sensitive fields: ${[...SOCKETIO_HEADER_DENYLIST].join(', ')}`,
        }
      )
      .optional(),
    transports: z
      .array(z.enum(['websocket', 'polling']))
      .min(1)
      .optional(),
    reconnection: z.boolean().optional(),
    reconnectionAttempts: z.number().int().nonnegative().max(100).optional(),
    reconnectionDelay: z.number().int().nonnegative().max(60_000).optional(),
    reconnectionDelayMax: z.number().int().nonnegative().max(300_000).optional(),
    randomizationFactor: z.number().min(0).max(1).optional(),
    timeout: z.number().int().positive().max(120_000).optional(),
    forceNew: z.boolean().optional(),
    // #890: SecretRef-backed `{{vars}}` left as tokens in the URL, namespace,
    // path, query, header values and auth; resolved in main (ADR-0007).
    secretVariables: StreamingSecretVariablesSchema.optional(),
  })
  .superRefine((cfg, ctx) => {
    const vars = cfg.secretVariables;
    if (cfg.namespace !== undefined && !NAMESPACE_RE.test(cfg.namespace)) {
      if (!deferred(cfg.namespace, vars)) {
        ctx.addIssue({ code: 'custom', path: ['namespace'], message: NAMESPACE_ERROR });
      }
    }
    if (cfg.path !== undefined && !cfg.path.startsWith('/') && !deferred(cfg.path, vars)) {
      ctx.addIssue({ code: 'custom', path: ['path'], message: PATH_ERROR });
    }
  });

export const SocketIoEmitSchema = z.object({
  connectionId: SocketIoConnectionIdSchema,
  eventName: z.string().min(1).max(256),
  args: z.array(z.unknown()).max(32),
  ackId: z.string().min(1).max(128).optional(),
  ackTimeoutMs: z.number().int().positive().max(60_000).optional(),
  volatile: z.boolean().optional(),
  compress: z.boolean().optional(),
  // #890: secret tokens in the event name / arg strings, resolved in main.
  secretVariables: StreamingSecretVariablesSchema.optional(),
});

/** Answer a server-requested acknowledgement (SIO-1). */
export const SocketIoReplyAckSchema = z.object({
  connectionId: SocketIoConnectionIdSchema,
  serverAckId: z.string().min(1).max(128),
  args: z.array(z.unknown()).max(32),
  secretVariables: StreamingSecretVariablesSchema.optional(),
});

export const SocketIoDisconnectSchema = z.object({
  connectionId: SocketIoConnectionIdSchema,
});

export type SocketIoConnectConfig = z.infer<typeof SocketIoConnectSchema>;
export type SocketIoEmitConfig = z.infer<typeof SocketIoEmitSchema>;
export type SocketIoDisconnectConfig = z.infer<typeof SocketIoDisconnectSchema>;
export type SocketIoReplyAckConfig = z.infer<typeof SocketIoReplyAckSchema>;
