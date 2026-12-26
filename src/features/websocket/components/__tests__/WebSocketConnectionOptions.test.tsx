import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ electron: false }));
vi.mock('@/lib/shared/platform', async (original) => ({
  ...(await original<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
}));

import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { WebSocketConnectionOptions, webSocketOptionsCount } from '../WebSocketConnectionOptions';

describe('WebSocketConnectionOptions', () => {
  beforeEach(() => {
    platform.electron = false;
    useWebSocketStore.setState({ connections: {}, activeConnectionId: null });
  });

  it('takes several subprotocols as they are typed', async () => {
    const user = userEvent.setup();
    const id = useWebSocketStore.getState().createConnection('ws://example.test');
    render(<WebSocketConnectionOptions connectionId={id} />);
    const field = screen.getByLabelText('WebSocket subprotocols');

    await user.type(field, 'graphql-ws, chat');

    expect(field).toHaveValue('graphql-ws, chat');
    expect(useWebSocketStore.getState().connections[id]?.protocols).toEqual(['graphql-ws', 'chat']);
    await user.type(field, ',,');
    await user.tab();
    expect(field).toHaveValue('graphql-ws, chat');
  });

  it('turns auto-reconnect off and counts it as a set option', async () => {
    const user = userEvent.setup();
    const id = useWebSocketStore.getState().createConnection('ws://example.test');
    const conn = () => useWebSocketStore.getState().connections[id]!;
    render(<WebSocketConnectionOptions connectionId={id} />);
    expect(webSocketOptionsCount(conn())).toBe(0);
    await user.click(screen.getByRole('switch', { name: 'Auto-reconnect' }));
    expect(conn().autoReconnect).toBe(false);
    expect(webSocketOptionsCount(conn())).toBe(1);
  });

  const header = { id: 'h', key: 'X-Tenant', value: 'acme', enabled: true };
  const notSent = 'These headers are not sent from the browser.';
  const compression = { name: 'Offer permessage-deflate compression' };

  it('says once on web what needs the desktop app, and leaves those settings out', () => {
    const id = useWebSocketStore.getState().createConnection('ws://example.test');
    render(<WebSocketConnectionOptions connectionId={id} />);
    expect(screen.getAllByText(/need the desktop app/)).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Download desktop app' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Headers' })).toBeNull();
    expect(screen.queryByRole('switch', compression)).toBeNull();
    // An API key in the query does reach the server.
    expect(screen.getByRole('button', { name: 'API Key' })).toBeInTheDocument();
    expect(screen.queryByText(notSent)).toBeNull();
    expect(screen.queryByText('This auth is not sent from the browser.')).toBeNull();
  });

  it('warns on web about saved headers, auth and compression that are not used', () => {
    const store = useWebSocketStore.getState();
    const id = store.createConnection('ws://example.test');
    store.setHeaders(id, [header]);
    store.setAuth(id, { type: 'bearer', bearer: { token: 't' } });
    store.patchControlState(id, { perMessageDeflate: false });
    const { unmount } = render(<WebSocketConnectionOptions connectionId={id} />);
    expect(screen.getByDisplayValue('X-Tenant')).toBeInTheDocument();
    expect(screen.getByText(notSent)).toBeInTheDocument();
    expect(screen.getByText('This auth is not sent from the browser.')).toBeInTheDocument();
    expect(screen.getByText(/a browser always offers it/)).toBeInTheDocument();
    unmount();
    store.setAuth(id, { type: 'api-key', apiKey: { key: 'k', value: 'v', in: 'query' } });
    render(<WebSocketConnectionOptions connectionId={id} />);
    expect(screen.queryByText('This auth is not sent from the browser.')).toBeNull();
  });

  it('offers headers and compression on desktop, without the web notes', () => {
    platform.electron = true;
    const store = useWebSocketStore.getState();
    const id = store.createConnection('ws://example.test');
    store.setAuth(id, { type: 'bearer', bearer: { token: 't' } });
    render(<WebSocketConnectionOptions connectionId={id} />);
    expect(screen.getByRole('heading', { name: 'Headers' })).toBeInTheDocument();
    expect(screen.getByRole('switch', compression)).toBeEnabled();
    expect(screen.queryByText(/desktop app/)).toBeNull();
    expect(screen.queryByText(/not sent from the browser/)).toBeNull();
  });
});
