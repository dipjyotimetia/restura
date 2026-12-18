import {
  type McpToolDescriptor as AgentMcpToolDescriptor,
  type AgentToolSourceAdapter,
  ContentBlockSchema,
  createMcpTools,
  MAX_AGENT_TOOLS_PER_CALL,
  mcpAgentToolName,
  type ToolSource,
} from '@shared/agent-lab';
import { normalizeMcpToolDescriptor } from '@shared/protocol/mcp-tool-descriptor';
import { McpClient, type McpClientStdioOptions } from '@/features/mcp/lib/mcpClient';
import { buildStdioLaunch } from '@/features/mcp/lib/mcpStdioLaunch';
import { useMcpStore } from '@/features/mcp/store/useMcpStore';
import { collectionScopedResolver } from '@/lib/shared/activeRequestScopes';
import { keyValuePairsToRecord } from '@/lib/shared/utils';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { CollectionItem, McpStdioConfig } from '@/types';

interface McpAgentClient {
  connect(): Promise<{ ok: true } | { ok: false; error: string }>;
  disconnect(): Promise<void>;
  discoverCapabilities(): Promise<
    | {
        tools: Array<{
          name: string;
          description?: string;
          inputSchema?: unknown;
          annotations?: unknown;
        }>;
      }
    | { error: string }
  >;
  callTool(
    name: string,
    args: unknown
  ): Promise<{ ok: true; result: unknown } | { ok: false; error: string }>;
}

export type McpAgentClientFactory = (config: {
  url: string;
  transport: 'streamable-http' | 'http-sse' | 'stdio';
  headers: Record<string, string>;
  connectionId: string;
  /** stdio only: the launch the desktop app asks the user to approve. */
  stdio?: McpClientStdioOptions;
}) => McpAgentClient;

function findStdioInItems(items: CollectionItem[], id: string): McpStdioConfig | undefined {
  for (const item of items) {
    if (item.request?.id === id && item.request.type === 'mcp') return item.request.stdio;
    const nested = item.items ? findStdioInItems(item.items, id) : undefined;
    if (nested) return nested;
  }
  return undefined;
}

/**
 * The stdio launch config for an MCP connection. A connection is keyed by the
 * MCP request that opened it, so look that request up in the open tabs first,
 * then in saved collections.
 */
export function stdioConfigForConnection(connectionId: string): McpStdioConfig | undefined {
  for (const tab of useRequestStore.getState().tabs) {
    const request = tab.request as { id?: string; type?: string; stdio?: McpStdioConfig };
    if (request.type === 'mcp' && request.id === connectionId && request.stdio)
      return request.stdio;
  }
  for (const collection of useCollectionStore.getState().collections) {
    const found = findStdioInItems(collection.items ?? [], connectionId);
    if (found) return found;
  }
  return undefined;
}

function sourceProfile(source: Extract<ToolSource, { kind: 'mcp' }>) {
  const profile = useMcpStore.getState().connections[source.connectionId];
  if (!profile) throw new Error(`MCP connection profile not found: ${source.connectionId}`);
  return profile;
}

function contentBlocks(result: unknown) {
  if (typeof result === 'object' && result !== null && 'content' in result) {
    const content = (result as { content?: unknown }).content;
    if (Array.isArray(content)) {
      const parsed = content.map((block) => ContentBlockSchema.safeParse(block));
      if (parsed.every((block) => block.success)) return parsed.map((block) => block.data);
    }
  }
  return [{ type: 'json' as const, value: result }];
}

function awaitWithAbort<Result>(
  promise: Promise<Result>,
  signal: AbortSignal | undefined
): Promise<Result> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise<Result>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('aborted', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export function createMcpAgentToolSourceAdapter(
  factory: McpAgentClientFactory = (config) => new McpClient(config)
): AgentToolSourceAdapter {
  const withClient = async <Result>(
    source: Extract<ToolSource, { kind: 'mcp' }>,
    signal: AbortSignal | undefined,
    operation: (client: McpAgentClient) => Promise<Result>
  ): Promise<Result> => {
    const profile = sourceProfile(source);
    const transport = profile.transport;
    // An MCP connection profile belongs to no collection, so resolve with no
    // collection scope rather than the store's default (the tab active when
    // the tool happens to run): that let whichever collection the user had
    // open meanwhile — its variables and secrets included — fill this
    // server's URL and headers, and made the same agent run resolve
    // differently depending on tab focus.
    const resolve = collectionScopedResolver(null);
    let stdio: McpClientStdioOptions | undefined;
    if (transport === 'stdio') {
      // A local server process: the desktop app asks the user to approve the
      // exact command before it is spawned (main-process stdio consent).
      const config = stdioConfigForConnection(source.connectionId);
      if (!config?.command.trim()) {
        throw new Error(
          `stdio MCP connection ${source.connectionId} has no launch command; open its MCP request and set one`
        );
      }
      stdio = buildStdioLaunch(config, resolve);
    }
    const client = factory({
      ...(stdio ? { stdio } : {}),
      url: resolve(profile.url),
      transport,
      headers: Object.fromEntries(
        Object.entries(keyValuePairsToRecord(profile.headers)).map(([key, value]) => [
          key,
          resolve(value),
        ])
      ),
      connectionId: `agent-${crypto.randomUUID()}`,
    });
    const abort = () => void client.disconnect();
    signal?.addEventListener('abort', abort, { once: true });
    let connectSettled = false;
    const connect = client.connect().finally(() => {
      connectSettled = true;
    });
    try {
      signal?.throwIfAborted();
      const connected = await awaitWithAbort(connect, signal);
      if (!connected.ok) throw new Error(`MCP connection failed: ${connected.error}`);
      signal?.throwIfAborted();
      return await awaitWithAbort(operation(client), signal);
    } finally {
      signal?.removeEventListener('abort', abort);
      await client.disconnect();
      // An abort can win before the transport's asynchronous connect handler
      // registers its session. Close once more after that pending connect
      // settles so a late successful registration cannot become orphaned.
      if (!connectSettled && signal?.aborted)
        void connect.then(
          () => client.disconnect(),
          () => {}
        );
    }
  };

  return {
    kind: 'mcp',
    assertSource(source) {
      if (source.kind !== 'mcp') throw new Error(`MCP adapter cannot resolve ${source.kind} tools`);
      sourceProfile(source);
    },
    async resolve(source, signal) {
      if (source.kind !== 'mcp') throw new Error(`MCP adapter cannot resolve ${source.kind} tools`);
      const tools = await createMcpTools(
        source,
        {
          listTools: async (signal) =>
            withClient(source, signal, async (client) => {
              const capabilities = await client.discoverCapabilities();
              if ('error' in capabilities)
                throw new Error(`MCP discovery failed: ${capabilities.error}`);
              // Re-normalize so safety annotations (destructive / open-world)
              // reach permission classification; dropping them would let a
              // policy that auto-approves `mutation` run destructive tools.
              return capabilities.tools.flatMap((raw): AgentMcpToolDescriptor[] => {
                const tool = normalizeMcpToolDescriptor(raw);
                if (!tool) return [];
                return [
                  {
                    name: tool.name,
                    ...(tool.description ? { description: tool.description } : {}),
                    inputSchema: (tool.inputSchema ?? {}) as Record<string, unknown>,
                    ...(tool.annotations ? { annotations: tool.annotations } : {}),
                  },
                ];
              });
            }),
          callTool: async (name, arguments_, signal) =>
            withClient(source, signal, async (client) => {
              const response = await client.callTool(name, arguments_);
              if (!response.ok) throw new Error(`MCP tool ${name} failed: ${response.error}`);
              return contentBlocks(response.result);
            }),
        },
        signal,
        {
          // Same rule as the CLI: sanitized and capped at 64 chars (IPC `name max(64)`).
          nameForTool: (name) => mcpAgentToolName(source.connectionId, name),
          // One desktop model call carries at most 32 tools (IPC `tools max(32)`):
          // refuse a larger server up front with the fix, not a zod failure later.
          maxTools: MAX_AGENT_TOOLS_PER_CALL,
        }
      );
      return tools;
    },
  };
}
