import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const manager = vi.hoisted(() => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  send: vi.fn(),
  ping: vi.fn(),
  hexToArrayBuffer: vi.fn(),
}));
vi.mock('@/features/websocket/lib/websocketManager', () => ({ websocketManager: manager }));

import WebSocketClient from '@/features/websocket/components/WebSocketClient';
import {
  useWebSocketStore,
  type WebSocketConnection,
} from '@/features/websocket/store/useWebSocketStore';
import { useRequestStore } from '@/store/useRequestStore';

function seed(patch: Partial<WebSocketConnection>) {
  const id = useWebSocketStore.getState().ensureConnectionForTab('ws-tab');
  useWebSocketStore.setState((s) => ({
    connections: { ...s.connections, [id]: { ...s.connections[id]!, ...patch } },
  }));
  return id;
}

beforeEach(() => {
  vi.clearAllMocks();
  useWebSocketStore.setState({ connections: {}, connectionByTabId: {} });
  useRequestStore.setState({ activeTabId: 'ws-tab' });
});

describe('WebSocketClient target bar', () => {
  it('shows a sentence-case status badge with reconnect progress and no own live region', () => {
    seed({ status: 'reconnecting', reconnectAttempts: 2, maxReconnectAttempts: 5 });
    render(<WebSocketClient />);
    const badge = screen.getByTestId('websocket-status');
    expect(badge).toHaveTextContent('Reconnecting (2/5)');
    expect(badge).not.toHaveAttribute('aria-live');
  });

  it('offers Cancel while connecting, which closes the socket', async () => {
    const id = seed({ status: 'connecting', url: 'wss://echo.example' });
    render(<WebSocketClient />);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(manager.disconnect).toHaveBeenCalledWith(id, true, undefined);
  });

  it('shows Disconnect plus a close-code menu when connected', async () => {
    const id = seed({ status: 'connected', url: 'wss://echo.example' });
    render(<WebSocketClient />);
    expect(screen.getByRole('button', { name: 'Disconnect with close code' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(manager.disconnect).toHaveBeenCalledWith(id, true, undefined);
  });

  it('keeps the message log out of the live-region queue and words the empty state', () => {
    seed({ status: 'disconnected' });
    render(<WebSocketClient />);
    expect(screen.getByRole('log', { name: 'WebSocket messages' })).toHaveAttribute(
      'aria-live',
      'off'
    );
    expect(
      screen.getByText('No messages yet. Connect to start sending and receiving messages.')
    ).toBeTruthy();
  });

  it('labels the subprotocols field', () => {
    seed({ status: 'disconnected', protocols: ['graphql-transport-ws'] });
    render(<WebSocketClient />);
    expect(screen.getByLabelText('Subprotocols')).toHaveValue('graphql-transport-ws');
  });
});
