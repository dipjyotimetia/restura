/**
 * MQTT credentials stored as SecretRef handles (ADR-0007): password, TLS key
 * passphrase and CONNECT authentication data, resolved in main at wire time.
 */
import { type MqttSecretField, mqttBoundSecretHandleId } from '@shared/protocol/broker-secret-id';
import type { SecretValue } from '@shared/secrets/secret-ref';
import { describeSecretHandle, unwrapSecretValueMain } from '../../security/secret-handle-store';

const MISSING_SECRET: Record<MqttSecretField, string> = {
  password: 'Stored MQTT password is missing — re-enter it.',
  'tls-passphrase': 'Stored TLS key passphrase is missing — re-enter it.',
  'auth-data': 'Stored MQTT authentication data is missing — re-enter it.',
};

/**
 * Resolve one MQTT credential. A handle resolves only when it is the one bound
 * to THIS connection's field (deterministic id derived from the connection
 * id), so a crafted connect payload cannot send another feature's stored
 * secret to an arbitrary broker. Unresolvable → explicit error.
 */
export function resolveMqttSecret(
  connectionId: string,
  field: MqttSecretField,
  value: SecretValue
): string {
  if (typeof value === 'object' && value.kind === 'handle') {
    if (value.id !== mqttBoundSecretHandleId(connectionId, field)) {
      throw new Error('This stored secret is not available to this MQTT connection.');
    }
    if (!describeSecretHandle(value.id)) throw new Error(MISSING_SECRET[field]);
  }
  const plaintext = unwrapSecretValueMain(value);
  if (plaintext === undefined) throw new Error(MISSING_SECRET[field]);
  return plaintext;
}
