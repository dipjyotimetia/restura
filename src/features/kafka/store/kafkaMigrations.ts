/**
 * Persisted-row migrations for the Kafka connection store (v1 → v3). Kept out
 * of `useKafkaStore.ts` so the store stays under its size cap.
 */

import type { KafkaConnection, KafkaConsumerState } from './useKafkaStore';

/** Default "last N per partition" for a fresh browse. */
export const KAFKA_DEFAULT_BROWSE_LAST_N = 50;

export function migrateKafkaV1ToV2(state: unknown): unknown {
  if (!state || typeof state !== 'object') return state;
  const root = state as { connections?: Record<string, KafkaConnection> };
  if (!root.connections) return state;
  return {
    ...root,
    connections: Object.fromEntries(
      Object.entries(root.connections).map(([id, connection]) => [
        id,
        {
          ...connection,
          consumer: {
            ...connection.consumer,
            mode: connection.consumer.fromBeginning ? 'earliest' : 'latest',
            fallbackMode: 'latest',
            commitPolicy: 'auto',
            isolation: 'read-uncommitted',
            groupProtocol: 'classic',
          },
        },
      ])
    ),
  };
}

/**
 * v3 adds `membership`. A connection whose group id was changed from the
 * generated `restura-<id8>` default was deliberately pointed at a group, so it
 * stays in group mode. Untouched defaults move to browse — the side-effect-free
 * default for new tabs — and a `committed` start (meaningless without a group)
 * becomes "last N per partition".
 */
export function migrateKafkaV2ToV3(state: unknown): unknown {
  if (!state || typeof state !== 'object') return state;
  const root = state as { connections?: Record<string, KafkaConnection> };
  if (!root.connections) return state;
  return {
    ...root,
    connections: Object.fromEntries(
      Object.entries(root.connections).map(([key, connection]) => {
        const consumer = connection.consumer;
        if (!consumer || consumer.membership) return [key, connection];
        const id = connection.id ?? key;
        if (consumer.groupId !== `restura-${id.slice(0, 8)}`) {
          return [key, { ...connection, consumer: { ...consumer, membership: 'group' } }];
        }
        const browse: KafkaConsumerState = { ...consumer, membership: 'browse' };
        if (consumer.mode === 'committed') {
          browse.mode = 'last-n';
          browse.lastN = KAFKA_DEFAULT_BROWSE_LAST_N;
        }
        return [key, { ...connection, consumer: browse }];
      })
    ),
  };
}
