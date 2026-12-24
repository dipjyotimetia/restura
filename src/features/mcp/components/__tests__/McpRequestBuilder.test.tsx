import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpConnection } from '@/features/mcp/store/useMcpStore';
import type { McpRequest, McpServerCapabilities, McpToolDescriptor } from '@/types';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: ((value: T) => void) | undefined;
  const promise = new Promise<T>((promiseResolve) => {
    resolve = promiseResolve;
  });
  return {
    promise,
    resolve: (value) => resolve?.(value),
  };
}

const clientMocks = vi.hoisted(() => ({
  connectResults: [] as Array<Promise<{ ok: true } | { ok: false; error: string }>>,
  discoveryResults: [] as Array<Promise<McpServerCapabilities | { error: string }>>,
  instances: [] as Array<{
    connectionId: string;
    options: { url?: string; headers?: Record<string, string>; auth?: unknown };
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    discoverCapabilities: ReturnType<typeof vi.fn>;
    callTool: ReturnType<typeof vi.fn>;
    readResource: ReturnType<typeof vi.fn>;
    getPrompt: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock('@/features/mcp/lib/mcpClient', () => ({
  McpClient: class {
    connectionId: string;
    options: { connectionId: string; headers?: Record<string, string>; auth?: unknown };
    connect = vi.fn(
      () => clientMocks.connectResults.shift() ?? Promise.resolve({ ok: true as const })
    );
    disconnect = vi.fn(() => Promise.resolve());
    discoverCapabilities = vi.fn(
      () =>
        clientMocks.discoveryResults.shift() ??
        Promise.resolve({ tools: [], resources: [], prompts: [] })
    );
    callTool = vi.fn(() => Promise.resolve({ ok: true, result: {}, durationMs: 1 }));
    readResource = vi.fn(() => Promise.resolve({ ok: true, result: {}, durationMs: 1 }));
    getPrompt = vi.fn(() => Promise.resolve({ ok: true, result: {}, durationMs: 1 }));

    constructor(options: {
      connectionId: string;
      headers?: Record<string, string>;
      auth?: unknown;
    }) {
      this.connectionId = options.connectionId;
      this.options = options;
      clientMocks.instances.push(this);
    }
  },
}));

vi.mock('@/features/mcp/components/McpConnectionPanel', () => ({
  McpConnectionPanel: ({
    connection,
    onConnect,
    onDisconnect,
    onRefresh,
    onToggleCatalog,
    onUrlChange,
    onTransportChange,
    onHeadersChange,
  }: {
    connection: McpConnection;
    onConnect: () => Promise<void>;
    onDisconnect: () => Promise<void>;
    onRefresh: () => Promise<void>;
    onToggleCatalog: () => void;
    onUrlChange: (value: string) => void;
    onTransportChange: (value: McpConnection['transport']) => void;
    onHeadersChange: (headers: McpConnection['headers']) => void;
  }) => (
    <div>
      <span>{`${connection.id}:${connection.status}`}</span>
      <button type="button" onClick={() => void onConnect()}>
        Connect
      </button>
      <button type="button" onClick={() => void onRefresh()}>
        Refresh
      </button>
      <button type="button" onClick={() => void onDisconnect()}>
        Disconnect
      </button>
      <button type="button" onClick={onToggleCatalog}>
        Browse tools
      </button>
      <button type="button" onClick={() => onUrlChange('https://changed.example/mcp')}>
        Change URL
      </button>
      <button type="button" onClick={() => onTransportChange('http-sse')}>
        Change transport
      </button>
      <button
        type="button"
        onClick={() =>
          onHeadersChange([{ id: 'header-1', key: 'x-token', value: 't', enabled: true }])
        }
      >
        Set headers
      </button>
    </div>
  ),
}));

vi.mock('@/features/mcp/components/McpDiscoveryPanel', () => ({
  McpDiscoveryPanel: ({
    tools,
    onToolSelect,
    prompts,
    onPromptSelect,
    onReadResource,
    onClearLog,
    onHide,
    onTabChange,
  }: {
    tools: McpToolDescriptor[];
    onToolSelect: (name: string) => void;
    prompts: Array<{ name: string }>;
    onPromptSelect: (name: string) => void;
    onReadResource: (uri: string) => Promise<void>;
    onClearLog: () => void;
    onHide: () => void;
    onTabChange: (tab: 'tools' | 'resources' | 'prompts' | 'log') => void;
  }) => (
    <div>
      <button
        type="button"
        disabled={!tools[0]}
        onClick={() => {
          const tool = tools[0];
          if (tool) onToolSelect(tool.name);
        }}
      >
        Choose first tool
      </button>
      <button
        type="button"
        disabled={!prompts[0]}
        onClick={() => prompts[0] && onPromptSelect(prompts[0].name)}
      >
        Choose first prompt
      </button>
      <button type="button" onClick={() => void onReadResource('resource://first')}>
        Read resource
      </button>
      <button
        type="button"
        onClick={() => void onReadResource('resource://{{folderVar}}/{{missing}}')}
      >
        Read templated resource
      </button>
      <button type="button" onClick={onClearLog}>
        Clear log
      </button>
      <button type="button" onClick={onHide}>
        Hide catalog
      </button>
      <button type="button" onClick={() => onTabChange('prompts')}>
        Show prompts
      </button>
    </div>
  ),
}));

vi.mock('@/features/mcp/components/McpInvokeForm', () => ({
  McpInvokeForm: ({
    tool,
    onCall,
    prompt,
    onGet,
  }: {
    tool: McpToolDescriptor | null;
    onCall: (
      tool: McpToolDescriptor,
      args: Record<string, unknown>,
      signal: AbortSignal,
      meta?: { display: Record<string, unknown>; unresolved: string[] }
    ) => Promise<void>;
    prompt: { name: string } | null;
    onGet: (
      prompt: { name: string },
      args: Record<string, unknown>,
      signal: AbortSignal
    ) => Promise<void>;
  }) => (
    <div>
      <button
        type="button"
        disabled={!tool}
        onClick={() => {
          if (tool) void onCall(tool, {}, new AbortController().signal);
        }}
      >
        Invoke current tool
      </button>
      <button
        type="button"
        disabled={!tool}
        onClick={() => {
          if (tool)
            void onCall(tool, { token: 's3cr3t' }, new AbortController().signal, {
              display: { token: '••••••' },
              unresolved: ['missing'],
            });
        }}
      >
        Invoke with resolved arguments
      </button>
      <button
        type="button"
        disabled={!prompt}
        onClick={() => prompt && void onGet(prompt, {}, new AbortController().signal)}
      >
        Get current prompt
      </button>
    </div>
  ),
}));

import AriaLiveAnnouncerProvider from '@/components/shared/AriaLiveAnnouncer';
import McpRequestBuilder from '@/features/mcp/components/McpRequestBuilder';
import { useMcpStore } from '@/features/mcp/store/useMcpStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useRequestStore } from '@/store/useRequestStore';

const FIRST_CAPABILITIES: McpServerCapabilities = {
  tools: [{ name: 'first-tool' }],
  resources: [{ uri: 'resource://first', name: 'First resource' }],
  prompts: [{ name: 'first-prompt' }],
};

function connection(id: string): McpConnection {
  return {
    id,
    url: `https://${id}.example.com/mcp`,
    transport: 'streamable-http',
    headers: [],
    status: 'disconnected',
    capabilities: null,
    log: [],
    createdAt: 1,
  };
}

describe('McpRequestBuilder client ownership', () => {
  let secondTab = '';
  const openSecondTab = () => act(() => useRequestStore.setState({ activeTabId: secondTab }));

  beforeEach(() => {
    clientMocks.connectResults.length = 0;
    clientMocks.discoveryResults.length = 0;
    clientMocks.instances.length = 0;
    useMcpStore.setState({
      connections: {
        first: connection('first'),
        second: connection('second'),
      },
      activeConnectionId: 'first',
      connectionByTabId: {},
    });
    useRequestStore.setState({ tabs: [], activeTabId: null, isLoading: false });
    secondTab = useRequestStore.getState().createNewRequest('mcp');
    const tabId = useRequestStore.getState().createNewRequest('mcp');
    useRequestStore.getState().updateRequestForTab(tabId, { url: 'https://first.example.com/mcp' });
    useMcpStore.setState({ connectionByTabId: { [tabId]: 'first', [secondTab]: 'second' } });
  });

  it('disconnects a pending client on switch and ignores its late connect completion', async () => {
    const lateConnect = deferred<{ ok: true }>();
    clientMocks.connectResults.push(lateConnect.promise);
    render(<McpRequestBuilder />);

    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => {
      expect(clientMocks.instances[0]?.connect).toHaveBeenCalledTimes(1);
      expect(useMcpStore.getState().connections.first?.status).toBe('connecting');
    });

    openSecondTab();

    expect(useMcpStore.getState().connections.first).toMatchObject({
      status: 'disconnected',
      capabilities: null,
    });
    expect(clientMocks.instances[0]?.disconnect).toHaveBeenCalledTimes(1);

    await act(async () => {
      lateConnect.resolve({ ok: true });
      await lateConnect.promise;
    });

    expect(useMcpStore.getState().connections.first).toMatchObject({
      status: 'disconnected',
      capabilities: null,
    });
    expect(clientMocks.instances[0]?.discoverCapabilities).not.toHaveBeenCalled();
  });

  it('does not offer unsaved roots of one connection for saving on another', () => {
    vi.stubGlobal('electron', { isElectron: true });
    try {
      render(<McpRequestBuilder />);
      fireEvent.click(screen.getByRole('button', { name: 'Roots' }));
      fireEvent.click(screen.getByRole('button', { name: 'Add root' }));
      expect(screen.getByLabelText('Root 1 URI')).toBeInTheDocument();

      openSecondTab();
      const roots = screen.getByRole('button', { name: 'Roots' });
      if (roots.getAttribute('aria-expanded') === 'false') fireEvent.click(roots);
      expect(screen.queryByLabelText('Root 1 URI')).toBeNull();
      expect(screen.getByRole('button', { name: 'Save roots' })).toBeDisabled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('requires the remounted connection to reconnect before invoking with a current client', async () => {
    clientMocks.discoveryResults.push(
      Promise.resolve(FIRST_CAPABILITIES),
      Promise.resolve(FIRST_CAPABILITIES)
    );
    const firstRender = render(<McpRequestBuilder />);

    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => {
      expect(useMcpStore.getState().connections.first?.status).toBe('connected');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Browse tools' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose first tool' }));
    expect(screen.getByRole('button', { name: 'Invoke current tool' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Invoke current tool' }));
    await waitFor(() => {
      expect(clientMocks.instances[0]?.callTool).toHaveBeenCalledTimes(1);
      expect(useMcpStore.getState().connections.first?.log).toHaveLength(1);
    });

    firstRender.unmount();

    expect(useMcpStore.getState().connections.first).toMatchObject({
      status: 'disconnected',
      capabilities: null,
    });
    expect(clientMocks.instances[0]?.disconnect).toHaveBeenCalledTimes(1);

    render(<McpRequestBuilder />);
    fireEvent.click(screen.getByRole('button', { name: 'Browse tools' }));
    expect(screen.getByRole('button', { name: 'Choose first tool' })).toBeDisabled();
    const invoke = screen.getByRole('button', { name: 'Invoke current tool' });
    expect(invoke).toBeDisabled();
    fireEvent.click(invoke);
    expect(clientMocks.instances[0]?.callTool).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => {
      expect(useMcpStore.getState().connections.first?.status).toBe('connected');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Choose first tool' }));
    expect(screen.getByRole('button', { name: 'Invoke current tool' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Invoke current tool' }));

    await waitFor(() => {
      expect(clientMocks.instances[0]?.callTool).toHaveBeenCalledTimes(1);
      expect(clientMocks.instances[1]?.connectionId).toBe('first');
      expect(clientMocks.instances[1]?.callTool).toHaveBeenCalledTimes(1);
      expect(useMcpStore.getState().connections.first?.log).toHaveLength(1);
    });
  });

  it('records connect/discovery failures and does not refresh without a live session', async () => {
    clientMocks.connectResults.push(Promise.resolve({ ok: false, error: 'connection refused' }));
    render(<McpRequestBuilder />);

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(clientMocks.instances).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => {
      expect(useMcpStore.getState().connections.first).toMatchObject({
        status: 'error',
        lastError: 'connection refused',
      });
    });

    clientMocks.discoveryResults.push(Promise.resolve({ error: 'capability discovery failed' }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => {
      expect(useMcpStore.getState().connections.first).toMatchObject({
        status: 'error',
        lastError: 'capability discovery failed',
      });
    });
  });

  it('closes the opened session when discovery (connect or refresh) fails', async () => {
    clientMocks.discoveryResults.push(Promise.resolve({ error: 'capability discovery failed' }));
    render(<McpRequestBuilder />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(useMcpStore.getState().connections.first).toMatchObject({
        status: 'error',
        lastError: 'capability discovery failed',
      })
    );
    // The handshake succeeded, so main / the proxy holds a session: it must be closed.
    expect(clientMocks.instances[0]?.disconnect).toHaveBeenCalledTimes(1);

    clientMocks.discoveryResults.push(
      Promise.resolve(FIRST_CAPABILITIES),
      Promise.resolve({ error: 'refresh failed' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(useMcpStore.getState().connections.first?.status).toBe('connected'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(useMcpStore.getState().connections.first).toMatchObject({
        status: 'error',
        lastError: 'refresh failed',
      })
    );
    expect(clientMocks.instances[1]?.disconnect).toHaveBeenCalledTimes(1);
  });

  it('refreshes a current session and sends tools, prompts, and resources to its log', async () => {
    clientMocks.discoveryResults.push(
      Promise.resolve(FIRST_CAPABILITIES),
      Promise.resolve(FIRST_CAPABILITIES)
    );
    render(<McpRequestBuilder />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(useMcpStore.getState().connections.first?.status).toBe('connected'));

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(clientMocks.instances[0]?.discoverCapabilities).toHaveBeenCalledTimes(2)
    );

    fireEvent.click(screen.getByRole('button', { name: 'Browse tools' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose first tool' }));
    fireEvent.click(screen.getByRole('button', { name: 'Invoke current tool' }));
    // A request holds ONE operation: choosing a prompt replaces the tool.
    fireEvent.click(screen.getByRole('button', { name: 'Choose first prompt' }));
    expect(screen.getByRole('button', { name: 'Invoke current tool' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Get current prompt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Read resource' }));
    await waitFor(() => expect(useMcpStore.getState().connections.first?.log).toHaveLength(3));
    expect(clientMocks.instances[0]?.callTool).toHaveBeenCalledWith(
      'first-tool',
      {},
      expect.any(AbortSignal)
    );
    expect(clientMocks.instances[0]?.getPrompt).toHaveBeenCalledWith(
      'first-prompt',
      {},
      expect.any(AbortSignal)
    );
    expect(clientMocks.instances[0]?.readResource).toHaveBeenCalledWith('resource://first');

    fireEvent.click(screen.getByRole('button', { name: 'Clear log' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide catalog' }));
    expect(useMcpStore.getState().connections.first?.log).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Choose first tool' })).toBeNull();
  });

  it('announces tool-call results to screen readers', async () => {
    clientMocks.discoveryResults.push(Promise.resolve(FIRST_CAPABILITIES));
    render(
      <AriaLiveAnnouncerProvider>
        <McpRequestBuilder />
      </AriaLiveAnnouncerProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => {
      expect(useMcpStore.getState().connections.first?.status).toBe('connected');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Browse tools' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose first tool' }));
    fireEvent.click(screen.getByRole('button', { name: 'Invoke current tool' }));

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Tool first-tool finished in 1 ms')
    );

    clientMocks.instances[0]?.callTool.mockResolvedValueOnce({
      ok: false,
      error: 'boom',
      durationMs: 2,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Invoke current tool' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Error: Tool first-tool failed: boom')
    );
  });

  it('updates connection settings through the panel callbacks before connecting', () => {
    render(<McpRequestBuilder />);
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Change URL' }));
      fireEvent.click(screen.getByRole('button', { name: 'Change transport' }));
      fireEvent.click(screen.getByRole('button', { name: 'Set headers' }));
    });

    const edited = {
      url: 'https://changed.example/mcp',
      transport: 'http-sse',
      headers: [{ id: 'header-1', key: 'x-token', value: 't' }],
    };
    // The tab's request is the source of truth (what Save to Collection stores)…
    expect(useRequestStore.getState().getActiveTab()?.request).toMatchObject(edited);
    // …mirrored one-way onto the connection profile AI Lab reads.
    expect(useMcpStore.getState().connections.first).toMatchObject(edited);
  });
});

describe('McpRequestBuilder connect-time auth (#896)', () => {
  beforeEach(() => {
    clientMocks.connectResults.length = 0;
    clientMocks.discoveryResults.length = 0;
    clientMocks.instances.length = 0;
    useMcpStore.setState({
      connections: { first: connection('first') },
      activeConnectionId: 'first',
      connectionByTabId: {},
    });
    useRequestStore.setState({ tabs: [], activeTabId: null, isLoading: false });
  });

  function openMcpTab(auth: import('@/types').AuthConfig) {
    const tabId = useRequestStore.getState().createNewRequest('mcp');
    useRequestStore
      .getState()
      .updateRequestForTab(tabId, { url: 'https://first.example.com/mcp', auth });
  }

  it('applies inline bearer auth as a header on web', async () => {
    openMcpTab({ type: 'bearer', bearer: { token: { kind: 'inline', value: 'tok' } } });
    render(<McpRequestBuilder />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(clientMocks.instances[0]?.connect).toHaveBeenCalled());
    expect(clientMocks.instances[0]?.options.headers).toEqual({ Authorization: 'Bearer tok' });
    expect(clientMocks.instances[0]?.options.auth).toBeUndefined();
  });

  it('fails closed without creating a client when the credential is empty', async () => {
    openMcpTab({ type: 'bearer', bearer: { token: '' } });
    render(<McpRequestBuilder />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(useMcpStore.getState().connections.first?.status).toBe('error'));
    expect(useMcpStore.getState().connections.first?.lastError).toMatch(/credential is empty/);
    expect(clientMocks.instances).toHaveLength(0);
  });
});

describe('McpRequestBuilder connect scope', () => {
  beforeEach(() => {
    clientMocks.connectResults.length = 0;
    clientMocks.discoveryResults.length = 0;
    clientMocks.instances.length = 0;
    useMcpStore.setState({
      connections: { first: connection('first') },
      activeConnectionId: 'first',
      connectionByTabId: {},
    });
    useRequestStore.setState({ tabs: [], activeTabId: null, isLoading: false });
    useCollectionStore.setState({ collections: [] });
  });

  function openScopedTab() {
    const tabId = useRequestStore.getState().createNewRequest('mcp');
    useRequestStore.getState().updateRequestForTab(tabId, {
      url: 'https://{{host}}/mcp',
      headers: [{ id: 'h', key: 'X-Folder', value: '{{folderVar}}', enabled: true }],
    });
    const request = useRequestStore.getState().getActiveTab()?.request as McpRequest;
    useCollectionStore.setState({
      collections: [
        {
          id: 'c1',
          name: 'Col',
          variables: [{ id: 'cv', key: 'host', value: 'col.example.com', enabled: true }],
          items: [
            {
              id: 'f1',
              name: 'F',
              type: 'folder',
              variables: [{ id: 'fv', key: 'folderVar', value: 'from-folder', enabled: true }],
              items: [{ id: request.id, name: 'M', type: 'request', request }],
            },
          ],
        },
      ],
    });
    useRequestStore.getState().linkTabToSavedRequest(tabId, request.id);
  }

  it('resolves collection and folder variables in the url and headers', async () => {
    openScopedTab();
    render(<McpRequestBuilder />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(clientMocks.instances[0]?.connect).toHaveBeenCalled());
    expect(clientMocks.instances[0]?.options).toMatchObject({
      url: 'https://col.example.com/mcp',
      headers: { 'X-Folder': 'from-folder' },
    });
  });

  it('refuses to connect when a variable cannot be resolved', async () => {
    openScopedTab();
    const original = useEnvironmentStore.getState().resolveVariables;
    useEnvironmentStore.setState({
      resolveVariables: () => {
        throw new Error('boom');
      },
    });
    try {
      render(<McpRequestBuilder />);
      fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
      await waitFor(() => expect(useMcpStore.getState().connections.first?.status).toBe('error'));
    } finally {
      useEnvironmentStore.setState({ resolveVariables: original });
    }
    expect(useMcpStore.getState().connections.first?.lastError).toMatch(/boom/);
    expect(clientMocks.instances).toHaveLength(0);
  });

  it('resolves {{var}} in a resource URI at read time and flags unresolved tokens (#890)', async () => {
    openScopedTab();
    clientMocks.discoveryResults.push(Promise.resolve(FIRST_CAPABILITIES));
    render(<McpRequestBuilder />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(useMcpStore.getState().connections.first?.status).toBe('connected'));
    fireEvent.click(screen.getByRole('button', { name: 'Browse tools' }));
    fireEvent.click(screen.getByRole('button', { name: 'Read templated resource' }));
    await waitFor(() => expect(useMcpStore.getState().connections.first?.log).toHaveLength(1));
    expect(clientMocks.instances[0]?.readResource).toHaveBeenCalledWith(
      'resource://from-folder/{{missing}}'
    );
    const [entry] = useMcpStore.getState().connections.first?.log ?? [];
    expect(entry?.params).toEqual({ uri: 'resource://from-folder/{{missing}}' });
    expect(entry?.warning).toBe('Unresolved variables sent literally: {{missing}}');
    // The saved operation keeps the template.
    const request = useRequestStore.getState().getActiveTab()?.request as McpRequest;
    expect(request.defaultParams).toContain('{{folderVar}}');
  });

  it('sends resolved tool arguments but logs the masked copy (#890)', async () => {
    openScopedTab();
    clientMocks.discoveryResults.push(Promise.resolve(FIRST_CAPABILITIES));
    render(<McpRequestBuilder />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(useMcpStore.getState().connections.first?.status).toBe('connected'));
    fireEvent.click(screen.getByRole('button', { name: 'Browse tools' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose first tool' }));
    fireEvent.click(screen.getByRole('button', { name: 'Invoke with resolved arguments' }));
    await waitFor(() => expect(useMcpStore.getState().connections.first?.log).toHaveLength(1));
    expect(clientMocks.instances[0]?.callTool).toHaveBeenCalledWith(
      'first-tool',
      { token: 's3cr3t' },
      expect.any(AbortSignal)
    );
    const [entry] = useMcpStore.getState().connections.first?.log ?? [];
    expect(entry?.params).toEqual({ token: '••••••' });
    expect(entry?.warning).toBe('Unresolved variables sent literally: {{missing}}');
  });
});
