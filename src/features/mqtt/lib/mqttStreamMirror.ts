/** Mirrors MQTT log rows into the unified console and the stream timeline. */
import type { ConsoleFrame } from '@/store/useConsoleStore';
import { emitStreamEvent } from '@/store/useStreamTimelineStore';
import type { MqttMessage, MqttMessageDirection } from '../store/useMqttStore';

function frameDirection(direction: MqttMessageDirection): 'out' | 'in' | 'system' {
  return direction === 'sent' ? 'out' : direction === 'received' ? 'in' : 'system';
}

export function toConsoleFrame(connectionId: string, m: MqttMessage): Omit<ConsoleFrame, 'id'> {
  return {
    timestamp: m.timestamp,
    protocol: 'mqtt',
    direction: frameDirection(m.direction),
    connectionId,
    label: m.topic,
    payload: m.payload ?? '',
  };
}

export function emitMqttTimeline(connectionId: string, m: MqttMessage): void {
  emitStreamEvent({
    ts: m.timestamp,
    protocol: 'mqtt',
    connectionId,
    direction: frameDirection(m.direction),
    kind: m.error ? 'error' : undefined,
    label: m.topic,
    payload: m.payload ?? '',
    meta: { qos: m.qos, retain: m.retain, contentType: m.contentType, packetId: m.packetId },
  });
}
