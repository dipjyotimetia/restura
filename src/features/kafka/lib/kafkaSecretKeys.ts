/**
 * Storage keys of Kafka connection secrets. Kept apart from `kafkaManager`
 * (desktop-only IPC client) so collection presets can name a secret without
 * pulling the manager into the web entry chunk.
 */
import { type KafkaSecretField, kafkaSecretStorageKey } from '@shared/protocol/broker-secret-id';
import type { KafkaSecretHandle } from '@/features/kafka/store/useKafkaStore';

export type { KafkaSecretField };

export function kafkaSecretKey(connectionId: string, field: KafkaSecretField): string {
  // Every field name matches a secureStorage sensitive-key pattern
  // (`password`/`token`/`passphrase`), so a legacy pre-handle value lives in
  // electron-store + safeStorage, never plaintext localStorage.
  return kafkaSecretStorageKey(connectionId, field);
}

/** Keep only opaque handles — anything else must never reach persistence. */
export function onlyHandle(value: unknown): KafkaSecretHandle | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const ref = value as { kind?: unknown; id?: unknown; label?: unknown };
  if (ref.kind !== 'handle' || typeof ref.id !== 'string') return undefined;
  return {
    kind: 'handle',
    id: ref.id,
    ...(typeof ref.label === 'string' ? { label: ref.label } : {}),
  };
}
