import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type CollectionSyncGateDeps,
  type CollectionSyncGateState,
  startCollectionSyncGateSync,
  whenCollectionSyncGateReady,
} from '../collectionSyncGate';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A controllable world: settings hydration, flag load, opt-in and flag values. */
function world(initial: Partial<CollectionSyncGateState> = {}) {
  const settings = deferred();
  const flags = deferred();
  const state = { optIn: false, flag: true, ...initial };
  const optInListeners = new Set<() => void>();
  const flagListeners = new Set<() => void>();
  const pushes: CollectionSyncGateState[] = [];
  let pushResult: () => Promise<unknown> = async () => ({ ok: true });
  const deps: CollectionSyncGateDeps = {
    setGate: (next) => {
      pushes.push(next);
      return pushResult();
    },
    waitForSettings: () => settings.promise,
    waitForFlags: () => flags.promise,
    readOptIn: () => state.optIn,
    readFlag: () => state.flag,
    subscribeOptIn: (cb) => {
      optInListeners.add(cb);
      return () => optInListeners.delete(cb);
    },
    subscribeFlags: (cb) => {
      flagListeners.add(cb);
      return () => flagListeners.delete(cb);
    },
  };
  return {
    deps,
    pushes,
    settings,
    flags,
    setPushResult: (fn: () => Promise<unknown>) => {
      pushResult = fn;
    },
    setOptIn(value: boolean) {
      state.optIn = value;
      for (const cb of optInListeners) cb();
    },
    setFlag(value: boolean) {
      state.flag = value;
      for (const cb of flagListeners) cb();
    },
    listenerCount: () => optInListeners.size + flagListeners.size,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('collection sync gate push (renderer → main)', () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
    vi.useRealTimers();
  });

  it('pushes nothing until settings have hydrated and flags have loaded, then pushes once', async () => {
    const w = world({ optIn: true, flag: true });
    stop = startCollectionSyncGateSync({ deps: w.deps });
    await flush();
    expect(w.pushes).toEqual([]);
    w.settings.resolve();
    await flush();
    expect(w.pushes).toEqual([]);
    w.flags.resolve();
    await vi.waitFor(() => expect(w.pushes).toEqual([{ optIn: true, flag: true }]));
  });

  it('the startup gate is ready only once the first push has been answered', async () => {
    const w = world({ optIn: true });
    const answer = deferred<unknown>();
    w.setPushResult(() => answer.promise);
    stop = startCollectionSyncGateSync({ deps: w.deps });
    let ready = false;
    void whenCollectionSyncGateReady().then(() => {
      ready = true;
    });
    w.settings.resolve();
    w.flags.resolve();
    await vi.waitFor(() => expect(w.pushes).toHaveLength(1));
    await flush();
    expect(ready).toBe(false);
    answer.resolve({ ok: true });
    await vi.waitFor(() => expect(ready).toBe(true));
  });

  it('a failed push still releases startup (fails open like the flags), never deadlocks', async () => {
    const w = world();
    w.setPushResult(async () => {
      throw new Error('No handler registered');
    });
    stop = startCollectionSyncGateSync({ deps: w.deps });
    w.settings.resolve();
    w.flags.resolve();
    await expect(whenCollectionSyncGateReady()).resolves.toBeUndefined();
  });

  it('retries a rejected push (rate limit, IPC error) a bounded number of times', async () => {
    const w = world({ optIn: true });
    let failures = 1;
    w.setPushResult(async () => {
      if (failures-- > 0) throw new Error('Rate limit exceeded');
      return { ok: true };
    });
    stop = startCollectionSyncGateSync({ deps: w.deps, pushRetryDelayMs: 1 });
    w.settings.resolve();
    w.flags.resolve();
    await whenCollectionSyncGateReady();
    // One failure, then the retry lands.
    expect(w.pushes).toEqual([
      { optIn: true, flag: true },
      { optIn: true, flag: true },
    ]);
  });

  it('gives up after 3 tries, then re-sends the same state on the next change event', async () => {
    const w = world({ optIn: true });
    w.setPushResult(async () => {
      throw new Error('No handler registered');
    });
    stop = startCollectionSyncGateSync({ deps: w.deps, pushRetryDelayMs: 1 });
    w.settings.resolve();
    w.flags.resolve();
    await whenCollectionSyncGateReady();
    expect(w.pushes).toHaveLength(3);
    await flush();
    expect(w.pushes).toHaveLength(3);
    // Main never confirmed it: the state is not "already sent".
    w.setPushResult(async () => ({ ok: true }));
    w.setOptIn(true);
    await vi.waitFor(() => expect(w.pushes).toHaveLength(4));
    w.setOptIn(true);
    await flush();
    expect(w.pushes).toHaveLength(4);
  });

  it('does not wait forever for flags: pushes the fail-open value after the wait', async () => {
    vi.useFakeTimers();
    const w = world({ optIn: true, flag: true });
    stop = startCollectionSyncGateSync({ deps: w.deps, flagWaitMs: 1000 });
    w.settings.resolve();
    await vi.advanceTimersByTimeAsync(999);
    expect(w.pushes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(w.pushes).toEqual([{ optIn: true, flag: true }]);
  });

  it('pushes again on every change of the opt-in or the kill switch, and only on a change', async () => {
    const w = world({ optIn: false, flag: true });
    const onGateChange = vi.fn();
    stop = startCollectionSyncGateSync({ deps: w.deps, onGateChange });
    w.settings.resolve();
    w.flags.resolve();
    await vi.waitFor(() => expect(w.pushes).toHaveLength(1));
    w.setOptIn(true);
    w.setOptIn(true);
    await vi.waitFor(() => expect(w.pushes).toHaveLength(2));
    expect(w.pushes[1]).toEqual({ optIn: true, flag: true });
    // An opt-in change re-applies folder sync too (toggle, settings restore or import).
    await vi.waitFor(() => expect(onGateChange).toHaveBeenCalledTimes(1));
    w.setFlag(false);
    await vi.waitFor(() => expect(w.pushes).toHaveLength(3));
    expect(w.pushes[2]).toEqual({ optIn: true, flag: false });
    await vi.waitFor(() => expect(onGateChange).toHaveBeenCalledTimes(2));
    await flush();
    expect(w.pushes).toHaveLength(3);
    expect(onGateChange).toHaveBeenCalledTimes(2);
  });

  it('re-applies after main has the new gate, not before, and not for the startup push', async () => {
    const w = world({ optIn: false });
    const answer = deferred<unknown>();
    const onGateChange = vi.fn();
    stop = startCollectionSyncGateSync({ deps: w.deps, onGateChange });
    w.settings.resolve();
    w.flags.resolve();
    await vi.waitFor(() => expect(w.pushes).toHaveLength(1));
    await flush();
    expect(onGateChange).not.toHaveBeenCalled();
    w.setPushResult(() => answer.promise);
    w.setOptIn(true);
    await vi.waitFor(() => expect(w.pushes).toHaveLength(2));
    await flush();
    expect(onGateChange).not.toHaveBeenCalled();
    answer.resolve({ ok: true });
    await vi.waitFor(() => expect(onGateChange).toHaveBeenCalledTimes(1));
  });

  it('a settings write that flips the opt-in (restore, import, toggle) re-applies exactly once', async () => {
    const { useSettingsStore } = await import('../../useSettingsStore');
    const w = world();
    const onGateChange = vi.fn();
    const deps = { ...w.deps } as Partial<CollectionSyncGateDeps>;
    // The real settings store drives the opt-in.
    delete deps.readOptIn;
    delete deps.subscribeOptIn;
    deps.waitForSettings = async () => undefined;
    const setOptIn = (enabled: boolean) =>
      useSettingsStore.getState().updateSettings({ collectionSync: { enabled } });
    setOptIn(false);
    stop = startCollectionSyncGateSync({ deps, onGateChange });
    w.flags.resolve();
    await vi.waitFor(() => expect(w.pushes).toHaveLength(1));
    setOptIn(true);
    await vi.waitFor(() => expect(onGateChange).toHaveBeenCalledTimes(1));
    // Unrelated settings writes do not re-apply.
    useSettingsStore.getState().updateSettings({ collectionSync: { enabled: true } });
    await flush();
    expect(onGateChange).toHaveBeenCalledTimes(1);
    setOptIn(false);
    await vi.waitFor(() => expect(onGateChange).toHaveBeenCalledTimes(2));
  });

  it('a change during startup is pushed after the first push, never before it', async () => {
    const w = world({ optIn: false });
    stop = startCollectionSyncGateSync({ deps: w.deps });
    w.setOptIn(true);
    await flush();
    expect(w.pushes).toEqual([]);
    w.settings.resolve();
    w.flags.resolve();
    await vi.waitFor(() => expect(w.pushes).toEqual([{ optIn: true, flag: true }]));
  });

  it('whenCollectionSyncGateReady waits for the latest push after a change', async () => {
    const w = world({ optIn: false });
    stop = startCollectionSyncGateSync({ deps: w.deps });
    w.settings.resolve();
    w.flags.resolve();
    await whenCollectionSyncGateReady();
    const answer = deferred<unknown>();
    w.setPushResult(() => answer.promise);
    w.setOptIn(true);
    let ready = false;
    void whenCollectionSyncGateReady().then(() => {
      ready = true;
    });
    await flush();
    expect(ready).toBe(false);
    answer.resolve({ ok: true });
    await vi.waitFor(() => expect(ready).toBe(true));
  });

  it('stop unsubscribes', async () => {
    const w = world();
    const stopNow = startCollectionSyncGateSync({ deps: w.deps });
    w.settings.resolve();
    w.flags.resolve();
    await whenCollectionSyncGateReady();
    expect(w.listenerCount()).toBe(2);
    stopNow();
    expect(w.listenerCount()).toBe(0);
  });

  it('is a no-op without the desktop bridge (web, self-host): ready at once', async () => {
    const w = world();
    stop = startCollectionSyncGateSync({ deps: { ...w.deps, setGate: null } });
    await expect(whenCollectionSyncGateReady()).resolves.toBeUndefined();
    expect(w.listenerCount()).toBe(0);
  });
});
