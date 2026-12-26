import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { WebSocketConnectionOptions, webSocketOptionsCount } from '../WebSocketConnectionOptions';

describe('WebSocketConnectionOptions', () => {
  beforeEach(() => {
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
});
