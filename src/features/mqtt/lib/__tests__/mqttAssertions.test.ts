import type { ScriptResult } from '@shared/scripts/script-executor';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type MqttMessage, useMqttStore } from '@/features/mqtt/store/useMqttStore';
import {
  createMqttAssertionRunner,
  mqttAssertionHeaders,
  mqttMessageAdapter,
  startMqttAssertionWatcher,
  stopMqttAssertionWatcher,
} from '../mqttAssertions';

const store = () => useMqttStore.getState();
const messages = (id: string) => store().connections[id]?.messages ?? [];
const ok = (): ScriptResult => ({ success: true, logs: [], errors: [], variables: {}, tests: [] });

const message = (patch: Partial<MqttMessage> = {}): MqttMessage => ({
  id: 'm1',
  direction: 'received',
  topic: 'sensors/1',
  qos: 1,
  retain: false,
  payload: '{"t":21}',
  timestamp: 0,
  ...patch,
});

describe('mqttAssertionHeaders', () => {
  it('exposes topic, qos and retain', () => {
    expect(mqttAssertionHeaders(message())).toEqual({
      topic: 'sensors/1',
      qos: '1',
      retain: 'false',
    });
  });

  it('adds the MQTT 5 content type and the base64 marker when present', () => {
    expect(
      mqttAssertionHeaders(
        message({ retain: true, contentType: 'application/json', payloadEncoding: 'base64' })
      )
    ).toEqual({
      topic: 'sensors/1',
      qos: '1',
      retain: 'true',
      'content-type': 'application/json',
      'payload-encoding': 'base64',
    });
    expect(mqttAssertionHeaders(message({ payloadEncoding: 'utf8' }))).not.toHaveProperty(
      'payload-encoding'
    );
  });
});

describe('mqttMessageAdapter', () => {
  let id: string;

  beforeEach(() => {
    id = store().createConnection();
  });

  afterEach(() => {
    store().removeConnection(id);
  });

  it('evaluates received messages only, with the payload and topic', async () => {
    const contexts: unknown[] = [];
    const runner = createMqttAssertionRunner(() => ({
      initialize: async () => {},
      eval: vi.fn(async (_s, ctx) => {
        contexts.push(ctx?.response);
        return ok();
      }),
      dispose: vi.fn(),
    }));
    store().updateConnection(id, { messageAssertion: { enabled: true, script: 'x' } });
    runner.sync(store().connections);
    store().addMessages(id, [
      { direction: 'sent', topic: 'a', qos: 0, retain: false, payload: 'out' },
      { direction: 'received', topic: 'b', qos: 2, retain: true, payload: 'in' },
      { direction: 'system', topic: '', qos: 0, retain: false, payload: 'connected' },
    ]);
    runner.sync(store().connections);
    await runner.idle(id);
    expect(contexts).toEqual([
      expect.objectContaining({
        body: 'in',
        statusText: 'message',
        headers: { topic: 'b', qos: '2', retain: 'true' },
      }),
    ]);
    const [sent, received, system] = messages(id);
    expect(sent?.assertion).toBeUndefined();
    expect(received?.assertion?.status).toBe('passed');
    expect(system?.assertion).toBeUndefined();
    runner.disposeAll();
  });

  it('drops a result for a message that was cleared meanwhile', () => {
    const before = store().connections;
    mqttMessageAdapter.setResult(id, 'gone', { status: 'passed', tests: [], errors: [] });
    expect(store().connections).toBe(before);
  });

  it('runs a real QuickJS script against the message', async () => {
    const runner = createMqttAssertionRunner();
    store().updateConnection(id, {
      messageAssertion: {
        enabled: true,
        script: `pm.test('warm', () => {
          pm.expect(pm.response.headers.get('topic')).to.equal('sensors/1');
          pm.expect(pm.response.json().t).to.be.above(20);
        });`,
      },
    });
    runner.sync(store().connections);
    store().addMessage(id, {
      direction: 'received',
      topic: 'sensors/1',
      qos: 0,
      retain: false,
      payload: '{"t":21}',
    });
    store().addMessage(id, {
      direction: 'received',
      topic: 'sensors/1',
      qos: 0,
      retain: false,
      payload: '{"t":3}',
    });
    runner.sync(store().connections);
    await runner.idle(id);
    const [warm, cold] = messages(id);
    expect(warm?.assertion?.status).toBe('passed');
    expect(cold?.assertion?.status).toBe('failed');
    runner.disposeAll();
  }, 20_000);
});

describe('startMqttAssertionWatcher', () => {
  afterEach(() => stopMqttAssertionWatcher());

  it('is idempotent and re-syncs on connection changes', () => {
    const runner = startMqttAssertionWatcher();
    expect(startMqttAssertionWatcher()).toBe(runner);
    const sync = vi.spyOn(runner, 'sync');
    const id = store().createConnection();
    expect(sync).toHaveBeenCalled();
    store().removeConnection(id);
  });
});
