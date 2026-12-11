/**
 * The light half of the WebSocket protocol module: metadata and the tab
 * connection binding. The registry entry (`registry/bootstrap`) pairs it with
 * a lazy load of `./protocol` (the workflow stream runtime), and
 * `websocketManager` is reached through `withConnectionManager`, so neither
 * lands in the entry chunk.
 */
import type { ProtocolMeta } from '@/features/registry/lazyProtocol';
import {
  tabStoreConnectionLifecycle,
  withConnectionManager,
} from '@/lib/shared/connection-lifecycle';
import type { Request } from '@/types';
import { useWebSocketStore } from './store/useWebSocketStore';

export function noWebSocketRequestShape(): Request {
  throw new Error('WebSocket has no Request shape; create a connection via useWebSocketStore.');
}

// Closing a tab is a manual disconnect: it must not auto-reconnect.
export const websocketConnectionLifecycle = tabStoreConnectionLifecycle(
  useWebSocketStore,
  (connectionId) =>
    withConnectionManager(
      'websocket',
      async () => (await import('./lib/websocketManager')).websocketManager,
      (manager) => manager.disconnect(connectionId, true)
    )
);

export const websocketProtocolMeta: ProtocolMeta = {
  id: 'websocket',
  label: 'WebSocket',
  tabType: 'websocket',
  defaultRequest: noWebSocketRequestShape,
  connectionLifecycle: websocketConnectionLifecycle,
};
