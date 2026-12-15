/**
 * `{{var}}` resolution for the MQTT connect fields — broker URL, username,
 * client id and the last-will topic / payload (#984, #890) — and subscribe
 * topic filters (#984, XC-8). Publishes resolve in `publishWithVariables`.
 * Stored values stay unresolved; unresolved tokens are sent literally and
 * flagged on the connection's transcript. A desktop secret variable in a
 * connect field is resolved by Electron main (#890); subscribe filters are
 * not (a token there is flagged and sent literally).
 */

import type { SecretValue } from '@shared/secrets/secret-ref';
import { mqttManager } from '@/features/mqtt/lib/mqttManager';
import { type MqttConnection, useMqttStore } from '@/features/mqtt/store/useMqttStore';
import {
  formatUnresolvedWarning,
  getActiveStreamingVariableScope,
  pickSecretVariables,
  resolveStreamingText,
  type StreamingVariableScope,
} from '@/lib/shared/streaming/messageVariables';

function warnUnresolved(connectionId: string, names: readonly string[]): void {
  if (names.length === 0) return;
  useMqttStore.getState().addMessage(connectionId, {
    direction: 'system',
    topic: '',
    payload: formatUnresolvedWarning(names),
    qos: 0,
    retain: false,
  });
}

export function resolveMqttText(
  connectionId: string,
  text: string,
  scope: StreamingVariableScope = getActiveStreamingVariableScope()
): string {
  const resolved = resolveStreamingText(text, scope);
  warnUnresolved(connectionId, resolved.unresolved);
  return resolved.wire;
}

export interface ResolvedMqttConnect {
  /** The connection with its connect-time fields resolved, for this connect only. */
  connection: MqttConnection;
  /** SecretRefs for the desktop secret tokens left in those fields (#890). */
  secretVariables?: Record<string, SecretValue>;
  /** Set when a value spelled a desktop secret token: the connect is refused. */
  refusal?: string;
}

/**
 * Resolve the connect-time fields: the stored connection keeps its `{{var}}`
 * templates. A desktop secret variable (SecretRef) stays a token for Electron
 * main to resolve at connect time (#890; MQTT runs only on desktop). One
 * warning lists every unresolved name.
 */
export function resolveMqttConnect(
  connection: MqttConnection,
  scope: StreamingVariableScope = getActiveStreamingVariableScope()
): ResolvedMqttConnect {
  const unresolved = new Set<string>();
  const deferred = new Set<string>();
  let refusal: string | undefined;
  const resolve = (text: string) => {
    const resolved = resolveStreamingText(text, scope, { deferSecrets: true });
    for (const name of resolved.unresolved) unresolved.add(name);
    for (const name of resolved.secretRefs) deferred.add(name);
    refusal ??= resolved.refusal;
    return resolved.wire;
  };
  const resolved: MqttConnection = {
    ...connection,
    brokerUrl: resolve(connection.brokerUrl),
    clientId: resolve(connection.clientId),
    ...(connection.username !== undefined ? { username: resolve(connection.username) } : {}),
    ...(connection.lwt
      ? {
          lwt: {
            ...connection.lwt,
            topic: resolve(connection.lwt.topic),
            payload: resolve(connection.lwt.payload),
          },
        }
      : {}),
  };
  warnUnresolved(connection.id, [...unresolved]);
  return {
    connection: resolved,
    ...(deferred.size > 0 ? { secretVariables: pickSecretVariables(scope, deferred) } : {}),
    ...(refusal ? { refusal } : {}),
  };
}

/** Connect with the fields resolved; a refused connect is logged, not dialled. */
export async function connectMqttWithVariables(
  connection: MqttConnection,
  scope: StreamingVariableScope = getActiveStreamingVariableScope()
): Promise<void> {
  const { connection: resolved, secretVariables, refusal } = resolveMqttConnect(connection, scope);
  if (refusal) {
    const payload = `Not connected: ${refusal}`;
    useMqttStore.getState().addMessage(connection.id, {
      direction: 'system',
      topic: '',
      payload,
      qos: 0,
      retain: false,
      error: payload,
    });
    return;
  }
  if (secretVariables) await mqttManager.connect(resolved, secretVariables);
  else await mqttManager.connect(resolved);
}
