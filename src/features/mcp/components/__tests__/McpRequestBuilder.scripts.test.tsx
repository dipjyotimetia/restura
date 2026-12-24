import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpServerCapabilities, McpToolDescriptor } from '@/types';

const clientMocks = vi.hoisted(() => ({
  instances: [] as Array<{ callTool: ReturnType<typeof vi.fn> }>,
}));

vi.mock('@/features/mcp/lib/mcpClient', () => ({
  McpClient: class {
    connect = vi.fn(() => Promise.resolve({ ok: true as const }));
    disconnect = vi.fn(() => Promise.resolve());
    release = vi.fn();
    discoverCapabilities = vi.fn(
      (): Promise<McpServerCapabilities> =>
        Promise.resolve({ tools: [{ name: 'echo' }], resources: [], prompts: [] })
    );
    callTool = vi.fn(() =>
      Promise.resolve({
        ok: true,
        result: { content: [{ type: 'text', text: 'hi' }] },
        durationMs: 3,
      })
    );
    readResource = vi.fn();
    getPrompt = vi.fn();
    constructor() {
      clientMocks.instances.push(this);
    }
  },
}));

vi.mock('@/features/mcp/components/McpConnectionPanel', () => ({
  McpConnectionPanel: ({
    onConnect,
    onToggleCatalog,
  }: {
    onConnect: () => Promise<void>;
    onToggleCatalog: () => void;
  }) => (
    <div>
      <button type="button" onClick={() => void onConnect()}>
        Connect
      </button>
      <button type="button" onClick={onToggleCatalog}>
        Browse tools
      </button>
    </div>
  ),
}));

vi.mock('@/features/mcp/components/McpDiscoveryPanel', () => ({
  McpDiscoveryPanel: ({
    tools,
    onToolSelect,
  }: {
    tools: McpToolDescriptor[];
    onToolSelect: (name: string) => void;
  }) => (
    <button type="button" onClick={() => tools[0] && onToolSelect(tools[0].name)}>
      Choose first tool
    </button>
  ),
}));

vi.mock('@/features/mcp/components/McpInvokeForm', () => ({
  McpInvokeForm: ({
    tool,
    onCall,
  }: {
    tool: McpToolDescriptor | null;
    onCall: (tool: McpToolDescriptor, args: Record<string, unknown>, signal: AbortSignal) => void;
  }) => (
    <button
      type="button"
      disabled={!tool}
      onClick={() => tool && void onCall(tool, { text: 'hi' }, new AbortController().signal)}
    >
      Invoke current tool
    </button>
  ),
}));

import McpRequestBuilder from '@/features/mcp/components/McpRequestBuilder';
import { mcpProtocol } from '@/features/mcp/protocol';
import { useMcpStore } from '@/features/mcp/store/useMcpStore';
import { protocolRegistry } from '@/features/registry/registry';
import { useRequestStore } from '@/store/useRequestStore';

beforeAll(() => {
  if (!protocolRegistry.get('mcp')) protocolRegistry.register(mcpProtocol);
});

function activeRequest() {
  const s = useRequestStore.getState();
  return s.tabs.find((t) => t.id === s.activeTabId);
}

async function connectAndCall() {
  render(<McpRequestBuilder />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  await waitFor(() => {
    expect(Object.values(useMcpStore.getState().connections)[0]?.status).toBe('connected');
  });
  fireEvent.click(screen.getByRole('button', { name: 'Browse tools' }));
  fireEvent.click(screen.getByRole('button', { name: 'Choose first tool' }));
  fireEvent.click(screen.getByRole('button', { name: 'Invoke current tool' }));
}

describe('McpRequestBuilder scripts (#899)', () => {
  beforeEach(() => {
    clientMocks.instances.length = 0;
    useMcpStore.setState({ connections: {}, activeConnectionId: null, connectionByTabId: {} });
    useRequestStore.setState({ tabs: [], activeTabId: null, isLoading: false });
    const tabId = useRequestStore.getState().createNewRequest('mcp');
    useRequestStore.getState().updateRequestForTab(tabId, { url: 'https://mcp.example/mcp' });
  });

  it('runs the test script around a tool call over the live session and shows its results', async () => {
    const tabId = useRequestStore.getState().activeTabId!;
    useRequestStore.getState().updateRequestForTab(tabId, {
      testScript:
        "rs.test('says hi', () => rs.expect(rs.response.json().result.content[0].text).to.equal('hi'));",
    });
    await connectAndCall();

    await waitFor(() => {
      expect(activeRequest()?.scriptResult?.test?.tests).toEqual([
        expect.objectContaining({ name: 'says hi', passed: true }),
      ]);
    });
    // One call, made over the tab's own session with the arguments it resolved.
    expect(clientMocks.instances).toHaveLength(1);
    expect(clientMocks.instances[0]!.callTool).toHaveBeenCalledWith(
      'echo',
      { text: 'hi' },
      expect.any(AbortSignal)
    );
    // The call is still logged as usual.
    await waitFor(() => {
      expect(Object.values(useMcpStore.getState().connections)[0]?.log).toHaveLength(1);
    });
    // The drawer's badge reports the run.
    fireEvent.click(await screen.findByRole('button', { name: /1\/1 passed/ }));
    expect(screen.getByText('says hi')).toBeInTheDocument();
  });

  it('calls the tool directly, with no script result, when the request has no scripts', async () => {
    await connectAndCall();
    await waitFor(() => {
      expect(clientMocks.instances[0]!.callTool).toHaveBeenCalledTimes(1);
      expect(Object.values(useMcpStore.getState().connections)[0]?.log).toHaveLength(1);
    });
    expect(activeRequest()?.scriptResult ?? null).toBeNull();
  });

  it('edits the scripts on the tab request from the drawer', async () => {
    render(<McpRequestBuilder />);
    fireEvent.click(screen.getByRole('button', { name: 'Scripts' }));
    fireEvent.click(screen.getByRole('button', { name: /Insert template/ }));
    expect(activeRequest()?.request).toMatchObject({ preRequestScript: expect.any(String) });
    expect((activeRequest()?.request as { preRequestScript?: string }).preRequestScript).not.toBe(
      ''
    );
  });
});
