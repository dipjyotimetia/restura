import type { SocketIOAuthMode } from './useSocketIOStore';

export const DEFAULT_ACK_TIMEOUT_MS = 15_000;

/** Defaults for fields added after v2 — applied to new and migrated connections. */
export const SOCKETIO_CONNECTION_OPTION_DEFAULTS = {
  authMode: 'kv' as SocketIOAuthMode,
  authJson: '{}',
  reconnectionDelayMax: 5_000,
  randomizationFactor: 0.5,
  emitOptions: { volatile: false, compress: true, ackTimeoutMs: DEFAULT_ACK_TIMEOUT_MS },
};

/** v2 → v3: fill the connection options / auth mode / emit options added for #847. */
export function migrateConnectionOptions(state: unknown): unknown {
  if (!state || typeof state !== 'object') return state;
  const record = state as { connections?: unknown };
  if (!record.connections || typeof record.connections !== 'object') return state;
  if (Array.isArray(record.connections)) return { ...record, connections: {} };
  const d = SOCKETIO_CONNECTION_OPTION_DEFAULTS;
  const connections = Object.fromEntries(
    Object.entries(record.connections as Record<string, unknown>).map(([id, conn]) => {
      if (!conn || typeof conn !== 'object') return [id, conn];
      const c = conn as Record<string, unknown>;
      return [
        id,
        {
          ...c,
          authMode: c.authMode === 'json' ? 'json' : d.authMode,
          authJson: typeof c.authJson === 'string' ? c.authJson : d.authJson,
          reconnectionDelayMax:
            typeof c.reconnectionDelayMax === 'number'
              ? c.reconnectionDelayMax
              : d.reconnectionDelayMax,
          randomizationFactor:
            typeof c.randomizationFactor === 'number'
              ? c.randomizationFactor
              : d.randomizationFactor,
          emitOptions:
            c.emitOptions && typeof c.emitOptions === 'object'
              ? { ...d.emitOptions, ...(c.emitOptions as object) }
              : { ...d.emitOptions },
        },
      ];
    })
  );
  return { ...record, connections };
}
