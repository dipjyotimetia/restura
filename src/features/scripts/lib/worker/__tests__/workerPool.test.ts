import type { ScriptHostBridges } from '@shared/scripts/script-executor';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FromWorker, ToWorker } from '../protocol';
import { ScriptWorkerError, type ScriptWorkerLike, ScriptWorkerPool } from '../workerPool';

/** A worker the test plays the sandbox end of. */
class FakeWorker implements ScriptWorkerLike {
  sent: ToWorker[] = [];
  terminated = false;
  onmessage: ((event: { data: FromWorker }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  postMessage(message: ToWorker): void {
    this.sent.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  say(message: FromWorker): void {
    this.onmessage?.({ data: message });
  }
  done(variables: Record<string, string> = {}): void {
    this.say({ type: 'done', result: { success: true, logs: [], errors: [], variables } });
  }
  types(): string[] {
    return this.sent.map((m) => m.type);
  }
}

const LIMITS = { maxWorkers: 3, maxBusy: 2, silentMs: 1200, startMs: 3000, idleMs: 5000 };

function setup(limits = LIMITS) {
  const workers: FakeWorker[] = [];
  const pool = new ScriptWorkerPool(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker;
  }, limits);
  const run = (
    extra: { signal?: AbortSignal; bridges?: ScriptHostBridges; script?: string } = {}
  ) => pool.run({ script: 's', context: {}, options: {}, ...extra });
  const at = (i: number) => workers[i] as FakeWorker;
  return { pool, workers, run, at };
}

const settled = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('ScriptWorkerPool', () => {
  it('reuses a finished worker, and runs no more scripts at once than allowed', async () => {
    const { workers, run, at } = setup();
    const runs = [run(), run(), run()];
    expect(workers).toHaveLength(2);
    at(0).done({ n: '0' });
    await expect(runs[0]).resolves.toMatchObject({ variables: { n: '0' } });
    await settled();
    expect(workers).toHaveLength(2);
    expect(at(0).types()).toEqual(['run', 'run']);
    at(0).done();
    at(1).done();
    await Promise.all(runs);
  });

  it('a script waiting on the network lets another one start, up to the worker limit', async () => {
    const { workers, run, at } = setup();
    const waiting = { sendRequest: () => new Promise<never>(() => undefined) };
    for (let i = 0; i < 5; i++) void run({ bridges: waiting });
    for (let i = 0; i < 3; i++) {
      at(i).say({ type: 'call', id: 1, op: 'sendRequest', args: [{ url: 'http://x' }] });
    }
    await settled();
    expect(workers).toHaveLength(3);
  });

  it('cancel terminates the worker, rejects with the reason, and cuts off its host calls', async () => {
    const { workers, run, at } = setup();
    const stop = new AbortController();
    let sub: AbortSignal | undefined;
    const vaultSet = vi.fn(async () => undefined);
    let reply: (value: never) => void = () => undefined;
    const bridges: ScriptHostBridges = {
      sendRequest: (_input, signal) => {
        sub = signal;
        return new Promise((resolve) => {
          reply = resolve;
        });
      },
      vault: { get: async () => undefined, set: vaultSet, unset: async () => undefined },
    };
    const running = run({ signal: stop.signal, bridges });
    const outcome = expect(running).rejects.toThrow('stop now');
    at(0).say({ type: 'call', id: 1, op: 'sendRequest', args: [{ url: 'http://x' }] });
    stop.abort(new Error('stop now'));
    await outcome;
    expect(at(0).terminated).toBe(true);
    expect(sub?.aborted).toBe(true);

    // Messages already on their way from the dead worker change nothing.
    at(0).say({ type: 'call', id: 2, op: 'vault.set', args: ['k', 'v'] });
    reply({} as never);
    await settled();
    expect(vaultSet).not.toHaveBeenCalled();
    expect(at(0).types()).toEqual(['run']);

    void run();
    expect(workers).toHaveLength(2);
  });

  it('cancel also drops a script that is still waiting for its turn', async () => {
    const { run, at } = setup();
    void run();
    void run();
    const stop = new AbortController();
    const queued = run({ signal: stop.signal, script: 'queued' });
    stop.abort(new Error('never mind'));
    await expect(queued).rejects.toThrow('never mind');
    at(0).done();
    await settled();
    expect(at(0).types()).toEqual(['run']);
    await expect(run({ signal: stop.signal })).rejects.toThrow('never mind');
  });

  it('terminates a worker that stops answering, but not one that answers', async () => {
    const { run, at } = setup();
    const stuck = expect(run()).rejects.toThrow(/timed out: no answer for 1s/);
    at(0).say({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(700);
    at(0).say({ type: 'pong' });
    await vi.advanceTimersByTimeAsync(700);
    expect(at(0).terminated).toBe(false);
    expect(at(0).types()).toContain('ping');
    await vi.advanceTimersByTimeAsync(700);
    await stuck;
    expect(at(0).terminated).toBe(true);
  });

  it('gives a worker longer to load, then says scripts cannot run', async () => {
    const { run, at } = setup();
    const outcome = expect(run()).rejects.toThrow(/did not load/);
    await vi.advanceTimersByTimeAsync(2900);
    expect(at(0).terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await outcome;
  });

  it.each([
    ['a worker that fails to load', false, /did not load/],
    ['a worker that crashes', true, /stopped unexpectedly/],
  ])('reports %s', async (_, ready, message) => {
    const { run, at } = setup();
    const outcome = expect(run()).rejects.toThrow(message);
    if (ready) at(0).say({ type: 'ready' });
    at(0).onerror?.({});
    await outcome;
  });

  it('drops the worker of a sandbox that broke', async () => {
    const { run, at } = setup();
    const outcome = expect(run()).rejects.toThrow('memory access out of bounds');
    at(0).say({ type: 'failed', message: 'memory access out of bounds' });
    await outcome;
    expect(at(0).terminated).toBe(true);
  });

  it('never falls back to this thread when workers cannot be made', async () => {
    const pool = new ScriptWorkerPool(() => {
      throw 'blocked by policy';
    });
    const run = pool.run({ script: 's', context: {}, options: {} });
    await expect(run).rejects.toThrow(ScriptWorkerError);
    await expect(run).rejects.toThrow('blocked by policy');
  });

  it('reports data that cannot be sent to the worker', async () => {
    const { pool } = setup();
    vi.spyOn(FakeWorker.prototype, 'postMessage').mockImplementationOnce(() => {
      throw new Error('could not be cloned');
    });
    await expect(pool.run({ script: 's', context: {}, options: {} })).rejects.toThrow(
      /could not be cloned/
    );
  });

  it('answers calls with the value or the error text, and with nothing for a bridge it lacks', async () => {
    const { run, at } = setup();
    const vault = {
      get: async (key: string) => `v:${key}`,
      set: vi.fn(async () => undefined),
      unset: vi.fn(async () => Promise.reject('locked')),
    };
    const running = run({ bridges: { vault } });
    expect(at(0).sent[0]).toMatchObject({ bridges: ['vault'] });
    at(0).say({ type: 'call', id: 1, op: 'vault.get', args: ['k'] });
    at(0).say({ type: 'call', id: 2, op: 'vault.set', args: ['k', 'v'] });
    at(0).say({ type: 'call', id: 3, op: 'vault.unset', args: ['k'] });
    at(0).say({ type: 'call', id: 4, op: 'judge', args: [{ output: 'o', rubric: 'r' }] });
    at(0).say({ type: 'call', id: 5, op: 'sendRequest', args: [{ url: 'u' }] });
    at(0).say({ type: 'cookie', write: { op: 'clear', url: 'http://x' } });
    await settled();
    const replies = at(0).sent.filter((m) => m.type === 'reply');
    expect(replies).toMatchObject([
      { id: 1, value: 'v:k' },
      { id: 2 },
      { id: 4 },
      { id: 5 },
      { id: 3, error: 'locked' },
    ]);
    expect(vault.set).toHaveBeenCalledWith('k', 'v');
    at(0).done();
    await running;
  });

  it('a held worker that died between scripts refuses the next one at once', async () => {
    const { at, pool } = setup();
    const held = pool.take();
    const first = held.run({ script: 's', context: {}, keep: true });
    at(0).done();
    await first;
    at(0).onerror?.({});
    await expect(held.run({ script: 's', context: {}, keep: true })).rejects.toThrow(
      /stopped unexpectedly/
    );
    expect(at(0).types()).toEqual(['run']);
  });

  it('lets spare workers go and keeps the last one warm', async () => {
    const { run, at, pool } = setup();
    const runs = [run(), run()];
    at(0).done();
    at(1).done();
    await Promise.all(runs);
    await vi.advanceTimersByTimeAsync(6000);
    expect([at(0).terminated, at(1).terminated]).toEqual([true, false]);
    // A worker that died while unused is not handed out.
    at(1).onerror?.({});
    expect(pool.take()).toMatchObject({ alive: true });
  });
});
