import { socketIoPresetFromConnection } from '@/features/socketio/lib/socketioPreset';
import { useSocketIOStore } from '@/features/socketio/store/useSocketIOStore';
import {
  directionOf,
  jsonText,
  trackConnectionSessions,
  withoutTemplates,
} from './trackConnectionSessions';

/** SocketIo sessions in History (#904); see `trackConnectionSessions`. */
export function trackSocketIoSessions(): () => void {
  return trackConnectionSessions({
    store: useSocketIOStore,
    status: (conn) => conn.status,
    messages: (conn) => conn.events,
    toMessage: (e) => {
      const direction = directionOf(e.direction);
      if (!direction) return null;
      return { direction, label: e.eventName, payload: jsonText(e.args), timestamp: e.timestamp };
    },
    snapshot: (conn, name) => withoutTemplates(socketIoPresetFromConnection(conn, name)),
    fallbackName: 'Socket.IO session',
  });
}
