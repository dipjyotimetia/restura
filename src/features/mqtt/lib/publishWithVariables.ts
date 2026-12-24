/**
 * MQTT publish with `{{var}}` resolution (#974).
 *
 * Topic, payload, the optional MQTT 5 string properties and user property
 * names and values are resolved
 * through the shared streaming resolver (same scopes as HTTP) at publish time.
 * Unresolved tokens are warned about in the message log and secret values are
 * masked in the logged copy; templates themselves are never rewritten. A
 * desktop secret variable (SecretRef) stays a token in every field but a hex /
 * base64 payload, and Electron main resolves it right before the wire (#890).
 */

import { type MqttPublishExtras, mqttManager } from '@/features/mqtt/lib/mqttManager';
import { encodeMqttPayload, type MqttPayloadFormat } from '@/features/mqtt/lib/mqttPayload';
import { useMqttStore } from '@/features/mqtt/store/useMqttStore';
import type { MqttPublishTemplate } from '@/lib/shared/streaming/messageTemplates';
import {
  formatUnresolvedWarning,
  getActiveStreamingVariableScope,
  pickSecretVariables,
  type ResolvedStreamingText,
  resolveStreamingText,
  type StreamingVariableScope,
} from '@/lib/shared/streaming/messageVariables';

export type PublishInput = Omit<MqttPublishTemplate, 'id' | 'name'>;

/** Composer-only publish options (not part of saved templates). */
export interface PublishOptions {
  /** How the payload text is written (default Text). */
  format?: MqttPayloadFormat;
  messageExpiryInterval?: number;
  payloadFormatIndicator?: boolean;
  topicAlias?: number;
  /** UTF-8 correlation token (publish) — request mode generates one when empty. */
  correlationData?: string;
  /** MQTT 5 request/response: wait for the correlated reply. */
  request?: { requestId: string; timeoutMs: number };
}

function logError(connectionId: string, topic: string, input: PublishInput, msg: string): void {
  useMqttStore.getState().addMessage(connectionId, {
    direction: 'system',
    topic,
    payload: msg,
    qos: input.qos,
    retain: input.retain,
    error: msg,
  });
}

export async function publishWithVariables(
  connectionId: string,
  input: PublishInput,
  scope: StreamingVariableScope = getActiveStreamingVariableScope(),
  options: PublishOptions = {}
): Promise<{ ok: true } | { ok: false; error: string; cancelled?: true }> {
  // MQTT runs only on desktop, where main resolves desktop secret tokens.
  const resolve = (text: string, deferSecrets = true) =>
    resolveStreamingText(text, scope, { deferSecrets });
  const topic = resolve(input.topic);
  // Hex / base64 text becomes bytes here, so a token there cannot reach main.
  const format = options.format ?? 'text';
  const payload = resolve(input.payload, format === 'text' || format === 'json');
  const contentType = input.contentType !== undefined ? resolve(input.contentType) : undefined;
  const responseTopic =
    input.responseTopic !== undefined ? resolve(input.responseTopic) : undefined;

  const userPropertyResults: ResolvedStreamingText[] = [];
  let userProperties: Record<string, string> | undefined;
  let userPropertiesDisplay: Record<string, string> | undefined;
  if (input.userProperties) {
    userProperties = {};
    userPropertiesDisplay = {};
    for (const [name, value] of Object.entries(input.userProperties)) {
      const resolvedName = resolve(name);
      const resolvedValue = resolve(value);
      userPropertyResults.push(resolvedName, resolvedValue);
      userProperties[resolvedName.wire] = resolvedValue.wire;
      userPropertiesDisplay[resolvedName.display] = resolvedValue.display;
    }
  }
  const userPropertiesUsedSecret = userPropertyResults.some((r) => r.usedSecret);
  const results = [topic, payload, contentType, responseTopic, ...userPropertyResults].filter(
    (r): r is ResolvedStreamingText => r !== undefined
  );
  const refusal = results.find((r) => r.refusal)?.refusal;
  if (refusal) {
    logError(connectionId, topic.display, input, `Not sent: ${refusal}`);
    return { ok: false, error: `Not sent: ${refusal}` };
  }
  const deferred = [...new Set(results.flatMap((r) => r.secretRefs))];

  const unresolved = [...new Set(results.flatMap((r) => r.unresolved))];
  if (unresolved.length > 0) {
    useMqttStore.getState().addMessage(connectionId, {
      direction: 'system',
      topic: topic.display,
      payload: formatUnresolvedWarning(unresolved),
      qos: input.qos,
      retain: input.retain,
    });
  }

  let encoded: ReturnType<typeof encodeMqttPayload>;
  try {
    encoded = encodeMqttPayload(payload.wire, format);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logError(connectionId, topic.display, input, msg);
    return { ok: false, error: msg };
  }

  const extras: MqttPublishExtras = {
    ...(encoded.payloadEncoding === 'base64' ? { payloadEncoding: 'base64' as const } : {}),
    ...(contentType?.wire ? { contentType: contentType.wire } : {}),
    ...(responseTopic?.wire ? { responseTopic: responseTopic.wire } : {}),
    ...(userProperties ? { userProperties } : {}),
    ...(options.messageExpiryInterval !== undefined
      ? { messageExpiryInterval: options.messageExpiryInterval }
      : {}),
    ...(options.payloadFormatIndicator !== undefined
      ? { payloadFormatIndicator: options.payloadFormatIndicator }
      : {}),
    ...(options.correlationData
      ? { correlationData: options.correlationData, correlationDataEncoding: 'utf8' as const }
      : {}),
    ...(deferred.length > 0 ? { secretVariables: pickSecretVariables(scope, deferred) } : {}),
  };
  const display =
    topic.usedSecret || payload.usedSecret || userPropertiesUsedSecret
      ? {
          display: {
            topic: topic.display,
            payload: payload.display,
            ...(userPropertiesUsedSecret ? { userProperties: userPropertiesDisplay } : {}),
          },
        }
      : {};

  if (options.request) {
    const result = await mqttManager.request({
      connectionId,
      requestId: options.request.requestId,
      timeoutMs: options.request.timeoutMs,
      topic: topic.wire,
      payload: encoded.payload,
      qos: input.qos,
      retain: input.retain,
      ...extras,
      ...display,
    });
    if (result.success) return { ok: true };
    const error = result.error ?? 'Request failed';
    return { ok: false, error, ...(result.cancelled ? { cancelled: true } : {}) };
  }

  return mqttManager.publish({
    connectionId,
    topic: topic.wire,
    payload: encoded.payload,
    qos: input.qos,
    retain: input.retain,
    ...(options.topicAlias !== undefined ? { topicAlias: options.topicAlias } : {}),
    ...extras,
    ...display,
  });
}
