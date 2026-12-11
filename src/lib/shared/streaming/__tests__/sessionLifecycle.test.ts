import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AttemptTokens,
  type DesktopConnectSteps,
  type IpcConnectResult,
  SessionLifecycle,
  SUPERSEDED_CONNECT_ERROR,
} from '../sessionLifecycle';
import { createFakeEventBridge } from './fakeEventBridge';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function hookRegistry() {
  const listeners: ((id: string) => void)[] = [];
  return {
    register: (listener: (id: string) => void) => {
      listeners.push(listener);
    },
    notify: (id: string) => {
      for (const l of listeners) l(id);
    },
  };
}

function newSession(overrides: { maxBuffered?: number } = {}) {
  const batches: { id: string; batch: string[] }[] = [];
  const dropped: { id: string; count: number }[] = [];
  const cleared = hookRegistry();
  const beforeAppend = hookRegistry();
  const session = new SessionLifecycle<string>({
    sink: (id, batch) => batches.push({ id, batch }),
    flushIntervalMs: 100,
    maxBuffered: overrides.maxBuffered,
    onDrop: (id, count) => dropped.push({ id, count }),
    onMessagesCleared: cleared.register,
    onBeforeAppend: beforeAppend.register,
  });
  return { session, batches, dropped, cleared, beforeAppend };
}

/** Steps that record every call, in order, with a dial the test settles. */
function recordingSteps(overrides: Partial<DesktopConnectSteps<string>> = {}) {
  const log: string[] = [];
  const steps: DesktopConnectSteps<string> = {
    connectionId: 'c1',
    setStatus: (status) => log.push(`status:${status}`),
    logError: (message) => log.push(`error:${message}`),
    resolve: async () => 'payload',
    resolveError: 'resolve fallback',
    missingError: 'missing material',
    bind: () => log.push('bind'),
    unbind: () => log.push('unbind'),
    dial: async (payload) => {
      log.push(`dial:${payload}`);
      return { success: true };
    },
    dialError: 'dial fallback',
    onConnected: () => log.push('connected'),
    ...overrides,
  };
  return { steps, log };
}

describe('AttemptTokens', () => {
  it('keeps only the newest attempt per id current', () => {
    const tokens = new AttemptTokens();
    const first = tokens.begin('a');
    const other = tokens.begin('b');
    expect(first.isCurrent()).toBe(true);
    const second = tokens.begin('a');
    expect(first.isCurrent()).toBe(false);
    expect(second.isCurrent()).toBe(true);
    expect(other.isCurrent()).toBe(true);
    expect(second.connectionId).toBe('a');
  });

  it('invalidate makes every outstanding token for that id stale', () => {
    const tokens = new AttemptTokens();
    const a = tokens.begin('a');
    const b = tokens.begin('b');
    tokens.invalidate('a');
    expect(a.isCurrent()).toBe(false);
    expect(b.isCurrent()).toBe(true);
    // A token begun after the invalidation is current again.
    expect(tokens.begin('a').isCurrent()).toBe(true);
  });
});

describe('SessionLifecycle inbound buffer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('coalesces pushes into one sink call per interval, per connection', () => {
    const { session, batches } = newSession();
    session.push('a', '1');
    session.push('a', '2');
    session.push('b', 'x');
    expect(batches).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(batches).toEqual([
      { id: 'a', batch: ['1', '2'] },
      { id: 'b', batch: ['x'] },
    ]);
  });

  it('flush delivers pending items at once', () => {
    const { session, batches } = newSession();
    session.push('a', '1');
    session.flush('a');
    expect(batches).toEqual([{ id: 'a', batch: ['1'] }]);
    vi.advanceTimersByTime(100);
    expect(batches).toHaveLength(1);
  });

  it('drops pending items when the store clears the log', () => {
    const { session, batches, cleared } = newSession();
    session.push('a', '1');
    cleared.notify('a');
    vi.advanceTimersByTime(100);
    expect(batches).toEqual([]);
  });

  it('flushes pending items before the store appends a row', () => {
    const { session, batches, beforeAppend } = newSession();
    session.push('a', '1');
    beforeAppend.notify('a');
    expect(batches).toEqual([{ id: 'a', batch: ['1'] }]);
  });

  it('keeps only the newest maxBuffered items and reports the rest as dropped', () => {
    const { session, batches, dropped } = newSession({ maxBuffered: 2 });
    for (const item of ['1', '2', '3', '4']) session.push('a', item);
    session.flush('a');
    expect(batches).toEqual([{ id: 'a', batch: ['3', '4'] }]);
    expect(dropped).toEqual([
      { id: 'a', count: 1 },
      { id: 'a', count: 1 },
    ]);
  });
});

describe('SessionLifecycle.channels', () => {
  const channels = (id: string) => ({ message: `x:message:${id}`, close: `x:close:${id}` });

  it('drains the inbound buffer before detaching by default', () => {
    const fake = createFakeEventBridge();
    const { session, batches } = newSession();
    const binder = session.channels({ bridge: () => fake.bridge, channels });
    binder.bind('a', { message: (p) => session.push('a', String(p)) });
    fake.emit('x:message:a', 'late');
    binder.unbind('a');
    expect(batches).toEqual([{ id: 'a', batch: ['late'] }]);
    expect(fake.boundChannels()).toEqual([]);
  });

  it('leaves the buffer alone when drainOnUnbind is false', () => {
    const fake = createFakeEventBridge();
    const { session, batches } = newSession();
    const binder = session.channels({
      bridge: () => fake.bridge,
      channels,
      drainOnUnbind: false,
    });
    session.push('a', 'pending');
    binder.unbind('a');
    expect(batches).toEqual([]);
  });
});

describe('SessionLifecycle.connectDesktop', () => {
  it('runs status, resolve, bind, dial and onConnected in order', async () => {
    const { session } = newSession();
    const { steps, log } = recordingSteps();
    await expect(session.connectDesktop(steps)).resolves.toEqual({ ok: true });
    expect(log).toEqual(['status:connecting', 'bind', 'dial:payload', 'connected']);
  });

  it('reports a resolve failure without binding', async () => {
    const { session } = newSession();
    const { steps, log } = recordingSteps({
      resolve: async () => {
        throw new Error('keychain locked');
      },
    });
    await expect(session.connectDesktop(steps)).resolves.toEqual({
      ok: false,
      error: 'keychain locked',
    });
    expect(log).toEqual(['status:connecting', 'status:disconnected', 'error:keychain locked']);
  });

  it('uses the resolve fallback when something other than an Error is thrown', async () => {
    const { session } = newSession();
    const { steps } = recordingSteps({ resolve: () => Promise.reject('nope') });
    await expect(session.connectDesktop(steps)).resolves.toEqual({
      ok: false,
      error: 'resolve fallback',
    });
  });

  it('reports missing material when resolve returns null', async () => {
    const { session } = newSession();
    const { steps, log } = recordingSteps({ resolve: async () => null });
    await expect(session.connectDesktop(steps)).resolves.toEqual({
      ok: false,
      error: 'missing material',
    });
    expect(log).toEqual(['status:connecting', 'status:disconnected', 'error:missing material']);
  });

  it('unbinds after a rejected dial', async () => {
    const { session } = newSession();
    const { steps, log } = recordingSteps({
      dial: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    await expect(session.connectDesktop(steps)).resolves.toEqual({
      ok: false,
      error: 'ECONNREFUSED',
    });
    expect(log).toEqual([
      'status:connecting',
      'bind',
      'status:disconnected',
      'error:ECONNREFUSED',
      'unbind',
    ]);
  });

  it('unbinds after an unsuccessful dial, falling back to dialError', async () => {
    const { session } = newSession();
    const { steps, log } = recordingSteps({ dial: async () => ({ success: false }) });
    await expect(session.connectDesktop(steps)).resolves.toEqual({
      ok: false,
      error: 'dial fallback',
    });
    expect(log.slice(-3)).toEqual(['status:disconnected', 'error:dial fallback', 'unbind']);
  });

  it('a connect superseded during resolve touches nothing more', async () => {
    const { session } = newSession();
    const gate = deferred<string | null>();
    const { steps, log } = recordingSteps({ resolve: () => gate.promise });
    const first = session.connectDesktop(steps);
    session.attempts.begin('c1');
    gate.resolve('payload');
    await expect(first).resolves.toEqual({ ok: false, error: SUPERSEDED_CONNECT_ERROR });
    expect(log).toEqual(['status:connecting']);
  });

  it('a failed resolve after a disconnect is reported as superseded, not logged', async () => {
    const { session } = newSession();
    const gate = deferred<string | null>();
    const { steps, log } = recordingSteps({ resolve: () => gate.promise });
    const first = session.connectDesktop(steps);
    session.attempts.invalidate('c1');
    gate.reject(new Error('late'));
    await expect(first).resolves.toEqual({ ok: false, error: SUPERSEDED_CONNECT_ERROR });
    expect(log).toEqual(['status:connecting']);
  });

  it('a dial result that arrives after a newer connect neither connects nor unbinds', async () => {
    const { session } = newSession();
    const gates = [deferred<IpcConnectResult>(), deferred<IpcConnectResult>()];
    let call = 0;
    const { steps, log } = recordingSteps({
      dial: () => {
        const gate = gates[call++];
        if (!gate) throw new Error('unexpected dial');
        return gate.promise;
      },
    });
    const first = session.connectDesktop(steps);
    await vi.waitFor(() => expect(call).toBe(1));
    const second = session.connectDesktop(steps);
    await vi.waitFor(() => expect(call).toBe(2));

    gates[0]!.resolve({ success: false, error: 'stale failure' });
    await expect(first).resolves.toEqual({ ok: false, error: SUPERSEDED_CONNECT_ERROR });
    expect(log).not.toContain('unbind');
    expect(log).not.toContain('error:stale failure');

    gates[1]!.resolve({ success: true });
    await expect(second).resolves.toEqual({ ok: true });
    expect(log.filter((l) => l === 'connected')).toHaveLength(1);
  });

  it('ignores a rejected dial from a superseded attempt', async () => {
    const { session } = newSession();
    const gate = deferred<IpcConnectResult>();
    let dialed = false;
    const { steps, log } = recordingSteps({
      dial: () => {
        dialed = true;
        return gate.promise;
      },
    });
    const first = session.connectDesktop(steps);
    await vi.waitFor(() => expect(dialed).toBe(true));
    session.attempts.invalidate('c1');
    gate.reject(new Error('socket hang up'));
    await expect(first).resolves.toEqual({ ok: false, error: SUPERSEDED_CONNECT_ERROR });
    expect(log).toEqual(['status:connecting', 'bind']);
  });
});

describe('SessionLifecycle.disconnectDesktop', () => {
  it('invalidates an in-flight connect before asking main to disconnect', async () => {
    const { session } = newSession();
    const gate = deferred<string | null>();
    const { steps, log } = recordingSteps({ resolve: () => gate.promise });
    const connecting = session.connectDesktop(steps);
    const order: string[] = [];
    await session.disconnectDesktop('c1', {
      disconnect: async () => {
        order.push('ipc');
      },
      settle: () => order.push('settle'),
    });
    gate.resolve('payload');
    await expect(connecting).resolves.toEqual({ ok: false, error: SUPERSEDED_CONNECT_ERROR });
    expect(order).toEqual(['ipc', 'settle']);
    expect(log).not.toContain('bind');
  });

  it('settles even when the disconnect IPC rejects, and still rejects', async () => {
    const { session } = newSession();
    const settle = vi.fn();
    await expect(
      session.disconnectDesktop('c1', {
        disconnect: () => Promise.reject(new Error('IPC gone')),
        settle,
      })
    ).rejects.toThrow('IPC gone');
    expect(settle).toHaveBeenCalledOnce();
  });
});
