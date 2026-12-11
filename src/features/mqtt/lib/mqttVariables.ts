/**
 * `{{var}}` resolution for the MQTT connect fields — broker URL, username,
 * client id and the last-will topic / payload (#984, #890) — and subscribe
 * topic filters (#984, XC-8). Publishes resolve in `publishWithVariables`.
 * Stored values stay unresolved; unresolved tokens are sent literally and
 * flagged on the connection's transcript.
 */

import { type MqttConnection, useMqttStore } from '@/features/mqtt/store/useMqttStore';
import {
  formatUnresolvedWarning,
  getActiveStreamingVariableScope,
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

/**
 * The connection with its connect-time fields resolved, for this connect only:
 * the stored connection keeps its `{{var}}` templates. One warning lists every
 * unresolved name.
 */
export function resolveMqttConnectFields(
  connection: MqttConnection,
  scope: StreamingVariableScope = getActiveStreamingVariableScope()
): MqttConnection {
  const unresolved = new Set<string>();
  const resolve = (text: string) => {
    const resolved = resolveStreamingText(text, scope);
    for (const name of resolved.unresolved) unresolved.add(name);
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
  return resolved;
}
