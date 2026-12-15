import type { ScriptResult } from '@shared/scripts/script-executor';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSocketIOStore } from '@/features/socketio/store/useSocketIOStore';
import {
  createEventAssertionRunner,
  eventArgsBody,
  socketIoEventAdapter,
  startEventAssertionWatcher,
  stopEventAssertionWatcher,
} from '../eventAssertions';

const store = () => useSocketIOStore.getState();
const events = (id: string) => store().connections[id]?.events ?? [];
const ok = (): ScriptResult => ({ success: true, logs: [], errors: [], variables: {}, tests: [] });

describe('eventArgsBody', () => {
  it('serialises the args array, falling back to string forms', () => {
    expect(eventArgsBody([{ a: 1 }, 'x'])).toBe('[{"a":1},"x"]');
    expect(eventArgsBody([])).toBe('[]');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(eventArgsBody([circular, 2n])).toBe('["[object Object]","2"]');
  });
});

describe('socketIoEventAdapter', () => {
  let id: string;

  beforeEach(() => {
    id = store().createConnection('http://localhost:3000');
  });

  afterEach(() => {
    store().removeConnection(id);
  });

  it('evaluates received events only, with the args and event name', async () => {
    const contexts: unknown[] = [];
    const runner = createEventAssertionRunner(() => ({
      initialize: async () => {},
      eval: vi.fn(async (_s, ctx) => {
        contexts.push(ctx?.response);
        return ok();
      }),
      dispose: vi.fn(),
    }));
    store().updateConnectionField(id, 'messageAssertion', { enabled: true, script: 'x' });
    runner.sync(store().connections);
    store().addEvents(id, [
      { direction: 'sent', eventName: 'ping', args: [] },
      { direction: 'received', eventName: 'pong', args: [{ ok: true }] },
      { direction: 'ack', eventName: '<ack>', args: [] },
      { direction: 'system', eventName: 'connect', args: [] },
    ]);
    runner.sync(store().connections);
    await runner.idle(id);
    expect(contexts).toEqual([
      expect.objectContaining({ body: '[{"ok":true}]', headers: { event: 'pong' } }),
    ]);
    const [sent, received, ack] = events(id);
    expect(sent?.assertion).toBeUndefined();
    expect(received?.assertion?.status).toBe('passed');
    expect(ack?.assertion).toBeUndefined();
    runner.disposeAll();
  });

  it('drops a result for an event that was cleared meanwhile', () => {
    const before = store().connections;
    socketIoEventAdapter.setResult(id, 'gone', { status: 'passed', tests: [], errors: [] });
    expect(store().connections).toBe(before);
  });

  it('runs a real QuickJS script against the event', async () => {
    const runner = createEventAssertionRunner();
    store().updateConnectionField(id, 'messageAssertion', {
      enabled: true,
      script: `pm.test('chat event', () => {
        pm.expect(pm.response.headers.get('event')).to.equal('chat');
        pm.expect(pm.response.json()[0].text).to.equal('hi');
      });`,
    });
    runner.sync(store().connections);
    store().addEvent(id, { direction: 'received', eventName: 'chat', args: [{ text: 'hi' }] });
    store().addEvent(id, { direction: 'received', eventName: 'other', args: [{ text: 'hi' }] });
    runner.sync(store().connections);
    await runner.idle(id);
    const [chat, other] = events(id);
    expect(chat?.assertion?.status).toBe('passed');
    expect(other?.assertion?.status).toBe('failed');
    runner.disposeAll();
  }, 20_000);
});

describe('startEventAssertionWatcher', () => {
  afterEach(() => stopEventAssertionWatcher());

  it('is idempotent and re-syncs on connection changes', () => {
    const runner = startEventAssertionWatcher();
    expect(startEventAssertionWatcher()).toBe(runner);
    const sync = vi.spyOn(runner, 'sync');
    const id = store().createConnection();
    expect(sync).toHaveBeenCalled();
    store().removeConnection(id);
  });
});
