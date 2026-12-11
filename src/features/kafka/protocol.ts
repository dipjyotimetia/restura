/**
 * Kafka protocol module — metadata and the tab connection binding.
 *
 * Kafka is connection-based (long-lived producer + optional consumer over a
 * binary TCP wire). There is no `Request` shape for it in the type system —
 * connections live in `useKafkaStore` and message flow goes through
 * `kafkaManager` over Electron IPC. Web builds disable the mode at the UI
 * layer (Cloudflare Workers can't run `@platformatic/kafka`).
 *
 * Both `defaultRequest` and `runRequest` throw to point callers at the
 * proper API (`KafkaClient` + `kafkaManager`). Mirrors the websocket stub.
 */
import type { ProtocolModule } from '@/features/registry/types';
import {
  tabStoreConnectionLifecycle,
  withConnectionManager,
} from '@/lib/shared/connection-lifecycle';
import { useKafkaStore } from './store/useKafkaStore';

export const kafkaProtocol: ProtocolModule = {
  id: 'kafka',
  label: 'Kafka',
  tabType: 'kafka',
  defaultRequest: () => {
    throw new Error('Kafka has no Request shape; create a connection via useKafkaStore.');
  },
  runRequest: async () => {
    throw new Error(
      'Kafka is connection-based; use KafkaClient + kafkaManager, not the registry runner.'
    );
  },
  // The manager (and its transport) loads with the Kafka client, not here.
  connectionLifecycle: tabStoreConnectionLifecycle(useKafkaStore, (connectionId) =>
    withConnectionManager(
      'kafka',
      async () => (await import('./lib/kafkaManager')).kafkaManager,
      (manager) => manager.disconnect(connectionId)
    )
  ),
};
