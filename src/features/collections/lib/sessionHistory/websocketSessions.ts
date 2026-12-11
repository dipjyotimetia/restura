import { webSocketPresetFromConnection } from '@/features/websocket/lib/websocketPreset';
import { useWebSocketStore } from '@/features/websocket/store/useWebSocketStore';
import { directionOf, trackConnectionSessions, withoutTemplates } from './trackConnectionSessions';

/** WebSocket sessions in History (#904); see `trackConnectionSessions`. */
export function trackWebSocketSessions(): () => void {
  return trackConnectionSessions({
    store: useWebSocketStore,
    status: (conn) => conn.status,
    messages: (conn) => conn.messages,
    toMessage: (m) => {
      const direction = directionOf(m.type);
      if (!direction) return null;
      const payload = m.dataType === 'binary' ? `[binary] ${m.content}` : m.content;
      return { direction, payload, timestamp: m.timestamp };
    },
    snapshot: (conn, name) => withoutTemplates(webSocketPresetFromConnection(conn, name)),
    fallbackName: 'WebSocket session',
  });
}
