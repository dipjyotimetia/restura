import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/shared/CodeEditor', () => ({
  default: ({ value }: { value: string }) => <pre data-testid="editor">{value}</pre>,
}));

import McpRequestBuilder from '@/features/mcp/components/McpRequestBuilder';
import McpResultPanel from '@/features/mcp/components/McpResultPanel';
import { mcpProtocolMeta } from '@/features/mcp/protocolMeta';
import { useMcpNotificationStore } from '@/features/mcp/store/useMcpNotificationStore';
import { useMcpStore } from '@/features/mcp/store/useMcpStore';
import { useRequestStore } from '@/store/useRequestStore';
import type { McpRequest } from '@/types';
import { installFakeMcpBridge } from '../../../../../tests/helpers/fakeMcpBridge';

let bridge: ReturnType<typeof installFakeMcpBridge>;
const store = () => useRequestStore.getState();
const requestOf = (tabId: string) =>
  store().tabs.find((tab) => tab.id === tabId)?.request as McpRequest;

function openTab(url: string): string {
  const tabId = store().createNewRequest('mcp');
  store().updateRequestForTab(tabId, { url });
  return tabId;
}
const show = (tabId: string) => act(() => useRequestStore.setState({ activeTabId: tabId }));

async function saveRoot(uri: string) {
  const options = screen.getByRole('button', { name: /^Options/ });
  if (options.getAttribute('aria-expanded') === 'false') fireEvent.click(options);
  fireEvent.click(screen.getByRole('tab', { name: /^Roots/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Add root' }));
  fireEvent.change(screen.getByLabelText('Root 1 URI'), { target: { value: uri } });
  fireEvent.click(screen.getByRole('button', { name: 'Save roots' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save roots' })).toBeDisabled());
}

/** The roots main was last given for the connection the last connect opened. */
function rootsAtConnect(): unknown {
  const { connectionId } = bridge.mcp.connect.mock.lastCall?.[0] as { connectionId: string };
  return bridge.mcp.setRoots.mock.calls
    .map(([config]) => config as { connectionId: string; roots: unknown })
    .findLast((config) => config.connectionId === connectionId)?.roots;
}

beforeEach(() => {
  bridge = installFakeMcpBridge();
  bridge.mcp.connect.mockResolvedValue({ success: true });
  bridge.mcp.request.mockImplementation(async (config: { method: string }) => ({
    success: true,
    result:
      config.method === 'initialize'
        ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 's' } }
        : config.method === 'tools/list'
          ? { tools: [{ name: 'only-tool', inputSchema: { type: 'object', properties: {} } }] }
          : { content: [{ type: 'text', text: 'answer for the first tab' }] },
  }));
  useMcpStore.setState({ connections: {}, activeConnectionId: null, connectionByTabId: {} });
  useMcpNotificationStore.setState({ entries: {}, subscriptions: {} });
  useRequestStore.setState({ tabs: [], activeTabId: null });
});

afterEach(() => {
  bridge.uninstall();
});

describe('MCP tabs', () => {
  it('keep results, log, events and roots to themselves', async () => {
    const second = openTab('https://two.example/mcp');
    const first = openTab('https://one.example/mcp');
    render(
      <>
        <McpRequestBuilder />
        <McpResultPanel />
      </>
    );
    await saveRoot('file:///home/me/private');
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await screen.findByRole('button', { name: 'Disconnect' });
    expect(rootsAtConnect()).toEqual([{ uri: 'file:///home/me/private' }]);

    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    fireEvent.click(screen.getByRole('button', { name: /only-tool/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));
    expect(await screen.findByText(/answer for the first tab/)).toBeInTheDocument();
    const firstConnection = useMcpStore.getState().connectionByTabId[first] ?? '';
    act(() =>
      useMcpNotificationStore
        .getState()
        .push(firstConnection, { kind: 'other', method: 'x', summary: 'first event' })
    );

    show(second);
    expect(screen.getByText('Call a tool to see the result')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Log/ })).not.toHaveTextContent('1');
    expect(screen.getByRole('tab', { name: /Events/ })).not.toHaveTextContent('1');
    expect(screen.queryByDisplayValue('file:///home/me/private')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await screen.findByRole('button', { name: 'Disconnect' });
    expect(rootsAtConnect()).toEqual([]);

    show(first);
    expect(await screen.findByText(/answer for the first tab/)).toBeInTheDocument();
    expect(requestOf(first).roots).toEqual([{ uri: 'file:///home/me/private' }]);
    expect(requestOf(second).roots).toBeUndefined();
  });

  it('start with an empty tool filter each', async () => {
    const tools = Array.from({ length: 12 }, (_, i) => ({ name: `tool-${i}` }));
    const showWithTools = async (tabId: string) => {
      show(tabId);
      const id = useMcpStore.getState().connectionByTabId[tabId] ?? '';
      await act(async () =>
        useMcpStore.getState().setCapabilities(id, { tools, resources: [], prompts: [] })
      );
    };
    const second = openTab('https://two.example/mcp');
    const first = openTab('https://one.example/mcp');
    render(<McpRequestBuilder />);
    await showWithTools(second);
    await showWithTools(first);
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    const filter = () => screen.getByRole('searchbox', { name: 'Filter tools' });
    fireEvent.change(filter(), { target: { value: 'nothing' } });
    expect(screen.getByText('No tools match.')).toBeInTheDocument();
    await showWithTools(second);
    expect(filter()).toHaveValue('');
    expect(screen.getByText('tool-3')).toBeInTheDocument();
  });

  it('drop their connection when closed', () => {
    const tab = openTab('https://one.example/mcp');
    const id = useMcpStore.getState().ensureConnectionForTab(tab);
    const lifecycle = mcpProtocolMeta.connectionLifecycle;
    expect(lifecycle?.connectionIdForTab(tab)).toBe(id);
    lifecycle?.removeConnectionForTab(tab);
    expect(useMcpStore.getState().connections).toEqual({});
    expect(useMcpStore.getState().connectionByTabId).toEqual({});
  });
});

describe('the one shared connection of older versions', () => {
  const legacy = {
    id: 'shared',
    url: 'https://one.example/mcp',
    transport: 'streamable-http' as const,
    headers: [],
    status: 'disconnected' as const,
    capabilities: null,
    log: [],
    createdAt: 1,
    roots: [{ uri: 'file:///work' }],
  };

  it('goes to the first tab, its roots to the request they were set for', () => {
    useMcpStore.setState({ connections: { shared: legacy }, activeConnectionId: 'shared' });
    const tab = openTab('https://one.example/mcp');
    render(<McpRequestBuilder />);
    expect(useMcpStore.getState().connectionByTabId).toEqual({ [tab]: 'shared' });
    expect(useMcpStore.getState().connections.shared).not.toHaveProperty('roots');
    expect(requestOf(tab).roots).toEqual([{ uri: 'file:///work' }]);
  });

  it('never offers those roots to another server', () => {
    useMcpStore.setState({ connections: { shared: legacy }, activeConnectionId: 'shared' });
    const tab = openTab('https://other.example/mcp');
    render(<McpRequestBuilder />);
    expect(useMcpStore.getState().connections.shared).not.toHaveProperty('roots');
    expect(requestOf(tab).roots).toBeUndefined();
  });
});

it('keeps Cancel while a call runs and another catalog tab is open', async () => {
  openTab('https://one.example/mcp');
  render(<McpRequestBuilder />);
  fireEvent.click(await screen.findByRole('button', { name: 'Connect' }));
  await screen.findByRole('button', { name: 'Disconnect' });
  fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
  fireEvent.click(screen.getByRole('button', { name: /only-tool/ }));
  bridge.mcp.request.mockImplementation(() => new Promise(() => undefined));
  fireEvent.click(screen.getByRole('button', { name: 'Call tool' }));

  fireEvent.click(screen.getByRole('tab', { name: /Events/ }));
  expect(await screen.findByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: /Tools/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(bridge.mcp.cancel).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull());
});
