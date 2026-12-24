import type { ScriptResult } from '@shared/scripts/script-executor';
import { describe, expect, it, vi } from 'vitest';
import type { MessageAssertionResult } from '../messageAssertionState';
import {
  createMessageAssertionWatcher,
  type ExecutorFactory,
  MAX_MESSAGE_ASSERTION_BYTES,
  MAX_PENDING_MESSAGE_ASSERTIONS,
  type MessageAssertionAdapter,
  MessageAssertionRunner,
} from '../messageAssertions';

interface Msg {
  id: string;
  dir: 'in' | 'out';
  body: string;
  meta?: Record<string, string>;
  size?: number;
}
interface Conn {
  config?: { enabled: boolean; script: string };
  log: Msg[];
}

const ok = (): ScriptResult => ({ success: true, logs: [], errors: [], variables: {}, tests: [] });

function setup(evalImpl: () => Promise<ScriptResult> = async () => ok()) {
  const results = new Map<string, MessageAssertionResult>();
  const contexts: Array<Parameters<ReturnType<ExecutorFactory>['eval']>[1]> = [];
  const factory: ExecutorFactory = () => ({
    initialize: async () => {},
    eval: vi.fn(async (_script, ctx) => {
      contexts.push(ctx);
      return evalImpl();
    }),
    dispose: vi.fn(),
  });
  const adapter: MessageAssertionAdapter<Conn, Msg> = {
    noun: 'record',
    requestName: 'Test record',
    config: (c) => c.config,
    messages: (c) => c.log,
    isReceived: (m) => m.dir === 'in',
    toResponse: (m) => ({
      body: m.body,
      ...(m.meta ? { headers: m.meta } : {}),
      ...(m.size !== undefined ? { size: m.size } : {}),
    }),
    setResult: (_conn, id, result) => results.set(id, result),
  };
  return { runner: new MessageAssertionRunner(adapter, factory), results, contexts };
}

const enabled = { enabled: true, script: 'pm.test()' };

describe('MessageAssertionRunner (adapter contract)', () => {
  it('binds the adapter body, headers, noun and request name into the sandbox', async () => {
    const { runner, contexts } = setup();
    const conn: Conn = { config: enabled, log: [] };
    runner.sync({ c: conn });
    conn.log = [
      { id: '1', dir: 'in', body: '{"a":1}', meta: { topic: 't' } },
      { id: '2', dir: 'out', body: 'sent' },
      { id: '3', dir: 'in', body: 'plain' },
    ];
    runner.sync({ c: conn });
    await runner.idle('c');
    expect(contexts).toHaveLength(2);
    expect(contexts[0]?.response).toMatchObject({
      body: '{"a":1}',
      headers: { topic: 't' },
      statusText: 'record',
      size: 7,
    });
    expect(contexts[0]?.info).toEqual({ requestName: 'Test record', eventName: 'test' });
    expect(contexts[1]?.response?.headers).toEqual({});
  });

  it('uses the adapter size for the cap and names the noun in skip notices', async () => {
    const { runner, results } = setup();
    const conn: Conn = { config: enabled, log: [] };
    runner.sync({ c: conn });
    conn.log = [{ id: 'big', dir: 'in', body: 'x', size: MAX_MESSAGE_ASSERTION_BYTES + 1 }];
    runner.sync({ c: conn });
    await runner.idle('c');
    expect(results.get('big')?.errors).toEqual(['Skipped: record larger than 256 KB']);
  });

  it('bounds the queue per connection', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { runner, results } = setup(async () => {
      await gate;
      return ok();
    });
    const conn: Conn = { config: enabled, log: [] };
    runner.sync({ c: conn });
    conn.log = Array.from({ length: MAX_PENDING_MESSAGE_ASSERTIONS + 1 }, (_, i) => ({
      id: `m${i}`,
      dir: 'in' as const,
      body: 'b',
    }));
    runner.sync({ c: conn });
    expect(results.get(`m${MAX_PENDING_MESSAGE_ASSERTIONS}`)?.errors).toEqual([
      'Skipped: record assertion queue is full',
    ]);
    release();
    await runner.idle('c');
    expect(results.get('m0')?.status).toBe('passed');
  });

  it('reports an executor that fails to initialise, also after a recreate', async () => {
    const results = new Map<string, MessageAssertionResult>();
    let made = 0;
    const factory: ExecutorFactory = () => {
      made++;
      return {
        initialize: () => Promise.reject(new Error(`init ${made} failed`)),
        eval: vi.fn(async () => ok()),
        dispose: vi.fn(),
      };
    };
    const runner = new MessageAssertionRunner<Conn, Msg>(
      {
        noun: 'record',
        requestName: 'r',
        config: (c) => c.config,
        messages: (c) => c.log,
        isReceived: () => true,
        toResponse: (m) => ({ body: m.body }),
        setResult: (_c, id, result) => results.set(id, result),
      },
      factory
    );
    const conn: Conn = { config: enabled, log: [] };
    runner.sync({ c: conn });
    conn.log = [
      { id: 'a', dir: 'in', body: '1' },
      { id: 'b', dir: 'in', body: '2' },
    ];
    runner.sync({ c: conn });
    await runner.idle('c');
    expect(results.get('a')?.errors).toEqual(['init 1 failed']);
    // The failure recreated the executor; its initialisation failed too.
    expect(results.get('b')?.errors).toEqual(['init 2 failed']);
    runner.disposeAll();
  });

  it('reports a non-Error throw and a failure without an errors list', async () => {
    let call = 0;
    const { runner, results } = setup(async () => {
      call++;
      if (call === 1) throw 'plain string';
      return { ...ok(), success: false, errors: undefined } as unknown as ScriptResult;
    });
    const conn: Conn = { config: enabled, log: [] };
    runner.sync({ c: conn });
    conn.log = [
      { id: 'a', dir: 'in', body: '1' },
      { id: 'b', dir: 'in', body: '2' },
    ];
    runner.sync({ c: conn });
    await runner.idle('c');
    expect(results.get('a')?.errors).toEqual(['plain string']);
    expect(results.get('b')?.status).toBeDefined();
    runner.disposeAll();
  });

  it('stops a running evaluation at once when the assertion is switched off', async () => {
    let fail: (error: Error) => void = () => undefined;
    const order: string[] = [];
    const results: string[] = [];
    const runner = new MessageAssertionRunner<Conn, Msg>(
      {
        noun: 'record',
        requestName: 'r',
        config: (c) => c.config,
        messages: (c) => c.log,
        isReceived: () => true,
        toResponse: (msg) => ({ body: msg.body }),
        setResult: (_c, id) => results.push(id),
      },
      () => ({
        initialize: async () => {},
        eval: () =>
          new Promise<ScriptResult>((_, reject) => {
            fail = reject;
          }),
        stop: () => {
          order.push('stop');
          fail(new Error('stopped'));
        },
        dispose: () => order.push('dispose'),
      })
    );
    const conn: Conn = { config: enabled, log: [] };
    runner.sync({ c: conn });
    conn.log = [{ id: '1', dir: 'in', body: 'x' }];
    runner.sync({ c: conn });
    const idle = runner.idle('c');
    await new Promise((resolve) => setTimeout(resolve, 0));
    runner.sync({ c: { ...conn, config: { ...enabled, enabled: false } } });
    await idle;
    await Promise.resolve();
    expect(order).toEqual(['stop', 'dispose']);
    expect(results).toEqual([]);
  });

  it('drops the result of an evaluation that finishes or throws after dispose', async () => {
    for (const outcome of ['resolve', 'reject'] as const) {
      const ctl: { finish?: () => void } = {};
      const { runner, results } = setup(
        () =>
          new Promise<ScriptResult>((resolve, reject) => {
            ctl.finish = () => (outcome === 'resolve' ? resolve(ok()) : reject(new Error('late')));
          })
      );
      const conn: Conn = { config: enabled, log: [] };
      runner.sync({ c: conn });
      conn.log = [{ id: 'a', dir: 'in', body: '1' }];
      runner.sync({ c: conn });
      const tail = runner.idle('c');
      await vi.waitFor(() => expect(ctl.finish).toBeDefined());
      runner.dispose('c');
      ctl.finish?.();
      await tail;
      expect(results.has('a')).toBe(false);
    }
  });

  it('forgets ids that rolled out of a capped log', async () => {
    const { runner, results } = setup();
    const conn: Conn = { config: enabled, log: [] };
    runner.sync({ c: conn });
    // A capped log keeps the newest entry only; the seen-set is compacted.
    for (let i = 0; i < 120; i++) {
      conn.log = [{ id: `m${i}`, dir: 'in', body: 'b' }];
      runner.sync({ c: conn });
    }
    await runner.idle('c');
    expect(results.size).toBe(120);
    runner.disposeAll();
  });

  it('disposes the session of a connection that left the store', async () => {
    const { runner } = setup();
    runner.sync({ c: { config: enabled, log: [] } });
    runner.sync({});
    await expect(runner.idle('c')).resolves.toBeUndefined();
  });
});

describe('createMessageAssertionWatcher', () => {
  it('syncs on connection-map changes only and tears down on stop', () => {
    let state = { connections: {} as Record<string, Conn>, other: 0 };
    const listeners = new Set<(s: typeof state) => void>();
    const store = {
      getState: () => state,
      subscribe: (l: (s: typeof state) => void) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    };
    const emit = (next: typeof state) => {
      state = next;
      for (const l of listeners) l(state);
    };
    const runner = { sync: vi.fn(), disposeAll: vi.fn() };
    const watcher = createMessageAssertionWatcher(
      store,
      (s) => s.connections,
      () => runner
    );

    expect(watcher.start()).toBe(runner);
    expect(watcher.start()).toBe(runner);
    expect(runner.sync).toHaveBeenCalledTimes(1);
    emit({ ...state, other: 1 });
    expect(runner.sync).toHaveBeenCalledTimes(1);
    emit({ ...state, connections: {} });
    expect(runner.sync).toHaveBeenCalledTimes(2);

    watcher.stop();
    expect(runner.disposeAll).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
    watcher.stop();
    expect(runner.disposeAll).toHaveBeenCalledTimes(1);
  });
});
