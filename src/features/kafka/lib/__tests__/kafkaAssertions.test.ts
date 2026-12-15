import type { ScriptResult } from '@shared/scripts/script-executor';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type KafkaMessage, useKafkaStore } from '@/features/kafka/store/useKafkaStore';
import {
  createKafkaAssertionRunner,
  kafkaAssertionHeaders,
  kafkaRecordAdapter,
  startKafkaAssertionWatcher,
  stopKafkaAssertionWatcher,
} from '../kafkaAssertions';

const store = () => useKafkaStore.getState();
const messages = (id: string) => store().connections[id]?.messages ?? [];
const ok = (): ScriptResult => ({ success: true, logs: [], errors: [], variables: {}, tests: [] });

const record = (patch: Partial<KafkaMessage> = {}): KafkaMessage => ({
  id: 'r1',
  direction: 'received',
  topic: 'orders',
  value: '{"id":7}',
  timestamp: 0,
  ...patch,
});

describe('kafkaAssertionHeaders', () => {
  it('has only the topic when nothing else is known', () => {
    expect(kafkaAssertionHeaders(record())).toEqual({ 'kafka-topic': 'orders' });
  });

  it('merges record headers with kafka-* metadata, metadata winning', () => {
    expect(
      kafkaAssertionHeaders(
        record({
          partition: 0,
          offset: '42',
          key: 'k1',
          tombstone: true,
          headers: { trace: 'abc', 'kafka-topic': 'spoofed' },
        })
      )
    ).toEqual({
      trace: 'abc',
      'kafka-topic': 'orders',
      'kafka-partition': '0',
      'kafka-offset': '42',
      'kafka-key': 'k1',
      'kafka-tombstone': 'true',
    });
  });
});

describe('kafkaRecordAdapter', () => {
  let id: string;

  beforeEach(() => {
    id = store().createConnection();
  });

  afterEach(() => {
    store().removeConnection(id);
  });

  it('gives a tombstone an empty body', () => {
    expect(kafkaRecordAdapter.toResponse(record({ tombstone: true, value: 'x' })).body).toBe('');
    expect(kafkaRecordAdapter.toResponse(record()).body).toBe('{"id":7}');
  });

  it('evaluates consumed records only', async () => {
    const contexts: unknown[] = [];
    const runner = createKafkaAssertionRunner(() => ({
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
      { direction: 'sent', topic: 'orders', value: 'out' },
      { direction: 'received', topic: 'orders', value: 'in', partition: 1, offset: '9' },
      { direction: 'system', topic: '', value: 'subscribed' },
    ]);
    runner.sync(store().connections);
    await runner.idle(id);
    expect(contexts).toEqual([
      expect.objectContaining({
        body: 'in',
        statusText: 'record',
        headers: { 'kafka-topic': 'orders', 'kafka-partition': '1', 'kafka-offset': '9' },
      }),
    ]);
    const [sent, received, system] = messages(id);
    expect(sent?.assertion).toBeUndefined();
    expect(received?.assertion?.status).toBe('passed');
    expect(system?.assertion).toBeUndefined();
    runner.disposeAll();
  });

  it('drops a result for a record that was cleared meanwhile', () => {
    const before = store().connections;
    kafkaRecordAdapter.setResult(id, 'gone', { status: 'passed', tests: [], errors: [] });
    expect(store().connections).toBe(before);
  });

  it('runs a real QuickJS script against the record', async () => {
    const runner = createKafkaAssertionRunner();
    store().updateConnection(id, {
      messageAssertion: {
        enabled: true,
        script: `pm.test('keyed order', () => {
          pm.expect(pm.response.headers.get('kafka-key')).to.equal('k1');
          pm.expect(pm.response.json().id).to.equal(7);
        });`,
      },
    });
    runner.sync(store().connections);
    store().addMessage(id, {
      direction: 'received',
      topic: 'orders',
      key: 'k1',
      value: '{"id":7}',
    });
    store().addMessage(id, {
      direction: 'received',
      topic: 'orders',
      key: 'k2',
      value: '{"id":7}',
    });
    runner.sync(store().connections);
    await runner.idle(id);
    const [match, other] = messages(id);
    expect(match?.assertion?.status).toBe('passed');
    expect(other?.assertion?.status).toBe('failed');
    runner.disposeAll();
  }, 20_000);
});

describe('startKafkaAssertionWatcher', () => {
  afterEach(() => stopKafkaAssertionWatcher());

  it('is idempotent and re-syncs on connection changes', () => {
    const runner = startKafkaAssertionWatcher();
    expect(startKafkaAssertionWatcher()).toBe(runner);
    const sync = vi.spyOn(runner, 'sync');
    const id = store().createConnection();
    expect(sync).toHaveBeenCalled();
    store().removeConnection(id);
  });
});
