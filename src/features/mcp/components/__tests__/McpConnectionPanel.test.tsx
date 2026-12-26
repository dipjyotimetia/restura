import { fireEvent, render, screen } from '@testing-library/react';
import { cloneElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpConnection } from '@/features/mcp/store/useMcpStore';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { AuthConfig, McpRequest } from '@/types';
import { McpConnectionPanel } from '../McpConnectionPanel';

function panel(connection: Partial<McpConnection>) {
  const noop = vi.fn(async () => {});
  return (
    <McpConnectionPanel
      connection={{
        id: 'c1',
        url: 'https://mcp.example.test',
        transport: 'streamable-http',
        headers: [],
        status: 'connected',
        capabilities: null,
        log: [],
        createdAt: 0,
        ...connection,
      }}
      requestId="r1"
      auth={{ type: 'none' }}
      onAuthChange={vi.fn()}
      showCatalog={false}
      onToggleCatalog={vi.fn()}
      onUrlChange={vi.fn()}
      onTransportChange={vi.fn()}
      onHeadersChange={vi.fn()}
      onConnect={noop}
      onDisconnect={noop}
      onRefresh={noop}
    />
  );
}
const renderPanel = (connection: Partial<McpConnection>) => render(panel(connection));

it('does not carry half-typed bulk edit text to another tab', () => {
  const view = renderPanel({ status: 'disconnected' });
  fireEvent.click(screen.getByRole('button', { name: /^Options/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Bulk edit' }));
  fireEvent.change(screen.getByRole('textbox', { name: /Bulk edit/ }), {
    target: { value: 'X-First: 1' },
  });
  view.rerender(panel({ id: 'c2', status: 'disconnected' }));
  expect(screen.queryByDisplayValue('X-First: 1')).toBeNull();
});

it('an abandoned sign-in can be cancelled, and says where to finish it', () => {
  (window as { electron?: unknown }).electron = { isElectron: true, mcp: {} };
  try {
    const onDisconnect = vi.fn(async () => {});
    const auth: AuthConfig = {
      type: 'oauth2',
      oauth2: { accessToken: '', grantType: 'authorization_code' },
    };
    const connecting = panel({ status: 'connecting' });
    const { rerender } = render(cloneElement(connecting, { auth, onDisconnect }));
    expect(screen.getByText(/finish signing in there/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onDisconnect).toHaveBeenCalledTimes(1);

    // Nothing opens a browser for the other auth types.
    rerender(connecting);
    expect(screen.queryByText(/finish signing in there/)).toBeNull();
  } finally {
    delete (window as { electron?: unknown }).electron;
  }
});

describe('McpConnectionPanel Auth mark', () => {
  const inherit = (auth: AuthConfig) =>
    useCollectionStore.setState({
      collections: [
        {
          id: 'col',
          name: 'API',
          auth,
          items: [
            {
              id: 'r1',
              name: 'Server',
              type: 'request',
              request: {
                id: 'r1',
                name: 'Server',
                type: 'mcp',
                url: 'https://mcp.example.test',
                transport: 'streamable-http',
                headers: [],
                auth: { type: 'none' },
              } as unknown as McpRequest,
            },
          ],
        },
      ],
    });
  const mark = () => {
    fireEvent.click(screen.getByRole('button', { name: /^Options/ }));
    return screen.getByRole('tab', { name: 'Auth' }).getAttribute('title');
  };
  afterEach(() => useCollectionStore.setState({ collections: [] }));

  it('marks nothing without auth', () => {
    renderPanel({ status: 'disconnected' });
    expect(mark()).toBeNull();
  });

  it('marks auth inherited from the collection', () => {
    inherit({ type: 'bearer', bearer: { token: 't' } });
    renderPanel({ status: 'disconnected' });
    expect(mark()).toBe('Uses auth');
  });

  it('does not mark inherited auth that MCP leaves out', () => {
    inherit({ type: 'digest', digest: { username: 'u', password: 'p' } } as AuthConfig);
    renderPanel({ status: 'disconnected' });
    expect(mark()).toBeNull();
  });
});

describe('McpConnectionPanel negotiated protocol version (#862)', () => {
  it('shows the negotiated version while connected', () => {
    renderPanel({
      capabilities: { protocolVersion: '2025-11-25', tools: [], resources: [], prompts: [] },
    });
    expect(screen.getByTestId('mcp-protocol-version')).toHaveTextContent('2025-11-25');
  });

  it('hides it when disconnected or unknown', () => {
    renderPanel({
      status: 'disconnected',
      capabilities: { protocolVersion: '2025-11-25', tools: [], resources: [], prompts: [] },
    });
    expect(screen.queryByTestId('mcp-protocol-version')).toBeNull();
  });
});

describe('McpConnectionPanel transport selector (M10)', () => {
  beforeEach(() => {
    (window as { electron?: unknown }).electron = { isElectron: true, mcp: {} };
  });
  afterEach(() => {
    delete (window as { electron?: unknown }).electron;
  });

  it('disables the transport radios while connected', () => {
    renderPanel({ status: 'connected' });
    for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled();
  });

  it('enables them when disconnected and says that HTTP + SSE is for older servers', () => {
    renderPanel({ status: 'disconnected' });
    expect(screen.getByRole('radio', { name: /Streamable HTTP/ })).toBeEnabled();
    expect(screen.getByRole('radio', { name: /HTTP \+ SSE/ })).toHaveAttribute(
      'title',
      expect.stringMatching(/older servers/i)
    );
  });

  it('offers no choice where there is only one transport', () => {
    delete (window as { electron?: unknown }).electron;
    renderPanel({ status: 'disconnected' });
    expect(screen.queryByRole('radiogroup', { name: 'MCP transport' })).toBeNull();
  });
});

describe('McpConnectionPanel options', () => {
  it('counts what is set, and shows headers, auth and roots in one place', () => {
    const connected = panel({
      status: 'disconnected',
      headers: [{ id: 'h', key: 'X-A', value: '1', enabled: true }],
    });
    render(
      cloneElement(connected, {
        auth: { type: 'bearer', bearer: { token: '' } },
        roots: { count: 1, editor: <p>roots editor</p> },
      })
    );
    const options = screen.getByRole('button', { name: 'Options (3)' });
    expect(options).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(options);
    expect(screen.getByDisplayValue('X-A')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /^Auth/ }));
    expect(screen.getByTestId('mcp-auth-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /^Roots/ }));
    expect(screen.getByText('roots editor').parentElement).not.toHaveClass('hidden');
    expect(screen.queryByTestId('mcp-auth-panel')).toBeNull();
  });
});
