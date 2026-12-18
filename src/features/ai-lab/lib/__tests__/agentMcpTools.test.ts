import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useMcpStore } from '@/features/mcp/store/useMcpStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useRequestStore } from '@/store/useRequestStore';
import { createMcpAgentToolSourceAdapter, stdioConfigForConnection } from '../agentMcpTools';

const client = {
  connect: vi.fn(),
  disconnect: vi.fn(),
  discoverCapabilities: vi.fn(),
  callTool: vi.fn(),
};

describe('MCP agent tool adapter', () => {
  beforeEach(() => {
    client.connect.mockReset();
    client.disconnect.mockReset();
    client.discoverCapabilities.mockReset();
    client.callTool.mockReset();
    useMcpStore.setState({
      connections: {
        profile: {
          id: 'profile',
          url: 'https://mcp.example.com',
          transport: 'streamable-http',
          headers: [],
          status: 'disconnected',
          capabilities: null,
          log: [],
          createdAt: 0,
        },
      },
      activeConnectionId: null,
    });
  });

  it('resolves the profile URL and headers with no collection scope, not the active tab', async () => {
    const original = useEnvironmentStore.getState().resolveVariables;
    const resolveVariables = vi.fn((text: string, _scope?: { collectionId: string | null }) =>
      text.replace('{{host}}', 'resolved.test')
    );
    useEnvironmentStore.setState({ resolveVariables });
    try {
      useMcpStore.setState((state) => ({
        connections: {
          profile: {
            ...state.connections.profile!,
            url: 'https://{{host}}/mcp',
            headers: [{ id: 'h', key: 'X-Host', value: '{{host}}', enabled: true }],
          },
        },
      }));
      client.connect.mockResolvedValue({ ok: true });
      client.discoverCapabilities.mockResolvedValue({ tools: [] });
      client.disconnect.mockResolvedValue(undefined);
      const factory = vi.fn(() => client);
      const adapter = createMcpAgentToolSourceAdapter(factory);
      await adapter.resolve({ kind: 'mcp', connectionId: 'profile', allowedTools: [] });

      expect(factory).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://resolved.test/mcp',
          headers: { 'X-Host': 'resolved.test' },
        })
      );
      expect(resolveVariables).toHaveBeenCalledTimes(2);
      for (const call of resolveVariables.mock.calls) {
        expect(call[1]).toEqual({ collectionId: null });
      }
    } finally {
      useEnvironmentStore.setState({ resolveVariables: original });
    }
  });

  it('uses a saved profile, enforces the allowlist, and closes each agent-owned session', async () => {
    client.connect.mockResolvedValue({ ok: true });
    client.discoverCapabilities.mockResolvedValue({
      tools: [
        { name: 'read_order', description: 'Read an order.', inputSchema: { type: 'object' } },
        { name: 'delete_order', description: 'Delete an order.', inputSchema: { type: 'object' } },
      ],
    });
    client.callTool.mockResolvedValue({
      ok: true,
      result: { content: [{ type: 'text', text: 'paid' }] },
    });
    client.disconnect.mockResolvedValue(undefined);
    const adapter = createMcpAgentToolSourceAdapter(() => client);

    const [tool] = await adapter.resolve({
      kind: 'mcp',
      connectionId: 'profile',
      allowedTools: ['read_order'],
    });
    await expect(tool!.execute({}, { signal: new AbortController().signal })).resolves.toEqual([
      { type: 'text', text: 'paid' },
    ]);
    expect(tool?.permissionClass).toBe('mutation');
    expect(client.disconnect).toHaveBeenCalledTimes(2);
  });

  it('refuses a server exposing more than 32 tools with an allowedTools hint', async () => {
    client.connect.mockResolvedValue({ ok: true });
    client.disconnect.mockResolvedValue(undefined);
    client.discoverCapabilities.mockResolvedValue({
      tools: Array.from({ length: 33 }, (_, index) => ({
        name: `tool${index}`,
        description: 'd',
        inputSchema: { type: 'object' },
      })),
    });
    const adapter = createMcpAgentToolSourceAdapter(() => client);

    await expect(adapter.resolve({ kind: 'mcp', connectionId: 'profile' })).rejects.toThrow(
      'MCP server "profile" exposes 33 tools; set allowedTools to at most 32 of them'
    );
  });

  it('rejects a missing saved profile before model execution can begin', () => {
    const adapter = createMcpAgentToolSourceAdapter(() => client);
    expect(() => adapter.assertSource?.({ kind: 'mcp', connectionId: 'missing' })).toThrow(
      /MCP connection profile not found/
    );
  });

  it('namespaces tools by saved profile so independent servers cannot collide', async () => {
    useMcpStore.setState((state) => ({
      connections: {
        ...state.connections,
        second: { ...state.connections.profile!, id: 'second' },
      },
    }));
    client.connect.mockResolvedValue({ ok: true });
    client.disconnect.mockResolvedValue(undefined);
    client.discoverCapabilities.mockResolvedValue({
      tools: [{ name: 'search', description: 'Search.', inputSchema: { type: 'object' } }],
    });
    const adapter = createMcpAgentToolSourceAdapter(() => client);

    const [first] = await adapter.resolve({ kind: 'mcp', connectionId: 'profile' });
    const [second] = await adapter.resolve({ kind: 'mcp', connectionId: 'second' });

    expect(first?.definition.name).toBe('mcp_profile_search');
    expect(second?.definition.name).toBe('mcp_second_search');
  });

  it('cancels MCP capability discovery when the agent run is aborted', async () => {
    client.connect.mockResolvedValue({ ok: true });
    client.disconnect.mockResolvedValue(undefined);
    client.discoverCapabilities.mockImplementation(() => new Promise(() => {}));
    const adapter = createMcpAgentToolSourceAdapter(() => client);
    const controller = new AbortController();
    const pending = adapter.resolve({ kind: 'mcp', connectionId: 'profile' }, controller.signal);

    controller.abort();
    await expect(pending).rejects.toThrow(/abort/i);
    expect(client.disconnect).toHaveBeenCalled();
  });

  it('closes a late MCP connection after cancellation wins the connect race', async () => {
    let resolveConnect!: (value: { ok: true }) => void;
    client.connect.mockImplementation(
      () => new Promise<{ ok: true }>((resolve) => (resolveConnect = resolve))
    );
    client.disconnect.mockResolvedValue(undefined);
    const adapter = createMcpAgentToolSourceAdapter(() => client);
    const controller = new AbortController();
    const pending = adapter.resolve({ kind: 'mcp', connectionId: 'profile' }, controller.signal);

    controller.abort();
    await expect(pending).rejects.toThrow(/abort/i);
    resolveConnect({ ok: true });
    await vi.waitFor(() => expect(client.disconnect).toHaveBeenCalledTimes(3));
  });

  it('fails closed for connection and discovery errors', async () => {
    const adapter = createMcpAgentToolSourceAdapter(() => client);
    client.connect.mockResolvedValueOnce({ ok: false, error: 'offline' });
    client.disconnect.mockResolvedValue(undefined);
    await expect(adapter.resolve({ kind: 'mcp', connectionId: 'profile' })).rejects.toThrow(
      'MCP connection failed: offline'
    );

    client.connect.mockResolvedValueOnce({ ok: true });
    client.discoverCapabilities.mockResolvedValueOnce({ error: 'forbidden' });
    await expect(adapter.resolve({ kind: 'mcp', connectionId: 'profile' })).rejects.toThrow(
      'MCP discovery failed: forbidden'
    );
  });

  it('falls back to JSON output and rejects failed MCP calls', async () => {
    client.connect.mockResolvedValue({ ok: true });
    client.disconnect.mockResolvedValue(undefined);
    client.discoverCapabilities.mockResolvedValue({ tools: [{ name: 'inspect' }] });
    const adapter = createMcpAgentToolSourceAdapter(() => client);
    const [tool] = await adapter.resolve({ kind: 'mcp', connectionId: 'profile' });

    client.callTool.mockResolvedValueOnce({ ok: true, result: { raw: true } });
    await expect(tool!.execute({}, { signal: new AbortController().signal })).resolves.toEqual([
      { type: 'json', value: { raw: true } },
    ]);
    client.callTool.mockResolvedValueOnce({ ok: false, error: 'denied' });
    await expect(tool!.execute({}, { signal: new AbortController().signal })).rejects.toThrow(
      'MCP tool inspect failed: denied'
    );

    client.callTool.mockResolvedValueOnce({ ok: true, result: { content: [{ type: 'unknown' }] } });
    await expect(tool!.execute({}, { signal: new AbortController().signal })).resolves.toEqual([
      { type: 'json', value: { content: [{ type: 'unknown' }] } },
    ]);
  });

  it('rejects non-MCP sources before attempting a client connection', () => {
    const adapter = createMcpAgentToolSourceAdapter(() => client);
    expect(() => adapter.assertSource?.({ kind: 'fixture', fixtureId: 'fixture' })).toThrow(
      'MCP adapter cannot resolve fixture tools'
    );
  });

  it('refuses a stdio profile with no launch command, without spawning a client', async () => {
    useMcpStore.setState((state) => ({
      connections: {
        ...state.connections,
        local: { ...state.connections.profile!, id: 'local', url: '', transport: 'stdio' },
      },
    }));
    const factory = vi.fn(() => client);
    const adapter = createMcpAgentToolSourceAdapter(factory);
    await expect(adapter.resolve({ kind: 'mcp', connectionId: 'local' })).rejects.toThrow(
      /has no launch command/
    );
    expect(factory).not.toHaveBeenCalled();
  });

  it('launches a stdio server from its MCP request, for the user to approve', async () => {
    useMcpStore.setState((state) => ({
      connections: {
        ...state.connections,
        local: { ...state.connections.profile!, id: 'local', url: '', transport: 'stdio' },
      },
    }));
    const previousTabs = useRequestStore.getState().tabs;
    useRequestStore.setState({
      tabs: [
        {
          id: 'tab',
          request: {
            id: 'local',
            name: 'Local MCP',
            type: 'mcp',
            url: '',
            transport: 'stdio',
            stdio: { command: 'npx', args: ['-y', 'server', ' '] },
            headers: [],
            auth: { type: 'none' },
          },
        } as unknown as ReturnType<typeof useRequestStore.getState>['tabs'][number],
      ],
    });
    try {
      client.connect.mockResolvedValue({ ok: true });
      client.discoverCapabilities.mockResolvedValue({ tools: [] });
      client.disconnect.mockResolvedValue(undefined);
      const factory = vi.fn(() => client);
      const adapter = createMcpAgentToolSourceAdapter(factory);
      await adapter.resolve({ kind: 'mcp', connectionId: 'local', allowedTools: [] });
      expect(factory).toHaveBeenCalledWith(
        expect.objectContaining({
          transport: 'stdio',
          stdio: { command: 'npx', args: ['-y', 'server'] },
        })
      );
    } finally {
      useRequestStore.setState({ tabs: previousTabs });
    }
  });

  it('carries MCP safety annotations through so destructive tools stay destructive', async () => {
    client.connect.mockResolvedValue({ ok: true });
    client.disconnect.mockResolvedValue(undefined);
    client.discoverCapabilities.mockResolvedValue({
      tools: [
        {
          name: 'drop_table',
          inputSchema: { type: 'object' },
          annotations: { destructiveHint: true },
        },
        {
          name: 'fetch_url',
          inputSchema: { type: 'object' },
          annotations: { openWorldHint: true, readOnlyHint: true },
        },
        {
          name: 'send_message',
          inputSchema: { type: 'object' },
          annotations: { openWorldHint: true, readOnlyHint: false },
        },
        { name: 'plain', inputSchema: { type: 'object' } },
      ],
    });
    const adapter = createMcpAgentToolSourceAdapter(() => client);
    const tools = await adapter.resolve({ kind: 'mcp', connectionId: 'profile' });
    expect(tools.map((tool) => tool.permissionClass)).toEqual([
      'destructive',
      'network',
      'mutation',
      'mutation',
    ]);
  });

  it('caps namespaced tool names at 64 characters using the CLI naming rule', async () => {
    const longId = `conn-${'x'.repeat(60)}`;
    useMcpStore.setState((state) => ({
      connections: {
        ...state.connections,
        [longId]: { ...state.connections.profile!, id: longId },
      },
    }));
    client.connect.mockResolvedValue({ ok: true });
    client.disconnect.mockResolvedValue(undefined);
    const remoteName = `very.long/tool name ${'y'.repeat(40)}`;
    client.discoverCapabilities.mockResolvedValue({
      tools: [{ name: remoteName, inputSchema: { type: 'object' } }],
    });
    const adapter = createMcpAgentToolSourceAdapter(() => client);
    const [tool] = await adapter.resolve({ kind: 'mcp', connectionId: longId });
    const expected = `mcp_${longId}_${remoteName}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    expect(tool?.definition.name).toBe(expected);
    expect(tool?.definition.name.length).toBeLessThanOrEqual(64);
  });

  it('rejects non-MCP sources during resolution too', async () => {
    const adapter = createMcpAgentToolSourceAdapter(() => client);
    await expect(adapter.resolve({ kind: 'fixture', fixtureId: 'fixture' })).rejects.toThrow(
      'MCP adapter cannot resolve fixture tools'
    );
  });

  it('finds a stdio launch in a nested saved collection request', () => {
    const previousCollections = useCollectionStore.getState().collections;
    const previousTabs = useRequestStore.getState().tabs;
    try {
      useRequestStore.setState({
        tabs: [{ id: 't', request: { id: 'other', type: 'mcp' } }] as never,
      });
      useCollectionStore.setState({
        collections: [
          {
            id: 'c',
            items: [
              { id: 'i0', request: { id: 'http-1', type: 'http' } },
              {
                id: 'folder',
                items: [
                  {
                    id: 'i1',
                    request: { id: 'saved', type: 'mcp', stdio: { command: 'node', args: [] } },
                  },
                ],
              },
            ],
          },
          { id: 'empty' },
        ] as never,
      });
      expect(stdioConfigForConnection('saved')).toEqual({ command: 'node', args: [] });
      expect(stdioConfigForConnection('missing')).toBeUndefined();
    } finally {
      useCollectionStore.setState({ collections: previousCollections });
      useRequestStore.setState({ tabs: previousTabs });
    }
  });
});
