import { type KafkaSecretField, kafkaSecretStorageKey } from '@shared/protocol/broker-secret-id';
import { kafkaSaslHandleIds } from '@/features/kafka/lib/kafkaSaslSecrets';
import type { KafkaSasl } from '@/features/kafka/store/useKafkaStore';
import { removeBrokerSecret } from '@/lib/shared/broker-secrets';

const SECRET_FIELDS: readonly KafkaSecretField[] = [
  'sasl-password',
  'oauth-token',
  'tls-passphrase',
  'registry-password',
  'registry-token',
];

/**
 * Delete every broker secret handle bound to one Kafka connection: the
 * sentinel-keyed fields (SASL password, OAuth token, TLS passphrase, registry
 * credentials) plus the standalone handles kept in the SASL block (OAuth client
 * secret, AWS secret key / session token). Called when the connection or its tab
 * is removed. Best effort; free of store imports so the store can call it.
 */
export function reapKafkaConnectionSecrets(connectionId: string, sasl?: KafkaSasl): void {
  for (const field of SECRET_FIELDS) {
    void removeBrokerSecret(kafkaSecretStorageKey(connectionId, field)).catch(() => {});
  }
  const api = typeof window === 'undefined' ? undefined : window.electron?.secrets;
  if (!api) return;
  for (const id of kafkaSaslHandleIds(sasl)) {
    void Promise.resolve(api.delete(id)).catch(() => {});
  }
}
