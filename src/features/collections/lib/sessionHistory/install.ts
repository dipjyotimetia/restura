/**
 * Starts session history (#904) for each streaming protocol the first time
 * its connection manager loads (a connection cannot open before that). The
 * recorder and that protocol's store load in their own chunk, so this module
 * adds nothing to the entry bundle but a listener. SSE records its own
 * entries (`features/sse/lib/sseHistory.ts`): its config lives on the tab.
 */

import {
  type ConnectionManagerId,
  onConnectionManagerBound,
} from '@/lib/shared/connection-lifecycle';

type Tracker = () => Promise<() => void>;

const TRACKERS: Partial<Record<ConnectionManagerId, Tracker>> = {
  websocket: async () => (await import('./websocketSessions')).trackWebSocketSessions(),
  socketio: async () => (await import('./socketioSessions')).trackSocketIoSessions(),
  kafka: async () => (await import('./kafkaSessions')).trackKafkaSessions(),
  mqtt: async () => (await import('./mqttSessions')).trackMqttSessions(),
};

let installed: (() => void) | null = null;

export function installSessionHistory(): void {
  if (installed) return;
  const started = new Set<ConnectionManagerId>();
  installed = onConnectionManagerBound((id) => {
    const start = TRACKERS[id];
    if (!start || started.has(id)) return;
    started.add(id);
    start().catch((error: unknown) => {
      started.delete(id);
      console.error(`[history] could not record ${id} sessions`, error);
    });
  });
}
