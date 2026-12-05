import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type SocketIOConnection,
  useSocketIOStore,
} from '@/features/socketio/store/useSocketIOStore';
import { useRequestStore } from '@/store/useRequestStore';
import SocketIOClient from '../SocketIOClient';
import { countConfiguredOptions } from '../SocketIOConnectionOptions';

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

function seed(patch: Partial<SocketIOConnection>) {
  const id = useSocketIOStore.getState().ensureConnectionForTab('sio-tab');
  useSocketIOStore.setState((s) => ({
    connections: { ...s.connections, [id]: { ...s.connections[id]!, ...patch } },
  }));
  return id;
}

beforeEach(() => {
  useSocketIOStore.setState({ connections: {}, connectionByTabId: {} });
  useRequestStore.setState({ activeTabId: 'sio-tab' });
});

describe('SocketIOClient reconnect visibility (S11)', () => {
  it('shows reconnect progress as n/max', () => {
    seed({ status: 'reconnecting', reconnectAttemptCount: 2, reconnectionAttempts: 5 });
    render(<SocketIOClient />);
    expect(screen.getByText('Reconnecting (2/5)')).toBeTruthy();
  });

  it('locks the auto-reconnect toggle while connected', () => {
    seed({ status: 'connected' });
    render(<SocketIOClient />);
    expect(screen.getByRole('switch', { name: 'Auto-reconnect' })).toBeDisabled();
  });

  it('hides the Latency stat (no latency is measured)', () => {
    seed({ status: 'connected' });
    render(<SocketIOClient />);
    expect(screen.queryByText('Latency')).toBeNull();
  });

  it('does not count or offer the no-op Force new option', () => {
    const id = seed({ forceNew: true });
    const conn = useSocketIOStore.getState().connections[id]!;
    expect(countConfiguredOptions(conn)).toBe(countConfiguredOptions({ ...conn, forceNew: false }));
    render(<SocketIOClient />);
    expect(screen.queryByRole('switch', { name: 'Force new connection' })).toBeNull();
  });
});

describe('SocketIOClient target bar and log', () => {
  it('opens generated client code without auth values', async () => {
    seed({
      url: 'https://srv',
      authMode: 'kv',
      auth: [{ id: 'a', key: 'token', value: 'very-secret', enabled: true }],
    });
    render(<SocketIOClient />);
    fireEvent.click(screen.getByRole('button', { name: 'Generate code' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent("import { io } from 'socket.io-client';");
    expect(dialog).toHaveTextContent('process.env.SOCKETIO_AUTH_TOKEN');
    expect(dialog).not.toHaveTextContent('very-secret');
  });

  it('keeps the event log out of the live-region queue', () => {
    seed({ status: 'connected' });
    render(<SocketIOClient />);
    expect(screen.getByRole('log', { name: 'Socket.IO events' })).toHaveAttribute(
      'aria-live',
      'off'
    );
    expect(screen.getByTestId('socketio-status')).not.toHaveAttribute('aria-live');
  });
});
