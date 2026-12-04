/**
 * Browser-persistence gate for WebSocket / Socket.IO credentials (#928).
 * Mirrors `mcpWebPersistence.ts`: runs inside store `partialize` and migration
 * steps, blanks credential values on the web harness only. Desktop persistence is
 * encrypted (keychain-wrapped key) and passes through.
 */
import {
  redactSocketIoConnectionCredentials,
  redactWebSocketConnectionCredentials,
} from '@shared/secrets/stream-connection-redaction';
import { isElectron } from '@/lib/shared/platform';

export function redactWebSocketForWebPersistence<
  T extends Parameters<typeof redactWebSocketConnectionCredentials>[0],
>(connection: T): T {
  return isElectron() ? connection : redactWebSocketConnectionCredentials(connection);
}

export function redactSocketIoForWebPersistence<
  T extends Parameters<typeof redactSocketIoConnectionCredentials>[0],
>(connection: T): T {
  return isElectron() ? connection : redactSocketIoConnectionCredentials(connection);
}

/** Migration helper: scrub every connection of a persisted `{ connections }` blob (web only). */
export function scrubPersistedConnections<C extends object>(
  state: unknown,
  redact: (connection: C) => C
): unknown {
  if (isElectron() || !state || typeof state !== 'object') return state;
  const connections = (state as { connections?: unknown }).connections;
  if (!connections || typeof connections !== 'object') return state;
  return {
    ...state,
    connections: Object.fromEntries(
      Object.entries(connections).map(([id, c]) => [
        id,
        c && typeof c === 'object' ? redact(c as C) : c,
      ])
    ),
  };
}
