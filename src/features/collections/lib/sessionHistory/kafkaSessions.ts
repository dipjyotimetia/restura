import { kafkaPresetFromConnection } from '@/features/kafka/lib/kafkaPreset';
import { useKafkaStore } from '@/features/kafka/store/useKafkaStore';
import { directionOf, trackConnectionSessions } from './trackConnectionSessions';

/** Kafka sessions in History (#904); see `trackConnectionSessions`. */
export function trackKafkaSessions(): () => void {
  return trackConnectionSessions({
    store: useKafkaStore,
    status: (conn) => conn.status,
    messages: (conn) => conn.messages,
    toMessage: (m) => {
      const direction = directionOf(m.direction);
      if (!direction) return null;
      const payload = m.valueEncoding === 'base64' ? `[base64] ${m.value}` : (m.value ?? '');
      return { direction, label: m.topic, payload, timestamp: m.timestamp };
    },
    snapshot: (conn, name) => kafkaPresetFromConnection(conn, name),
    fallbackName: 'Kafka session',
  });
}
