/**
 * Desktop secret `{{vars}}` for Kafka (#890). The renderer keeps a
 * desktop-secret token literal and passes its SecretRef; main substitutes it
 * here right before the wire and keeps the plaintext in the connection's
 * redactor, which scrubs what goes back to the renderer.
 *
 * Connect: bootstrap brokers and the SASL username. Produce: topic, key, value
 * (UTF-8 or schema JSON text; JSON-aware when the renderer resolved it so) and
 * header names / values. The substituted config is validated again with the
 * strict IPC schema, so a value cannot smuggle in, say, an invalid broker.
 */

import {
  type KafkaConnectConfig,
  KafkaConnectSchema,
  type KafkaProduceConfig,
  KafkaProduceSchema,
  mapKafkaConnectTemplate,
  mapKafkaProduceTemplate,
} from '../../ipc/ipc-validators';
import {
  redactBase64,
  redactDeep,
  resolveSecretSubstitution,
  type SecretSubstitution,
  secretVariableError,
} from '../../security/secret-substitution';
import {
  createGrowingSecretRedactor,
  type GrowingSecretRedactor,
  type SecretRedactor,
} from '../../security/ws-handshake-auth';
import { kafkaErrorMessage } from './kafka-error-message';

async function substitution(
  secretVariables: NonNullable<KafkaConnectConfig['secretVariables']>
): Promise<SecretSubstitution> {
  try {
    return await resolveSecretSubstitution(secretVariables);
  } catch (err) {
    throw new Error(secretVariableError(err));
  }
}

function strict<T>(
  schema: typeof KafkaConnectSchema | typeof KafkaProduceSchema,
  value: unknown,
  redact: SecretRedactor
): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data as T;
  throw new Error(redact(parsed.error.issues[0]?.message ?? 'Invalid value'));
}

/** The connect config with its secret variables substituted (and dropped). */
export async function materializeKafkaConnect(
  cfg: KafkaConnectConfig,
  redactor: GrowingSecretRedactor
): Promise<KafkaConnectConfig> {
  const { secretVariables, ...rest } = cfg;
  if (!secretVariables) return cfg;
  const sub = await substitution(secretVariables);
  const out = mapKafkaConnectTemplate(rest, (text) => sub.text(text));
  redactor.add(sub.secrets);
  return strict<KafkaConnectConfig>(KafkaConnectSchema, out, redactor.redact);
}

/** The produce config with its secret variables substituted (and dropped). */
export async function materializeKafkaProduce(
  cfg: KafkaProduceConfig,
  redactor: GrowingSecretRedactor = createGrowingSecretRedactor()
): Promise<KafkaProduceConfig> {
  const { secretVariables, secretJson, ...rest } = cfg;
  if (!secretVariables) return rest;
  const sub = await substitution(secretVariables);
  const out = mapKafkaProduceTemplate(rest, (text, field) =>
    sub.text(text, {
      json: (field === 'key' && secretJson?.key) || (field === 'value' && secretJson?.value),
    })
  );
  // Added before the send: an instant echo must already be scrubbed.
  redactor.add(sub.secrets);
  return strict<KafkaProduceConfig>(KafkaProduceSchema, out, redactor.redact);
}

/** A consumed record bound for the renderer, scrubbed (text, Base64 bytes, headers). */
export interface KafkaConsumedEvent {
  topic: string;
  key?: string;
  keyEncoding?: string;
  value: string;
  valueEncoding: string;
  headers: Record<string, string>;
  binaryHeaders: Array<{ key: string; value: string }>;
}

export function redactKafkaMessage<E extends KafkaConsumedEvent>(
  event: E,
  redactor: GrowingSecretRedactor | undefined
): E {
  if (!redactor?.active) return event;
  const { redact } = redactor;
  const bytes = (text: string, encoding: string | undefined) =>
    encoding === 'base64' ? redactBase64(text, redact) : redact(text);
  return {
    ...event,
    topic: redact(event.topic),
    ...(event.key !== undefined ? { key: bytes(event.key, event.keyEncoding) } : {}),
    value: bytes(event.value, event.valueEncoding),
    headers: redactDeep(event.headers, redact),
    binaryHeaders: event.binaryHeaders.map((header) => ({
      key: redactBase64(header.key, redact),
      value: redactBase64(header.value, redact),
    })),
  };
}

/** Scrub an error message or result for a connection that used secret variables. */
export function redactKafka<T>(value: T, redactor: GrowingSecretRedactor | undefined): T {
  return redactor?.active ? redactDeep(value, redactor.redact) : value;
}

/** An error for the renderer from a connection that may have used secret variables. */
export function kafkaError(entry: { redactor?: GrowingSecretRedactor }, err: unknown): string {
  return redactKafka(kafkaErrorMessage(err), entry.redactor);
}
