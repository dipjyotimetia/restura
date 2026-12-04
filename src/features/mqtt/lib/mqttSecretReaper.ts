import { type MqttSecretField, mqttSecretStorageKey } from '@shared/protocol/broker-secret-id';
import { removeBrokerSecret } from '@/lib/shared/broker-secrets';

const SECRET_FIELDS: readonly MqttSecretField[] = ['password', 'tls-passphrase', 'auth-data'];

/**
 * Delete every broker secret handle bound to one MQTT connection (password,
 * TLS passphrase, enhanced-auth data). Called when the connection or its tab
 * is removed so credentials do not outlive the connection. Best effort: a
 * missing secrets bridge (web) or a failed delete must not break tab close.
 * Kept free of store imports so the store can call it without a cycle.
 */
export function reapMqttConnectionSecrets(connectionId: string): void {
  for (const field of SECRET_FIELDS) {
    void removeBrokerSecret(mqttSecretStorageKey(connectionId, field)).catch(() => {});
  }
}
