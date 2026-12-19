import {
  Client,
  SSEClientTransport,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import type { AgentMcpClient, ContentBlock, McpToolDescriptor } from '@shared/agent-lab';
import { validateMcpSpec } from '@shared/protocol/mcp-proxy';
import { version } from '../../package.json';
import type { AgentRuntimeSource } from '../commands/agentRuntime.js';
import { connectWithinDeadline } from './mcpSession.js';
import { createPinnedMcpFetchSession } from './pinnedMcpFetch.js';

type McpRuntimeSource = Extract<AgentRuntimeSource, { kind: 'mcp' }>;

export interface CliMcpClientOptions {
  environment: Readonly<Record<string, string | undefined>>;
  allowLocalhost: boolean;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface ConnectedCliMcpClient extends AgentMcpClient {
  dispose(): Promise<void>;
}

/**
 * Connect a CI MCP source using the official SDK. The manifest's `readOnly`
 * assertion and explicit tool allowlist are both required before this helper
 * is reachable. Every SDK request is DNS-pinned and redirects are refused,
 * including legacy SSE endpoints announced after connect.
 */
export async function connectCliMcpClient(
  source: McpRuntimeSource,
  options: CliMcpClientOptions
): Promise<ConnectedCliMcpClient> {
  const headers: Record<string, string> = {};
  for (const header of source.headers) {
    const value = options.environment[header.env];
    if (value === undefined)
      throw new Error(`MCP header environment variable is not set: ${header.env}`);
    headers[header.name] = value;
  }
  const validation = validateMcpSpec(
    {
      url: source.url,
      transport: source.transport,
      ...(source.transport === 'http-sse' ? { postEndpoint: source.url } : {}),
      headers,
      jsonRpc: { id: 'agent-preflight', method: 'initialize' },
    },
    options.allowLocalhost
  );
  if (!validation.ok) throw new Error(validation.error);

  const pinnedSession = createPinnedMcpFetchSession(options.allowLocalhost);
  const transportOptions = {
    fetch: pinnedSession.fetch,
    requestInit: { headers: validation.headers },
  };
  // SSEClientTransport is deprecated upstream but is the only way to reach
  // legacy HTTP+SSE servers; the SDK says clients should keep both.
  const transport =
    source.transport === 'streamable-http'
      ? new StreamableHTTPClientTransport(new URL(source.url), transportOptions)
      : new SSEClientTransport(new URL(source.url), transportOptions);
  const client = new Client(
    { name: 'restura-cli', version },
    { capabilities: {}, versionNegotiation: { mode: 'auto' } }
  );
  const abort = () => {
    void client.close().catch(() => {});
    void pinnedSession.dispose();
  };
  options.signal?.addEventListener('abort', abort, { once: true });
  try {
    options.signal?.throwIfAborted();
    // The SDK's own timeout covers only initialize; a legacy SSE server that
    // never sends `endpoint` would otherwise hang tool resolution forever.
    await connectWithinDeadline(client, transport, options.timeoutMs, options.signal);
    options.signal?.throwIfAborted();
  } catch (error) {
    await client.close().catch(() => {});
    await pinnedSession.dispose();
    options.signal?.removeEventListener('abort', abort);
    throw error;
  }

  return {
    async listTools(signal) {
      const result = await client.listTools(undefined, { signal, timeout: options.timeoutMs });
      return result.tools.map(
        (tool): McpToolDescriptor => ({
          name: tool.name,
          ...(tool.description ? { description: tool.description } : {}),
          inputSchema: tool.inputSchema as Record<string, unknown>,
          ...(tool.annotations
            ? {
                annotations: {
                  ...(tool.annotations.readOnlyHint !== undefined
                    ? { readOnlyHint: tool.annotations.readOnlyHint }
                    : {}),
                  ...(tool.annotations.destructiveHint !== undefined
                    ? { destructiveHint: tool.annotations.destructiveHint }
                    : {}),
                  ...(tool.annotations.openWorldHint !== undefined
                    ? { openWorldHint: tool.annotations.openWorldHint }
                    : {}),
                },
              }
            : {}),
        })
      );
    },
    async callTool(name, arguments_, signal): Promise<ContentBlock[]> {
      const result = await client.callTool(
        { name, arguments: arguments_ as Record<string, unknown> },
        { signal, timeout: options.timeoutMs }
      );
      return [{ type: 'json', value: result }];
    },
    async dispose() {
      options.signal?.removeEventListener('abort', abort);
      await Promise.allSettled([client.close(), pinnedSession.dispose()]);
    },
  };
}
