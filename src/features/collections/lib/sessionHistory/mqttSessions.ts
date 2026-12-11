import { mqttPresetFromConnection } from '@/features/mqtt/lib/mqttPreset';
import { useMqttStore } from '@/features/mqtt/store/useMqttStore';
import { directionOf, trackConnectionSessions, withoutTemplates } from './trackConnectionSessions';

/** Mqtt sessions in History (#904); see `trackConnectionSessions`. */
export function trackMqttSessions(): () => void {
  return trackConnectionSessions({
    store: useMqttStore,
    status: (conn) => conn.status,
    messages: (conn) => conn.messages,
    toMessage: (m) => {
      const direction = directionOf(m.direction);
      if (!direction) return null;
      const payload = m.payloadEncoding === 'base64' ? `[base64] ${m.payload}` : m.payload;
      return { direction, label: m.topic, payload, timestamp: m.timestamp };
    },
    snapshot: (conn, name) => withoutTemplates(mqttPresetFromConnection(conn, name)),
    fallbackName: 'MQTT session',
  });
}
