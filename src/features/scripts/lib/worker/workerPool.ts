/**
 * The window's side of the script workers: which worker runs which script, host
 * calls, and stopping a script that is cancelled or does not stop by itself.
 *
 * A worker runs one script at a time, because the only way to stop a busy worker
 * is to terminate it, and that must never take another script with it. Finished
 * workers are reused; a terminated one is replaced when the next script needs it.
 */
import { MAX_LIBRARY_LOAD_MS, QUICKJS_MAX_EXECUTION_TIME_MS } from '@shared/scripts/sandbox-limits';
import type { ScriptHostBridges, ScriptResult } from '@shared/scripts/script-executor';
import {
  applyCookieWrite,
  type EvalContext,
  errorText,
  type FromWorker,
  type HostCall,
  type SandboxOptions,
  type ScriptCookieView,
  type ToWorker,
} from './protocol';

/** The slice of the DOM `Worker` API the pool needs (tests plug in their own). */
export interface ScriptWorkerLike {
  postMessage(message: ToWorker): void;
  terminate(): void;
  onmessage: ((event: { data: FromWorker }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export interface WorkerPoolLimits {
  /** Workers alive at once, however many scripts wait on the network. */
  maxWorkers: number;
  /** Scripts computing at once; one that waits on a host call does not count. */
  maxBusy: number;
  /**
   * The sandbox stops a script after 5 s of computing (plus library loading), but
   * only between bytecodes: one huge native call (`sort`, `JSON.parse`) can run on.
   * A worker that has not answered for this long is terminated.
   */
  silentMs: number;
  /** How long a new worker may take to load. */
  startMs: number;
  /** Spare workers go after this long unused; the last one stays warm. */
  idleMs: number;
}

const cores = typeof navigator === 'undefined' ? 4 : navigator.hardwareConcurrency || 4;

const DEFAULT_LIMITS: WorkerPoolLimits = {
  maxWorkers: 32,
  maxBusy: Math.min(8, Math.max(4, cores)),
  silentMs: QUICKJS_MAX_EXECUTION_TIME_MS + MAX_LIBRARY_LOAD_MS + 2_000,
  startMs: 30_000,
  idleMs: 30_000,
};

const CHECKS_PER_LIMIT = 12;
const NOT_LOADED_MESSAGE =
  'Scripts cannot run: the script sandbox did not load. Reload the app and try again.';

/** The script's worker is gone: it could not start, broke, or had to be terminated. */
export class ScriptWorkerError extends Error {}

export interface WorkerRun {
  script: string;
  context: EvalContext;
  options?: SandboxOptions;
  keep?: boolean;
  bridges?: ScriptHostBridges | undefined;
  /** A fresh copy of the cookies this script may see. */
  cookieView?: (() => ScriptCookieView) | undefined;
  signal?: AbortSignal | undefined;
}

interface ActiveRun {
  /** Host calls the script is waiting on: while there are any it is not computing. */
  waitingCalls: number;
  fail(error: unknown): void;
}

function invoke(bridges: ScriptHostBridges, call: HostCall, signal: AbortSignal): unknown {
  switch (call.op) {
    case 'sendRequest':
      return bridges.sendRequest?.(call.args[0], signal);
    case 'judge':
      return bridges.judge?.(call.args[0]);
    case 'vault.get':
      return bridges.vault?.get(...call.args);
    case 'vault.set':
      return bridges.vault?.set(...call.args);
    case 'vault.unset':
      return bridges.vault?.unset(...call.args);
  }
}

/** One worker and the script it is running. */
export class PooledWorker {
  active: ActiveRun | undefined;
  alive = true;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly worker: ScriptWorkerLike;
  private readonly limits: WorkerPoolLimits;
  private ready = false;
  /** Checks since the worker last said anything. */
  private quietChecks = 0;
  private receive: ((message: FromWorker) => void) | undefined;

  constructor(worker: ScriptWorkerLike, limits: WorkerPoolLimits) {
    this.worker = worker;
    this.limits = limits;
    worker.onmessage = ({ data }) => {
      this.quietChecks = 0;
      this.ready = true;
      this.receive?.(data);
    };
    worker.onerror = () => this.kill(this.crashed());
  }

  /** Stop the worker at once. Nothing it sent, or sends, takes effect after this. */
  kill(reason?: unknown): void {
    this.alive = false;
    this.receive = undefined;
    this.worker.terminate();
    this.active?.fail(reason);
  }

  /** Free the sandbox that `keep` runs share, so the worker can be reused. */
  closeSandbox(): void {
    this.post({ type: 'close' });
  }

  /** `onWaiting` is called each time the script starts to wait on a host call. */
  run(run: WorkerRun, onWaiting: () => void = () => undefined): Promise<ScriptResult> {
    // A held worker can die between two scripts, when there was no run to fail.
    if (!this.alive) return Promise.reject(this.crashed());
    const { signal, bridges = {}, cookieView, script, context, options, keep = false } = run;
    const cookies = bridges.cookies?.(context.request?.url);
    // Aborted when the script is over, so a sub-request it left behind stops too.
    const over = new AbortController();
    const onAbort = () => this.kill(signal?.reason);
    this.quietChecks = 0;
    const watchdog = setInterval(() => this.check(), this.limits.silentMs / CHECKS_PER_LIMIT);

    return new Promise<ScriptResult>((resolve, reject) => {
      const active: ActiveRun = { waitingCalls: 0, fail: reject };
      this.active = active;
      let cookieWrites = 0;

      const answer = async ({ id, ...call }: FromWorker & { type: 'call' }) => {
        active.waitingCalls++;
        onWaiting();
        let reply: { value?: unknown; error?: string };
        try {
          reply = { value: await invoke(bridges, call, over.signal) };
        } catch (error) {
          reply = { error: errorText(error) };
        }
        active.waitingCalls--;
        if (over.signal.aborted) return;
        this.post({ type: 'reply', id, ...reply, cookies: cookieView?.(), cookieWrites });
      };

      this.receive = (message) => {
        if (message.type === 'done') resolve(message.result);
        else if (message.type === 'failed') this.kill(new ScriptWorkerError(message.message));
        else if (message.type === 'call') void answer(message);
        else if (message.type === 'cookie' && cookies) {
          cookieWrites++;
          // The worker refused what is not allowed; this is the check that counts.
          try {
            applyCookieWrite(cookies, message.write);
          } catch {
            // Not allowed: the jar stays as it was.
          }
        }
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      this.post({
        type: 'run',
        script,
        context,
        keep,
        ...(options ? { options } : {}),
        bridges: (['sendRequest', 'vault', 'judge'] as const).filter((name) => bridges[name]),
        cookies: cookieView?.(),
      });
    }).finally(() => {
      this.active = undefined;
      this.receive = undefined;
      clearInterval(watchdog);
      signal?.removeEventListener('abort', onAbort);
      over.abort();
    });
  }

  private crashed(): ScriptWorkerError {
    return new ScriptWorkerError(
      this.ready ? 'The script sandbox stopped unexpectedly.' : NOT_LOADED_MESSAGE
    );
  }

  private post(message: ToWorker): void {
    try {
      this.worker.postMessage(message);
    } catch (error) {
      this.kill(new ScriptWorkerError(`The script's data could not be sent: ${errorText(error)}`));
    }
  }

  /**
   * Counts missed checks rather than elapsed time, so a laptop that slept or a
   * window that was busy is not mistaken for a stuck script.
   */
  private check(): void {
    this.quietChecks++;
    const { silentMs, startMs } = this.limits;
    const quietMs = (this.quietChecks * silentMs) / CHECKS_PER_LIMIT;
    if (quietMs < (this.ready ? silentMs : startMs)) {
      if (this.ready) this.post({ type: 'ping' });
      return;
    }
    const seconds = Math.round(silentMs / 1000);
    this.kill(
      new ScriptWorkerError(
        this.ready
          ? `Script execution timed out: no answer for ${seconds}s, so it was stopped`
          : NOT_LOADED_MESSAGE
      )
    );
  }
}

interface QueuedRun {
  run: WorkerRun;
  resolve(result: ScriptResult): void;
  reject(error: unknown): void;
}

export class ScriptWorkerPool {
  private readonly createWorker: () => ScriptWorkerLike;
  private readonly limits: WorkerPoolLimits;
  private readonly busy = new Set<PooledWorker>();
  private readonly idle = new Set<PooledWorker>();
  private readonly queue = new Set<QueuedRun>();

  constructor(createWorker: () => ScriptWorkerLike, limits: Partial<WorkerPoolLimits> = {}) {
    this.createWorker = createWorker;
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  /** Run one script. Rejects with the signal's reason, or a {@link ScriptWorkerError}. */
  run(run: WorkerRun): Promise<ScriptResult> {
    const { signal } = run;
    if (signal?.aborted) return Promise.reject(signal.reason);
    let onAbort: (() => void) | undefined;
    return new Promise<ScriptResult>((resolve, reject) => {
      const queued: QueuedRun = { run, resolve, reject };
      onAbort = () => {
        if (this.queue.delete(queued)) reject(signal?.reason);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.queue.add(queued);
      this.startNext();
    }).finally(() => {
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    });
  }

  /**
   * A worker to run scripts on until it is given back with {@link release}. Direct
   * callers (message assertions) hold one for a long time, outside the limits.
   */
  take(): PooledWorker {
    for (const worker of this.idle) {
      this.idle.delete(worker);
      clearTimeout(worker.idleTimer);
      if (worker.alive) return worker;
    }
    try {
      return new PooledWorker(this.createWorker(), this.limits);
    } catch (error) {
      throw new ScriptWorkerError(`${NOT_LOADED_MESSAGE} (${errorText(error)})`);
    }
  }

  release(worker: PooledWorker): void {
    if (!worker.alive) return;
    this.idle.add(worker);
    worker.idleTimer = setTimeout(() => {
      if (this.idle.size === 1) return;
      this.idle.delete(worker);
      worker.kill();
    }, this.limits.idleMs);
  }

  private hasRoom(): boolean {
    let computing = 0;
    for (const { active } of this.busy) if (!active?.waitingCalls) computing++;
    return computing < this.limits.maxBusy && this.busy.size < this.limits.maxWorkers;
  }

  private startNext(): void {
    for (const queued of this.queue) {
      if (!this.hasRoom()) return;
      this.queue.delete(queued);
      this.start(queued);
    }
  }

  private start({ run, resolve, reject }: QueuedRun): void {
    let worker: PooledWorker;
    try {
      worker = this.take();
    } catch (error) {
      reject(error);
      return;
    }
    this.busy.add(worker);
    worker
      .run(run, () => this.startNext())
      .then(resolve, reject)
      .finally(() => {
        this.busy.delete(worker);
        this.release(worker);
        this.startNext();
      });
  }
}
