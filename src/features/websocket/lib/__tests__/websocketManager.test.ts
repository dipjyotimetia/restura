import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { websocketManager } from '../websocketManager';

// Mock WebSocket
class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  readyState = MockWebSocket.CONNECTING;
  binaryType = 'blob';
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  public url: string;
  public protocols?: string | string[];

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
  }

  send = vi.fn();
  close = vi.fn();
}

// Replace global WebSocket
const originalWebSocket = global.WebSocket;
beforeEach(() => {
  (global as unknown as { WebSocket: typeof MockWebSocket }).WebSocket = MockWebSocket;
});

afterEach(() => {
  (global as unknown as { WebSocket: typeof WebSocket }).WebSocket = originalWebSocket;
  vi.clearAllMocks();
});

describe('WebSocketManager', () => {
  describe('URL validation', () => {
    let connectionId: string;

    beforeEach(() => {
      // Create a connection in the store
      connectionId = useWebSocketStore.getState().createConnection();
    });

    afterEach(() => {
      useWebSocketStore.getState().removeConnection(connectionId);
    });

    it('should reject empty URL', () => {
      websocketManager.connect(connectionId, '');

      const connection = useWebSocketStore.getState().connections[connectionId];
      expect(connection?.status).toBe('disconnected');
      expect(connection?.messages[0]?.content).toContain('URL is required');
    });

    it('should reject non-websocket protocols', () => {
      websocketManager.connect(connectionId, 'http://example.com');

      const connection = useWebSocketStore.getState().connections[connectionId];
      expect(connection?.status).toBe('disconnected');
      expect(connection?.messages[0]?.content).toContain('Invalid protocol');
    });

    it('should reject invalid URL format', () => {
      websocketManager.connect(connectionId, 'not-a-valid-url');

      const connection = useWebSocketStore.getState().connections[connectionId];
      expect(connection?.status).toBe('disconnected');
      expect(connection?.messages[0]?.content).toContain('Invalid URL format');
    });

    it('should accept ws:// URLs', () => {
      websocketManager.connect(connectionId, 'ws://localhost:8080');

      const connection = useWebSocketStore.getState().connections[connectionId];
      expect(connection?.status).toBe('connecting');
    });

    it('should accept wss:// URLs', () => {
      websocketManager.connect(connectionId, 'wss://example.com/socket');

      const connection = useWebSocketStore.getState().connections[connectionId];
      expect(connection?.status).toBe('connecting');
    });
  });

  describe('hexToArrayBuffer', () => {
    it('should convert valid hex string to ArrayBuffer', () => {
      const hex = '48 65 6c 6c 6f';
      const buffer = websocketManager.hexToArrayBuffer(hex);
      const bytes = new Uint8Array(buffer);

      expect(bytes).toEqual(new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f]));
    });

    it('should handle single byte', () => {
      const hex = 'ff';
      const buffer = websocketManager.hexToArrayBuffer(hex);
      const bytes = new Uint8Array(buffer);

      expect(bytes).toEqual(new Uint8Array([0xff]));
    });

    it('should handle multiple spaces between bytes', () => {
      const hex = '01  02   03';
      const buffer = websocketManager.hexToArrayBuffer(hex);
      const bytes = new Uint8Array(buffer);

      expect(bytes).toEqual(new Uint8Array([0x01, 0x02, 0x03]));
    });

    it('should handle empty string', () => {
      const hex = '';
      const buffer = websocketManager.hexToArrayBuffer(hex);
      const bytes = new Uint8Array(buffer);

      expect(bytes.length).toBe(0);
    });
  });

  describe('connection lifecycle', () => {
    let connectionId: string;

    beforeEach(() => {
      connectionId = useWebSocketStore.getState().createConnection();
    });

    afterEach(() => {
      websocketManager.disconnect(connectionId);
      useWebSocketStore.getState().removeConnection(connectionId);
    });

    it('should set status to connecting when connect is called', () => {
      websocketManager.connect(connectionId, 'ws://localhost:8080');

      const connection = useWebSocketStore.getState().connections[connectionId];
      expect(connection?.status).toBe('connecting');
    });

    it('should pass protocols to WebSocket constructor', () => {
      websocketManager.connect(connectionId, 'ws://localhost:8080', ['graphql-ws']);

      // The MockWebSocket should have been created with protocols
      const ws = websocketManager.getConnection(connectionId);
      expect(ws).toBeDefined();
      expect((ws as unknown as MockWebSocket).protocols).toEqual(['graphql-ws']);
    });

    it('should set binaryType to arraybuffer', () => {
      websocketManager.connect(connectionId, 'ws://localhost:8080');

      const ws = websocketManager.getConnection(connectionId);
      expect(ws?.binaryType).toBe('arraybuffer');
    });

    it('should disconnect and clear connection', () => {
      websocketManager.connect(connectionId, 'ws://localhost:8080');
      websocketManager.disconnect(connectionId);

      const ws = websocketManager.getConnection(connectionId);
      expect(ws).toBeUndefined();

      const connection = useWebSocketStore.getState().connections[connectionId];
      expect(connection?.status).toBe('disconnected');
    });

    it('notes a disconnect only when the connection was open', () => {
      const notes = () =>
        useWebSocketStore
          .getState()
          .connections[connectionId]?.messages.filter((m) => m.content === 'Disconnected').length;
      websocketManager.connect(connectionId, 'ws://localhost:8080');
      websocketManager.disconnect(connectionId);
      expect(notes()).toBe(0);
      websocketManager.connect(connectionId, 'ws://localhost:8080');
      useWebSocketStore.getState().updateConnectionStatus(connectionId, 'connected');
      websocketManager.disconnect(connectionId);
      expect(notes()).toBe(1);
    });

    it('should report connection status correctly', () => {
      expect(websocketManager.isConnected(connectionId)).toBe(false);

      websocketManager.connect(connectionId, 'ws://localhost:8080');

      // Still connecting, not open
      expect(websocketManager.isConnected(connectionId)).toBe(false);

      // Simulate connection open
      const ws = websocketManager.getConnection(connectionId) as unknown as MockWebSocket;
      ws.readyState = MockWebSocket.OPEN;

      expect(websocketManager.isConnected(connectionId)).toBe(true);
    });
  });

  describe('auto-reconnect (browser path, #902 shared lifecycle)', () => {
    let connectionId: string;

    beforeEach(() => {
      vi.useFakeTimers();
      vi.spyOn(Math, 'random').mockReturnValue(0);
      connectionId = useWebSocketStore.getState().createConnection();
      useWebSocketStore.setState((s) => ({
        connections: {
          ...s.connections,
          [connectionId]: {
            ...s.connections[connectionId]!,
            maxReconnectAttempts: 2,
            reconnectDelay: 100,
          },
        },
      }));
    });

    afterEach(() => {
      websocketManager.disconnect(connectionId);
      useWebSocketStore.getState().removeConnection(connectionId);
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    const dropCurrent = () => {
      const ws = websocketManager.getConnection(connectionId) as unknown as MockWebSocket;
      ws.onclose?.({ code: 1006, reason: '' } as CloseEvent);
      return ws;
    };

    it('honours maxReconnectAttempts across reconnects and replays headers/protocols', async () => {
      websocketManager.connect(connectionId, 'ws://localhost:8080', ['chat']);
      const first = dropCurrent();
      await vi.advanceTimersByTimeAsync(100);
      const second = websocketManager.getConnection(connectionId) as unknown as MockWebSocket;
      expect(second).not.toBe(first);
      expect(second.protocols).toEqual(['chat']);
      expect(useWebSocketStore.getState().connections[connectionId]?.reconnectAttempts).toBe(1);

      dropCurrent();
      await vi.advanceTimersByTimeAsync(200);
      dropCurrent();
      const state = useWebSocketStore.getState().connections[connectionId];
      expect(state?.status).toBe('disconnected');
      expect(state?.reconnectAttempts).toBe(2);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(websocketManager.getConnection(connectionId)).toBeUndefined();
    });

    it('a disconnect during the reconnect wait settles disconnected', async () => {
      websocketManager.connect(connectionId, 'ws://localhost:8080');
      dropCurrent();
      expect(useWebSocketStore.getState().connections[connectionId]?.status).toBe('reconnecting');
      websocketManager.disconnect(connectionId);
      expect(useWebSocketStore.getState().connections[connectionId]?.status).toBe('disconnected');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(websocketManager.getConnection(connectionId)).toBeUndefined();
    });

    it('a connect timeout settles disconnected even when the browser then fires close 1006', async () => {
      websocketManager.connect(connectionId, 'ws://localhost:8080');
      const ws = websocketManager.getConnection(connectionId) as unknown as MockWebSocket;
      // A real browser fires close(1006) after close() on a CONNECTING socket.
      ws.close.mockImplementation(() => {
        ws.onclose?.({ code: 1006, reason: '' } as CloseEvent);
      });
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(60_000);
      const state = useWebSocketStore.getState().connections[connectionId];
      expect(state?.status).toBe('disconnected');
      expect(state?.messages.some((m) => m.content.startsWith('Reconnecting'))).toBe(false);
      expect(state?.messages.some((m) => m.content.startsWith('Connection timeout'))).toBe(true);
    });

    it('sends the heartbeat on the browser socket once open', async () => {
      useWebSocketStore.getState().setHeartbeatConfig(connectionId, 1000, 'hb');
      websocketManager.connect(connectionId, 'ws://localhost:8080');
      const ws = websocketManager.getConnection(connectionId) as unknown as MockWebSocket;
      ws.readyState = MockWebSocket.OPEN;
      ws.onopen?.({} as Event);
      await vi.advanceTimersByTimeAsync(1000);
      expect(ws.send).toHaveBeenCalledWith('hb');
    });
  });

  describe('message sending', () => {
    let connectionId: string;

    beforeEach(() => {
      connectionId = useWebSocketStore.getState().createConnection();
      websocketManager.connect(connectionId, 'ws://localhost:8080');
    });

    afterEach(() => {
      websocketManager.disconnect(connectionId);
      useWebSocketStore.getState().removeConnection(connectionId);
    });

    it('should not send when not connected', () => {
      const result = websocketManager.send(connectionId, 'test');
      expect(result).toBe(false);
    });

    it('should send text message when connected', () => {
      const ws = websocketManager.getConnection(connectionId) as unknown as MockWebSocket;
      ws.readyState = MockWebSocket.OPEN;

      const result = websocketManager.send(connectionId, 'hello');
      expect(result).toBe(true);
      expect(ws.send).toHaveBeenCalledWith('hello');

      const connection = useWebSocketStore.getState().connections[connectionId];
      const lastMessage = connection!.messages[connection!.messages.length - 1];
      expect(lastMessage?.type).toBe('sent');
      expect(lastMessage?.content).toBe('hello');
      expect(lastMessage?.dataType).toBe('text');
    });

    it('should send binary message when connected', () => {
      const ws = websocketManager.getConnection(connectionId) as unknown as MockWebSocket;
      ws.readyState = MockWebSocket.OPEN;

      const buffer = new Uint8Array([1, 2, 3]).buffer;
      const result = websocketManager.send(connectionId, buffer);
      expect(result).toBe(true);
      expect(ws.send).toHaveBeenCalledWith(buffer);

      const connection = useWebSocketStore.getState().connections[connectionId];
      const lastMessage = connection!.messages[connection!.messages.length - 1];
      expect(lastMessage?.type).toBe('sent');
      expect(lastMessage?.dataType).toBe('binary');
    });
  });
});
