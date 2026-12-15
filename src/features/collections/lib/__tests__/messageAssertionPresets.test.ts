import { kafkaRequestSchema, mqttRequestSchema } from '@shared/schemas/broker';
import { socketIoRequestSchema } from '@shared/schemas/stream-preset';
import { beforeEach, describe, expect, it } from 'vitest';
import { applyKafkaPreset, kafkaPresetFromConnection } from '@/features/kafka/lib/kafkaPreset';
import { useKafkaStore } from '@/features/kafka/store/useKafkaStore';
import { applyMqttPreset, mqttPresetFromConnection } from '@/features/mqtt/lib/mqttPreset';
import { useMqttStore } from '@/features/mqtt/store/useMqttStore';
import {
  applySocketIoPreset,
  socketIoPresetFromConnection,
} from '@/features/socketio/lib/socketioPreset';
import { useSocketIOStore } from '@/features/socketio/store/useSocketIOStore';

/** Saved items carry the per-message assertion config of a streaming connection (#936). */

const config = { enabled: true, script: "pm.test('ok', () => {})" };

describe('message assertion presets (#936)', () => {
  beforeEach(() => {
    useSocketIOStore.setState({ connections: {}, activeConnectionId: null, connectionByTabId: {} });
    useMqttStore.setState({ connections: {}, activeConnectionId: null, connectionByTabId: {} });
    useKafkaStore.setState({ connections: {}, activeConnectionId: null, connectionByTabId: {} });
  });

  it('Socket.IO: saves, validates and applies the config; omits it when unset', () => {
    const store = useSocketIOStore.getState();
    const bare = store.createConnection('http://localhost:3000');
    expect(
      socketIoPresetFromConnection(useSocketIOStore.getState().connections[bare]!, 'A', 'a')
    ).not.toHaveProperty('messageAssertion');

    store.updateConnectionField(bare, 'messageAssertion', config);
    const preset = socketIoPresetFromConnection(
      useSocketIOStore.getState().connections[bare]!,
      'B',
      'b'
    );
    expect(preset.messageAssertion).toEqual(config);
    expect(socketIoRequestSchema.safeParse(preset).success).toBe(true);

    const target = store.createConnection();
    applySocketIoPreset(target, preset);
    expect(useSocketIOStore.getState().connections[target]?.messageAssertion).toEqual(config);

    const untouched = store.createConnection();
    applySocketIoPreset(untouched, { ...preset, messageAssertion: undefined });
    expect(useSocketIOStore.getState().connections[untouched]?.messageAssertion).toBeUndefined();
  });

  it('MQTT: saves, validates and applies the config; omits it when unset', () => {
    const store = useMqttStore.getState();
    const bare = store.createConnection();
    expect(
      mqttPresetFromConnection(useMqttStore.getState().connections[bare]!, 'A', 'a')
    ).not.toHaveProperty('messageAssertion');

    store.updateConnection(bare, { messageAssertion: config });
    const preset = mqttPresetFromConnection(useMqttStore.getState().connections[bare]!, 'B', 'b');
    expect(preset.messageAssertion).toEqual(config);
    expect(mqttRequestSchema.safeParse(preset).success).toBe(true);

    const target = store.createConnection();
    applyMqttPreset(target, preset);
    expect(useMqttStore.getState().connections[target]?.messageAssertion).toEqual(config);

    const untouched = store.createConnection();
    applyMqttPreset(untouched, { ...preset, messageAssertion: undefined });
    expect(useMqttStore.getState().connections[untouched]?.messageAssertion).toBeUndefined();
  });

  it('Kafka: saves, validates and applies the config; omits it when unset', () => {
    const store = useKafkaStore.getState();
    const bare = store.createConnection();
    expect(
      kafkaPresetFromConnection(useKafkaStore.getState().connections[bare]!, 'A', 'a')
    ).not.toHaveProperty('messageAssertion');

    store.updateConnection(bare, { messageAssertion: config });
    const preset = kafkaPresetFromConnection(useKafkaStore.getState().connections[bare]!, 'B', 'b');
    expect(preset.messageAssertion).toEqual(config);
    expect(kafkaRequestSchema.safeParse(preset).success).toBe(true);

    const target = store.createConnection();
    applyKafkaPreset(target, preset);
    expect(useKafkaStore.getState().connections[target]?.messageAssertion).toEqual(config);

    const untouched = store.createConnection();
    applyKafkaPreset(untouched, { ...preset, messageAssertion: undefined });
    expect(useKafkaStore.getState().connections[untouched]?.messageAssertion).toBeUndefined();
  });

  it('rejects a malformed config in a saved item', () => {
    const bad = { messageAssertion: { enabled: 'yes', script: 1 } };
    const id = useMqttStore.getState().createConnection();
    const preset = mqttPresetFromConnection(useMqttStore.getState().connections[id]!, 'C', 'c');
    expect(mqttRequestSchema.safeParse({ ...preset, ...bad }).success).toBe(false);
  });
});
