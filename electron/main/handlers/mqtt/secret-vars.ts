/**
 * Desktop secret `{{vars}}` for MQTT (#890). The renderer keeps a desktop-secret
 * token literal and passes its SecretRef; main substitutes it here right before
 * the wire and keeps the plaintext in the connection's redactor, which scrubs
 * every event, ack and error sent back to the renderer.
 *
 * Connect: broker URL, username, client id, Will topic and text payload.
 * Publish / request: topic, text payload, user property names and values,
 * content type and response topic. Each substituted config is validated again
 * with its IPC schema (a value must not, say, add a wildcard to a topic).
 */
import type { z } from 'zod';
import {
  type MqttConnectConfig,
  MqttConnectSchema,
  MqttPublishSchema,
  MqttRequestSchema,
} from '../../ipc/ipc-validators';
import {
  redactBase64,
  redactDeep,
  resolveSecretSubstitution,
  type SecretSubstitution,
  secretVariableError,
} from '../../security/secret-substitution';
import type { GrowingSecretRedactor, SecretRedactor } from '../../security/ws-handshake-auth';
import type { toMessageEvent } from './wire';

type MqttSchema = typeof MqttConnectSchema | typeof MqttPublishSchema | typeof MqttRequestSchema;

/** Re-validate a substituted config with its own schema; the error is redacted. */
function revalidate<S extends MqttSchema>(
  schema: S,
  value: z.infer<S>,
  redact: SecretRedactor
): z.infer<S> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data as z.infer<S>;
  throw new Error(redact(parsed.error.issues[0]?.message ?? 'Invalid value'));
}

const textPayload = (payload: string, encoding: string | undefined, sub: SecretSubstitution) =>
  encoding === 'base64' ? payload : sub.text(payload);

/**
 * The connect config with its secret variables substituted (and dropped), the
 * plaintext added to `redactor`. A config without any is returned unchanged.
 */
export async function materializeMqttConnect(
  cfg: MqttConnectConfig,
  redactor: GrowingSecretRedactor
): Promise<MqttConnectConfig> {
  const { secretVariables, ...rest } = cfg;
  if (!secretVariables) return cfg;
  let sub: SecretSubstitution;
  try {
    sub = await resolveSecretSubstitution(secretVariables);
  } catch (err) {
    throw new Error(secretVariableError(err));
  }
  const out: MqttConnectConfig = {
    ...rest,
    brokerUrl: sub.text(cfg.brokerUrl),
    clientId: sub.text(cfg.clientId),
    ...(cfg.username !== undefined ? { username: sub.text(cfg.username) } : {}),
    ...(cfg.lwt
      ? {
          lwt: {
            ...cfg.lwt,
            topic: sub.text(cfg.lwt.topic),
            payload: textPayload(cfg.lwt.payload, cfg.lwt.payloadEncoding, sub),
          },
        }
      : {}),
  };
  redactor.add(sub.secrets);
  return revalidate(MqttConnectSchema, out, redactor.redact);
}

type SendConfig = z.infer<typeof MqttPublishSchema> | z.infer<typeof MqttRequestSchema>;

/** The slice of a live connection that scrubs its sends. */
export interface MqttSendHost {
  redactor: GrowingSecretRedactor;
}

type Prepared<C> = { ok: true; cfg: C } | { ok: false; error: string };

/** Per connection: the last send still on its way to `client.publish`. */
const queues = new WeakMap<MqttSendHost, { chain: Promise<unknown>; pending: number }>();

async function materializeSend<C extends SendConfig>(
  cfg: C,
  redactor: GrowingSecretRedactor
): Promise<C> {
  const { secretVariables, ...rest } = cfg;
  if (!secretVariables) return cfg;
  let sub: SecretSubstitution;
  try {
    sub = await resolveSecretSubstitution(secretVariables);
  } catch (err) {
    throw new Error(secretVariableError(err));
  }
  const out = {
    ...rest,
    topic: sub.text(cfg.topic),
    payload: textPayload(cfg.payload, cfg.payloadEncoding, sub),
    ...(cfg.userProperties ? { userProperties: sub.deep(cfg.userProperties) } : {}),
    ...(cfg.contentType !== undefined ? { contentType: sub.text(cfg.contentType) } : {}),
    ...(cfg.responseTopic !== undefined ? { responseTopic: sub.text(cfg.responseTopic) } : {}),
  } as C;
  // Added before the send: an instant echo must already be scrubbed.
  redactor.add(sub.secrets);
  const schema = 'requestId' in cfg ? MqttRequestSchema : MqttPublishSchema;
  return revalidate(schema as MqttSchema, out as never, redactor.redact) as C;
}

/**
 * Substitute a publish / request in send order. A plain send with none queued
 * ahead is returned synchronously (unchanged); otherwise it waits for the sends
 * before it, so the caller must publish synchronously once this settles.
 * Errors are redacted.
 */
export function prepareMqttSend<C extends SendConfig>(
  host: MqttSendHost,
  cfg: C
): Prepared<C> | Promise<Prepared<C>> {
  const queue = queues.get(host) ?? { chain: Promise.resolve(), pending: 0 };
  if (!cfg.secretVariables && queue.pending === 0) return { ok: true, cfg };
  queues.set(host, queue);
  queue.pending += 1;
  const run = () =>
    materializeSend(cfg, host.redactor).then(
      (out): Prepared<C> => ({ ok: true, cfg: out }),
      (err: unknown): Prepared<C> => ({
        ok: false,
        error: host.redactor.redact(err instanceof Error ? err.message : String(err)),
      })
    );
  const ready = queue.chain.then(run, run);
  // Settles just before the caller's continuation: the next send starts after.
  queue.chain = ready.then(() => {
    queue.pending -= 1;
  });
  return ready;
}

type MessageEvent = ReturnType<typeof toMessageEvent>;

/** Scrub an inbound PUBLISH (text or base64 payload / correlation, properties). */
export function redactMqttMessage(event: MessageEvent, redactor: GrowingSecretRedactor) {
  if (!redactor.active) return event;
  const { redact } = redactor;
  const bytes = (value: string, encoding: string) =>
    encoding === 'base64' ? redactBase64(value, redact) : redact(value);
  return {
    ...event,
    topic: redact(event.topic),
    payload: bytes(event.payload, event.payloadEncoding),
    ...(event.userProperties ? { userProperties: redactDeep(event.userProperties, redact) } : {}),
    ...(event.contentType ? { contentType: redact(event.contentType) } : {}),
    ...(event.responseTopic ? { responseTopic: redact(event.responseTopic) } : {}),
    ...(event.correlationData !== undefined
      ? {
          correlationData: bytes(event.correlationData, event.correlationDataEncoding ?? 'utf8'),
        }
      : {}),
  };
}

/** Scrub any other renderer-bound payload (status events, acks, outcomes). */
export function redactMqttPayload<T>(payload: T, redactor: GrowingSecretRedactor): T {
  return redactor.active ? redactDeep(payload, redactor.redact) : payload;
}
