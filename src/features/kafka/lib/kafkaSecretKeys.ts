/**
 * Storage keys of Kafka connection secrets. Kept apart from `kafkaManager`
 * (desktop-only IPC client) so collection presets can name a secret without
 * pulling the manager into the web entry chunk.
 */
import { type KafkaSecretField, kafkaSecretStorageKey } from '@shared/protocol/broker-secret-id';

export type { KafkaSecretField };

export function kafkaSecretKey(connectionId: string, field: KafkaSecretField): string {
  // Every field name matches a secureStorage sensitive-key pattern
  // (`password`/`token`/`passphrase`), so a legacy pre-handle value lives in
  // electron-store + safeStorage, never plaintext localStorage.
  return kafkaSecretStorageKey(connectionId, field);
}
