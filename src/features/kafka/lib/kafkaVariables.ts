/**
 * `{{var}}` resolution for Kafka sends (#984, XC-8).
 *
 * Brokers and the SASL username (at connect), consume topics / group id (at
 * subscribe) and the produced record — topic, key, value and header
 * names/values — resolve through the shared streaming resolver (same scopes as
 * HTTP) at send time.
 * Presets and drafts are stored unresolved; nothing is written back. Values of
 * secret variables are masked in the transcript copy, and unresolved tokens
 * are flagged as a system message (they are sent literally, like MQTT/WS).
 * A desktop secret variable (SecretRef) stays a token in the brokers, the SASL
 * username and every produced text field (not a Base64 key / value), and
 * Electron main resolves it right before the wire (#890). Kafka is
 * desktop-only, so such tokens are always deferred.
 */

import type { SecretValue } from '@shared/secrets/secret-ref';
import { kafkaManager } from '@/features/kafka/lib/kafkaManager';
import {
  isKafkaPasswordSasl,
  type KafkaAuth,
  useKafkaStore,
} from '@/features/kafka/store/useKafkaStore';
import {
  formatUnresolvedWarning,
  getActiveStreamingVariableScope,
  pickSecretVariables,
  type ResolvedStreamingText,
  resolveStreamingText,
  type StreamingVariableScope,
} from '@/lib/shared/streaming/messageVariables';

export interface ResolvedList {
  values: string[];
  unresolved: string[];
}

const DEFER = { deferSecrets: true } as const;

/** The SecretRefs for the desktop secret tokens left in `results`, if any. */
function deferredSecrets(
  results: ReadonlyArray<ResolvedStreamingText | undefined>,
  scope: StreamingVariableScope
): { secretVariables?: Record<string, SecretValue>; refusal?: string } {
  const refusal = results.find((r) => r?.refusal)?.refusal;
  if (refusal) return { refusal };
  const names = new Set(results.flatMap((r) => r?.secretRefs ?? []));
  return names.size > 0 ? { secretVariables: pickSecretVariables(scope, names) } : {};
}

function collectUnresolved(results: ReadonlyArray<ResolvedStreamingText | undefined>): string[] {
  return [...new Set(results.flatMap((r) => (r ? r.unresolved : [])))];
}

/** Resolve every entry of a string list (brokers, topics). */
export function resolveKafkaList(
  values: readonly string[],
  scope: StreamingVariableScope = getActiveStreamingVariableScope()
): ResolvedList {
  const resolved = values.map((v) => resolveStreamingText(v, scope));
  return { values: resolved.map((r) => r.wire), unresolved: collectUnresolved(resolved) };
}

/**
 * Connect-time fields with `{{var}}` resolved for this connect only: the
 * bootstrap brokers and the SASL username (PLAIN / SCRAM). The stored
 * connection keeps its templates; the SASL secret itself is a main-side handle.
 */
export function resolveKafkaConnectFields<
  T extends { bootstrapBrokers: string[]; auth: KafkaAuth },
>(
  connection: T,
  scope: StreamingVariableScope = getActiveStreamingVariableScope()
): {
  connection: T;
  unresolved: string[];
  secretVariables?: Record<string, SecretValue>;
  refusal?: string;
} {
  const brokers = connection.bootstrapBrokers.map((v) => resolveStreamingText(v, scope, DEFER));
  const bootstrapBrokers = brokers.map((r) => r.wire);
  const { sasl } = connection.auth;
  const username = isKafkaPasswordSasl(sasl)
    ? resolveStreamingText(sasl.username, scope, DEFER)
    : undefined;
  const results = [...brokers, username];
  return {
    connection: {
      ...connection,
      bootstrapBrokers,
      ...(username && isKafkaPasswordSasl(sasl)
        ? { auth: { ...connection.auth, sasl: { ...sasl, username: username.wire } } }
        : {}),
    },
    unresolved: collectUnresolved(results),
    ...deferredSecrets(results, scope),
  };
}

/** Flag unresolved tokens on a connection's transcript (no-op when none). */
export function warnUnresolved(connectionId: string, topic: string, names: string[]): void {
  if (names.length === 0) return;
  const value = formatUnresolvedWarning(names);
  useKafkaStore.getState().addMessage(connectionId, { direction: 'system', topic, value });
}

export type KafkaProduceInput = Parameters<typeof kafkaManager.produce>[0];

/**
 * Produce with `{{var}}` resolution. `json` / `keyJson` substitute JSON-aware
 * inside the value / key (a value containing quotes stays one string literal).
 */
export function produceWithVariables(
  input: KafkaProduceInput,
  options: { json?: boolean; keyJson?: boolean } = {},
  scope: StreamingVariableScope = getActiveStreamingVariableScope()
): ReturnType<typeof kafkaManager.produce> {
  const topic = resolveStreamingText(input.topic, scope, DEFER);
  // Base64 text is decoded to bytes in main, so a token there cannot be resolved.
  const key =
    input.key !== undefined
      ? resolveStreamingText(input.key, scope, {
          json: options.keyJson === true,
          deferSecrets: input.keyEncoding !== 'base64',
        })
      : undefined;
  const value =
    input.value !== null
      ? resolveStreamingText(input.value, scope, {
          json: options.json === true,
          deferSecrets: input.valueEncoding !== 'base64',
        })
      : undefined;
  const headers = Object.entries(input.headers ?? {}).map(([k, v]) => ({
    key: resolveStreamingText(k, scope, DEFER),
    value: resolveStreamingText(v, scope, DEFER),
  }));
  const results = [topic, key, value, ...headers.flatMap((h) => [h.key, h.value])];
  const deferred = deferredSecrets(results, scope);
  if (deferred.refusal) {
    const error = `Not sent: ${deferred.refusal}`;
    useKafkaStore.getState().addMessage(input.connectionId, {
      direction: 'system',
      topic: topic.display,
      value: error,
      error,
    });
    return Promise.resolve({ ok: false, error });
  }

  warnUnresolved(input.connectionId, topic.display, collectUnresolved(results));

  const usedSecret = results.some((r) => r?.usedSecret);
  const toRecord = (pick: 'wire' | 'display') =>
    Object.fromEntries(headers.map((h) => [h.key[pick], h.value[pick]]));

  return kafkaManager.produce({
    ...input,
    topic: topic.wire,
    ...(key ? { key: key.wire } : {}),
    value: value ? value.wire : null,
    ...(input.headers ? { headers: toRecord('wire') } : {}),
    ...(deferred.secretVariables
      ? {
          secrets: {
            secretVariables: deferred.secretVariables,
            secretJson: { key: options.keyJson === true, value: options.json === true },
          },
        }
      : {}),
    ...(usedSecret
      ? {
          display: {
            ...(key ? { key: key.display } : {}),
            ...(value ? { value: value.display } : {}),
            ...(input.headers ? { headers: toRecord('display') } : {}),
          },
        }
      : {}),
  });
}
