import { z } from 'zod';
import { ContractCheckSchema } from './contract-check-schema';

/** Persisted shape for safe, non-executing console-native editor drafts. */
export const ConsoleNativeDraftSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('http'),
    credentialsOmitted: z.literal(true),
    url: z.string(),
    method: z.string(),
    headers: z.record(z.string(), z.string()),
    body: z.string().optional(),
  }),
  z.object({
    kind: z.literal('graphql'),
    credentialsOmitted: z.literal(true),
    url: z.string(),
    headers: z.record(z.string(), z.string()),
    query: z.string(),
    variables: z.string(),
    operationName: z.string().optional(),
  }),
  z.object({
    kind: z.literal('grpc'),
    credentialsOmitted: z.literal(true),
    url: z.string(),
    service: z.string(),
    method: z.string(),
    message: z.string(),
    metadata: z.record(z.string(), z.string()),
    methodType: z
      .enum(['unary', 'server-streaming', 'client-streaming', 'bidirectional-streaming'])
      .optional()
      .catch(undefined),
  }),
  z.object({
    kind: z.literal('mcp'),
    credentialsOmitted: z.literal(true),
    url: z.string(),
    transport: z.enum(['streamable-http', 'http-sse', 'stdio']),
    headers: z.record(z.string(), z.string()),
    method: z.string().optional(),
    params: z.string().optional(),
  }),
]);

/**
 * Schema for a single persisted console entry. Validated on rehydrate so a
 * single corrupt record (e.g. from a partial write or older app version)
 * doesn't poison the whole console.
 */
const ConsoleLogSchema = z.object({
  type: z.enum(['log', 'error', 'warn', 'info']),
  message: z.string(),
  timestamp: z.number(),
});

const ConsoleTestSchema = z.object({
  name: z.string(),
  passed: z.boolean(),
  error: z.string().optional(),
});

export const ConsoleFrameSchema = z.object({
  id: z.string(),
  timestamp: z.number(),
  // Keep in sync with FrameProtocol in useConsoleStore.ts.
  protocol: z.enum(['websocket', 'socketio', 'kafka', 'mqtt', 'sse', 'grpc', 'graphql']),
  direction: z.enum(['in', 'out', 'system']),
  connectionId: z.string().optional(),
  label: z.string().optional(),
  payload: z.string(),
  bytes: z.number().optional(),
});

const ConsoleProtocolSchema = z.enum([
  'http',
  'grpc',
  'graphql',
  'mcp',
  'sse',
  'websocket',
  'kafka',
  'mqtt',
  'socketio',
]);

const ms = z.number(); // a duration in milliseconds

export const ConsoleEntrySchema = z.object({
  id: z.string(),
  timestamp: z.number(),
  protocol: ConsoleProtocolSchema.optional(),
  request: z.object({
    method: z.string(),
    url: z.string(),
    headers: z.record(z.string(), z.string()),
    body: z.string().optional(),
    bodyType: z
      .enum([
        'none',
        'json',
        'xml',
        'form-data',
        'x-www-form-urlencoded',
        'binary',
        'protobuf',
        'graphql',
        'text',
        'multipart-mixed',
      ])
      .optional()
      .catch(undefined),
    formData: z
      .array(z.object({ name: z.string(), value: z.string(), fileName: z.string().optional() }))
      .optional()
      .catch(undefined),
  }),
  // Request URL with `{{variables}}` substituted — see ConsoleEntry.resolvedUrl.
  resolvedUrl: z.string().optional(),
  response: z.object({
    id: z.string(),
    requestId: z.string(),
    status: z.number(),
    statusText: z.string(),
    headers: z.record(z.string(), z.union([z.string(), z.array(z.string())])),
    setCookies: z.array(z.string()).optional(),
    body: z.string(),
    size: z.number(),
    time: z.number(),
    timestamp: z.number(),
    // Mirrors `Response`'s optional fields: the store keeps the parsed copy, so a
    // missing one is stripped on reload (drift check: console-entry-schema.test.ts).
    bodyEncoding: z.literal('base64').optional().catch(undefined),
    negotiatedAlpn: z.enum(['h1.1', 'h2', 'h3']).optional().catch(undefined),
    bodyNotice: z.string().optional().catch(undefined),
    partial: z.boolean().optional().catch(undefined),
    timings: z
      .object({ dns: ms.optional(), connect: ms.optional(), ttfb: ms, download: ms })
      .optional()
      .catch(undefined),
    mcpOutcome: z.enum(['result', 'tool-error', 'jsonrpc-error']).optional().catch(undefined),
    contract: ContractCheckSchema.optional().catch(undefined),
  }),
  scriptLogs: z.array(ConsoleLogSchema).optional(),
  tests: z.array(ConsoleTestSchema).optional(),
  // Bytes sent on the wire (body + headers), when measurable.
  requestSize: z.number().optional(),
  // Pinned entries survive preserve-on-send clears and trimming.
  pinned: z.boolean().optional(),
  // Body exceeded the live capture cap and was cut at capture time.
  bodyTruncated: z.boolean().optional(),
  // Collection-run provenance (set when an entry comes from the runner).
  runId: z.string().optional(),
  runLabel: z.string().optional(),
  iteration: z.number().optional(),
  source: z
    .object({
      protocol: ConsoleProtocolSchema,
      connectionId: z.string().optional(),
    })
    .optional(),
  nativeDraft: ConsoleNativeDraftSchema.optional(),
});
