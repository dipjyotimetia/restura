/**
 * Storage keys and labels of MQTT connection secrets. Kept apart from
 * `mqttManager` (desktop-only IPC client) so collection presets can name a
 * secret without pulling the manager into the web entry chunk.
 */
import { type MqttSecretField, mqttSecretStorageKey } from '@shared/protocol/broker-secret-id';

export type { MqttSecretField };

export function mqttSecretKey(connectionId: string, field: MqttSecretField): string {
  // Storage key of the main-process secret handle (`broker-secrets.ts`); main
  // derives the same key to bind the handle to this connection + field. Older
  // builds used the same key in secureStorage, which `ensureBrokerSecret`
  // migrates on first use.
  return mqttSecretStorageKey(connectionId, field);
}

export const MQTT_SECRET_LABELS: Record<MqttSecretField, string> = {
  password: 'MQTT password',
  'tls-passphrase': 'MQTT TLS key passphrase',
  'auth-data': 'MQTT enhanced-auth data',
};
