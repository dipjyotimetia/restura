import { z } from 'zod';
import { MCP_PROXY_TRANSPORTS, MCP_TRANSPORT_ERROR, type McpSpec } from './mcp-proxy';
import { isMcpNotificationMethod } from './mcp-version';

/**
 * Zod schema for the JSON body POSTed to `/api/mcp`. Mirrors the
 * `McpSpec` interface in `./mcp-proxy.ts`. The Worker handler used to
 * validate `url` ad-hoc and rely on `validateMcpSpec` for the rest; this
 * schema centralises the boundary check so a malformed body returns a
 * structured 400 before `validateMcpSpec` is reached.
 *
 * `transport` is an enum carrying `validateMcpSpec`'s exact wording as its
 * error, so a wrong transport still reports the precise "expected ..." text,
 * and the parsed body is a real `McpSpec` (checked below) with no cast.
 */
export const McpRequestBodySchema = z.object({
  url: z.string().min(1),
  transport: z.enum(MCP_PROXY_TRANSPORTS, { error: MCP_TRANSPORT_ERROR }),
  postEndpoint: z.string().optional(),
  sessionId: z.string().max(1024).optional(),
  protocolVersion: z.string().max(64).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  jsonRpc: z
    .object({
      method: z.string().min(1),
      params: z.unknown().optional(),
      // Omitted only for JSON-RPC notifications (`notifications/*`), e.g.
      // the mandatory `notifications/initialized` after `initialize` (#862).
      id: z.union([z.string(), z.number()]).optional(),
    })
    .refine((rpc) => rpc.id !== undefined || isMcpNotificationMethod(rpc.method), {
      error: 'id is required for requests (only notifications/* may omit it)',
      path: ['id'],
    }),
  timeout: z.number().int().min(0).max(300_000).optional(),
});

export type McpRequestBody = z.infer<typeof McpRequestBodySchema>;

// Compile-time guard: a parsed body must be usable as `McpSpec` as-is.
McpRequestBodySchema satisfies z.ZodType<McpSpec>;
