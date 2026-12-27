import { act, fireEvent, render, screen } from '@testing-library/react';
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
  it('shows a status badge only while reconnecting, with its progress and no own live region', () => {
    seed({ status: 'reconnecting', reconnectAttempts: 2, maxReconnectAttempts: 5 });
    render(<WebSocketClient />);
    const badge = screen.getByTestId('websocket-status');
    expect(badge).toHaveTextContent('Reconnecting (2/5)');
    expect(badge).not.toHaveAttribute('aria-live');
    // In the address's own row, so a narrow bar gains no third row.
    expect(badge.closest('.sp-target-url')).not.toBeNull();
    act(() => {
      seed({ status: 'connected' });
    });
    expect(screen.queryByTestId('websocket-status')).toBeNull();
  });

  it('connects on Ctrl+Enter while disconnected, and only then', async () => {
    const id = seed({ status: 'disconnected', url: 'wss://echo.example' });
    render(<WebSocketClient />);
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    await vi.waitFor(() => expect(manager.connect).toHaveBeenCalledOnce());
    expect(manager.connect.mock.calls[0]?.[0]).toBe(id);
    act(() => {
      seed({ status: 'connected' });
    });
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    await act(async () => {});
    expect(manager.connect).toHaveBeenCalledOnce();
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
    expect(screen.getByText('No messages yet')).toBeTruthy();
  });

  it('keeps Options readable but locked while connected, with what the server accepted', async () => {
    seed({
      status: 'connected',
      protocols: ['graphql-transport-ws'],
      negotiated: { protocol: 'graphql-transport-ws', extensions: 'permessage-deflate' },
    });
    render(<WebSocketClient />);
    expect(screen.queryByRole('region', { name: 'Connection options' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Options (1)' }));
    const options = screen.getByRole('region', { name: 'Connection options' });
    expect(options).toHaveTextContent('Subprotocol in usegraphql-transport-ws');
    expect(options).toHaveTextContent('Extensions in usepermessage-deflate');
    expect(screen.getByLabelText('Subprotocols')).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'Auto-reconnect' })).toBeDisabled();
  });

  it('labels the subprotocols field', () => {
    seed({ status: 'disconnected', protocols: ['graphql-transport-ws'] });
    render(<WebSocketClient />);
    expect(screen.getByLabelText('Subprotocols')).toHaveValue('graphql-transport-ws');
  });
});

describe('WebSocketClient selected message', () => {
  it('sizes a binary frame by its payload bytes, not its display text', async () => {
    seed({
      status: 'connected',
      messages: [
        {
          id: 'bin-1',
          type: 'received',
          dataType: 'binary',
          content: '[Binary data: 0a 0b 0c 0d 0e 0f 10 11 12 13]',
          binaryData: new ArrayBuffer(4),
          timestamp: 0,
        },
      ],
    });
    render(<WebSocketClient />);
    await userEvent.click(screen.getByRole('button', { name: /Binary data/ }));
    expect(screen.getByRole('region', { name: 'Selected message' })).toHaveTextContent('4 B');
  });

  it('clears selection and the filter/search when switching to another tab', async () => {
    seed({
      status: 'connected',
      messages: [{ id: 'm1', type: 'received', dataType: 'text', content: 'hello', timestamp: 0 }],
    });
    useWebSocketStore.getState().ensureConnectionForTab('ws-tab-2');
    render(<WebSocketClient />);
    await userEvent.click(screen.getByRole('button', { name: /hello/ }));
    expect(screen.getByRole('button', { name: 'Close selected message' })).toBeTruthy();
    act(() => {
      useWebSocketStore.getState().setSearchQuery('needle');
      useWebSocketStore.getState().setMessageFilter('sent');
    });

    act(() => {
      useRequestStore.setState({ activeTabId: 'ws-tab-2' });
    });

    expect(screen.queryByRole('button', { name: 'Close selected message' })).toBeNull();
    expect(useWebSocketStore.getState().searchQuery).toBe('');
    expect(useWebSocketStore.getState().messageFilter).toBe('all');
  });
});
