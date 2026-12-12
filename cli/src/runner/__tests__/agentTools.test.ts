import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ToolSource } from '@shared/agent-lab';
import type { Fetcher } from '@shared/protocol/types';
import { describe, expect, it, vi } from 'vitest';
import type { AgentRuntimeManifest } from '../../commands/agentRuntime.js';
import { connectCliMcpClient } from '../agentMcpClient.js';
import { AgentPreflightError } from '../agentPreflightError.js';
import { agentToolVariables, resolveCliAgentTools } from '../agentTools.js';
import type { LoadedRequest } from '../collectionLoader.js';
import { executeHttp } from '../executors/http.js';
import type { ExecuteOptions } from '../executors/types.js';

vi.mock('../agentMcpClient.js', () => ({ connectCliMcpClient: vi.fn() }));

const runtime: AgentRuntimeManifest = {
  schemaVersion: 1,
  sources: [{ id: 'orders', kind: 'collection', path: './orders', requestIds: ['get-orders'] }],
};

function dependencies(method = 'GET') {
  return {
    loadCollection: vi.fn().mockResolvedValue({
      requests: [
        {
          relativePath: 'Orders/Get orders',
          folderPath: ['Orders'],
          type: 'http',
          request: { id: 'get-orders', method },
        },
      ],
    }),
    executeHttp: vi.fn().mockResolvedValue({
      status: 200,
      passed: true,
      durationMs: 12,
      bodyBytes: 2,
      responseHeaders: { 'content-type': 'application/json' },
      responseBody: '[]',
    }),
  };
}

describe('resolveCliAgentTools', () => {
  it('exposes an explicitly listed saved GET request with no model-controlled URL', async () => {
    const deps = dependencies();
    const resolved = await resolveCliAgentTools(
      [{ kind: 'restura-request', requestId: 'get-orders' }],
      runtime,
      {
        variables: { API_URL: 'https://api.example.test' },
        environment: {},
        timeoutMs: 5_000,
        allowLocalhost: false,
      },
      deps
    );
    const { tools } = resolved;

    expect(tools).toHaveLength(1);
    expect(tools[0]?.permissionClass).toBe('read');
    expect(tools[0]?.definition.inputSchema).toMatchObject({ additionalProperties: false });
    const controller = new AbortController();
    const output = await tools[0]!.execute({}, { signal: controller.signal });
    expect(deps.executeHttp).toHaveBeenCalledWith(
      expect.objectContaining({ request: expect.objectContaining({ id: 'get-orders' }) }),
      expect.objectContaining({
        allowLocalhost: false,
        timeoutMs: 5_000,
        signal: controller.signal,
        fetcher: expect.any(Function),
        oauthFetch: expect.any(Function),
      })
    );
    expect(output).toEqual([
      expect.objectContaining({
        type: 'json',
        value: expect.objectContaining({ status: 200, body: '[]' }),
      }),
    ]);
  });

  it.each(['POST', 'PATCH', 'DELETE'])('rejects mutable saved request %s', async (method) => {
    await expect(
      resolveCliAgentTools(
        [{ kind: 'restura-request', requestId: 'get-orders' }] satisfies ToolSource[],
        runtime,
        { variables: {}, environment: {}, timeoutMs: 5_000, allowLocalhost: false },
        dependencies(method)
      )
    ).rejects.toThrow(/GET, HEAD, or OPTIONS/);
  });
});

describe('agent tool variables (review #9)', () => {
  it('layers --env < collection < folder variables, as workflow run does', () => {
    expect(
      agentToolVariables(
        { baseUrl: 'https://env.test', token: 't', region: 'env' },
        [
          { key: 'baseUrl', value: 'https://collection.test' },
          { key: 'region', value: 'collection' },
          { key: 'off', value: 'x', enabled: false },
        ],
        { region: 'folder' }
      )
    ).toEqual({ baseUrl: 'https://collection.test', token: 't', region: 'folder' });
  });

  it('sends a saved request tool with collection and folder variables', async () => {
    const deps = dependencies();
    deps.loadCollection.mockResolvedValue({
      meta: { variables: [{ key: 'baseUrl', value: 'https://api.example.test' }] },
      requests: [
        {
          relativePath: 'Orders/Get orders',
          folderPath: ['Orders'],
          folderVariables: { path: '/orders' },
          type: 'http',
          request: { id: 'get-orders', method: 'GET' },
        },
      ],
    });
    const { tools } = await resolveCliAgentTools(
      [{ kind: 'restura-request', requestId: 'get-orders' }],
      runtime,
      { variables: { token: 't' }, environment: {}, timeoutMs: 5_000, allowLocalhost: false },
      deps
    );
    await tools[0]!.execute({}, { signal: new AbortController().signal });
    expect(deps.executeHttp).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        vars: { token: 't', baseUrl: 'https://api.example.test', path: '/orders' },
      })
    );
  });
});

describe('resolveCliAgentTools name collisions', () => {
  const prefix = 'a'.repeat(70);
  const ids = [`${prefix}-one`, `${prefix}-two`];

  it('names both requests whose 64-char tool names collide', async () => {
    const deps = dependencies();
    deps.loadCollection.mockResolvedValue({
      requests: ids.map((id) => ({
        relativePath: `Orders/${id}`,
        folderPath: ['Orders'],
        type: 'http',
        request: { id, method: 'GET' },
      })),
    });

    const error = await resolveCliAgentTools(
      ids.map((requestId) => ({ kind: 'restura-request', requestId })) satisfies ToolSource[],
      {
        schemaVersion: 1,
        sources: [{ id: 'orders', kind: 'collection', path: './orders', requestIds: ids }],
      },
      { variables: {}, environment: {}, timeoutMs: 5_000, allowLocalhost: false },
      deps
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(AgentPreflightError);
    expect((error as Error).message).toContain(ids[0]);
    expect((error as Error).message).toContain(ids[1]);
  });
});

describe('resolveCliAgentTools scripted requests', () => {
  it.each(['preRequestScript', 'testScript'])(
    'refuses a saved request carrying a %s (scripts never run in the CLI)',
    async (field) => {
      const deps = dependencies();
      deps.loadCollection.mockResolvedValue({
        requests: [
          {
            relativePath: 'Orders/Get orders',
            folderPath: ['Orders'],
            type: 'http',
            request: { id: 'get-orders', method: 'GET', [field]: 'pm.environment.set("a", 1)' },
          },
        ],
      });

      const error = await resolveCliAgentTools(
        [{ kind: 'restura-request', requestId: 'get-orders' }] satisfies ToolSource[],
        runtime,
        { variables: {}, environment: {}, timeoutMs: 5_000, allowLocalhost: false },
        deps
      ).catch((cause: unknown) => cause);

      expect(error).toBeInstanceOf(AgentPreflightError);
      expect((error as Error).message).toMatch(/get-orders.*script/);
    }
  );
});

describe('resolveCliAgentTools keyless client certificate', () => {
  it('refuses up front a saved request whose client certificate has no key', async () => {
    const deps = dependencies();
    deps.loadCollection.mockResolvedValue({
      requests: [
        {
          relativePath: 'Orders/Get orders',
          folderPath: ['Orders'],
          type: 'http',
          request: {
            id: 'get-orders',
            method: 'GET',
            settings: { clientCert: { format: 'pem', cert: '-----BEGIN CERTIFICATE-----' } },
          },
        },
      ],
    });

    const error = await resolveCliAgentTools(
      [{ kind: 'restura-request', requestId: 'get-orders' }] satisfies ToolSource[],
      runtime,
      { variables: {}, environment: {}, timeoutMs: 5_000, allowLocalhost: false },
      deps
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(AgentPreflightError);
    expect((error as Error).message).toMatch(
      /get-orders.*client certificate without its private key/
    );
  });
});

describe('resolveCliAgentTools MCP annotations', () => {
  const mcpRuntime: AgentRuntimeManifest = {
    schemaVersion: 1,
    sources: [
      {
        id: 'docs',
        kind: 'mcp',
        url: 'https://mcp.example.test/mcp',
        transport: 'streamable-http',
        headers: [],
        readOnly: true,
        allowedTools: ['search_docs', 'drop_table'],
      },
    ],
  };
  const options = { variables: {}, environment: {}, timeoutMs: 5_000, allowLocalhost: false };
  const source = [{ kind: 'mcp', connectionId: 'docs' }] satisfies ToolSource[];

  it('refuses a manifest-listed tool the server marks destructive, and disposes the session', async () => {
    const dispose = vi.fn().mockResolvedValue(undefined);
    vi.mocked(connectCliMcpClient).mockResolvedValue({
      listTools: async () => [
        {
          name: 'search_docs',
          inputSchema: { type: 'object' },
          annotations: { readOnlyHint: true },
        },
        {
          name: 'drop_table',
          inputSchema: { type: 'object' },
          annotations: { readOnlyHint: true, destructiveHint: true },
        },
      ],
      callTool: vi.fn(),
      dispose,
    });

    const error = await resolveCliAgentTools(source, mcpRuntime, options, dependencies()).catch(
      (cause: unknown) => cause
    );

    expect(error).toBeInstanceOf(AgentPreflightError);
    expect((error as Error).message).toMatch(/destructiveHint.*drop_table/);
    expect(dispose).toHaveBeenCalled();
  });

  it('refuses a manifest-listed tool the server explicitly marks not read-only (#1026)', async () => {
    const dispose = vi.fn().mockResolvedValue(undefined);
    vi.mocked(connectCliMcpClient).mockResolvedValue({
      listTools: async () => [
        { name: 'search_docs', inputSchema: { type: 'object' } },
        {
          name: 'drop_table',
          inputSchema: { type: 'object' },
          annotations: { readOnlyHint: false },
        },
      ],
      callTool: vi.fn(),
      dispose,
    });

    const error = await resolveCliAgentTools(source, mcpRuntime, options, dependencies()).catch(
      (cause: unknown) => cause
    );

    expect(error).toBeInstanceOf(AgentPreflightError);
    expect((error as Error).message).toMatch(/readOnlyHint: false.*drop_table/);
    expect(dispose).toHaveBeenCalled();
  });

  it('still exposes manifest-listed tools that are not destructive-hinted as read', async () => {
    vi.mocked(connectCliMcpClient).mockResolvedValue({
      listTools: async () => [
        { name: 'search_docs', inputSchema: { type: 'object' } },
        {
          name: 'drop_table',
          inputSchema: { type: 'object' },
          annotations: { destructiveHint: false },
        },
      ],
      callTool: vi.fn(),
      dispose: vi.fn().mockResolvedValue(undefined),
    });

    const { tools } = await resolveCliAgentTools(source, mcpRuntime, options, dependencies());

    expect(tools.map((tool) => tool.permissionClass)).toEqual(['read', 'read']);
  });
});

describe('resolveCliAgentTools unresolvable variables', () => {
  it('refuses a saved request using a private variable with no value; nothing is fetched', async () => {
    const fetcher = vi.fn<Fetcher>();
    const deps = {
      loadCollection: vi.fn().mockResolvedValue({
        requests: [
          {
            relativePath: 'Orders/Get orders',
            folderPath: ['Orders'],
            type: 'http',
            request: {
              id: 'get-orders',
              name: 'Get orders',
              type: 'http',
              method: 'GET',
              url: 'https://api.example.test/orders',
              headers: [
                { id: 'h', key: 'Authorization', value: 'Bearer {{token}}', enabled: true },
              ],
              params: [],
              body: { type: 'none' },
              auth: { type: 'none' },
            },
            privateVariableNames: ['token'],
          },
        ],
      }),
      // The real HTTP executor, with only the transport swapped for a spy.
      executeHttp: (item: LoadedRequest, options: ExecuteOptions) =>
        executeHttp(item, { ...options, fetcher }),
    };
    const { tools } = await resolveCliAgentTools(
      [{ kind: 'restura-request', requestId: 'get-orders' }],
      runtime,
      { variables: {}, environment: {}, timeoutMs: 5_000, allowLocalhost: false },
      deps
    );
    const output = await tools[0]?.execute({}, { signal: new AbortController().signal });
    expect(fetcher).not.toHaveBeenCalled();
    expect(JSON.stringify(output)).toContain('Private variable \\"token\\" is unavailable');
  });
});

describe('resolveCliAgentTools OAuth2 token redirect', () => {
  it('refuses a 3xx from the token endpoint on the DNS-pinned path, like the CLI token fetch', async () => {
    const hits: string[] = [];
    const server = createServer((req, res) => {
      hits.push(req.url ?? '');
      if (req.url === '/token') {
        res.writeHead(307, { location: '/token-target' });
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"access_token":"STOLEN","token_type":"Bearer"}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const deps = {
        loadCollection: vi.fn().mockResolvedValue({
          requests: [
            {
              relativePath: 'Orders/Get orders',
              folderPath: ['Orders'],
              type: 'http',
              request: {
                id: 'get-orders',
                name: 'Get orders',
                type: 'http',
                method: 'GET',
                url: `${base}/orders`,
                headers: [],
                params: [],
                body: { type: 'none' },
                auth: {
                  type: 'oauth2',
                  oauth2: { clientId: 'C', clientSecret: 'S', tokenUrl: `${base}/token` },
                },
              },
            },
          ],
        }),
        // The real executor and the real pinned session transport (oauthFetch).
        executeHttp,
      };
      const { tools, dispose } = await resolveCliAgentTools(
        [{ kind: 'restura-request', requestId: 'get-orders' }],
        runtime,
        { variables: {}, environment: {}, timeoutMs: 5_000, allowLocalhost: true },
        deps
      );
      const output = await tools[0]?.execute({}, { signal: new AbortController().signal });
      await dispose?.();
      expect(hits).toEqual(['/token']);
      expect(JSON.stringify(output)).toContain(
        'OAuth2 token endpoint answered with a redirect (307); refusing to follow it with the client credentials.'
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
