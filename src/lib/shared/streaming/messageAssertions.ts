/**
 * Per-message assertion scripts for live streaming sessions (#931, #936).
 *
 * When a connection has its assertion config enabled with a non-empty script,
 * every newly *received* message is evaluated in the QuickJS sandbox
 * (`shared/scripts/script-executor.ts` — no DOM, network or filesystem) with
 * the message bound as the test-script `response`: `pm.response.text()` is
 * the body the protocol adapter picks, `pm.response.json()` parses it,
 * `pm.response.headers.get(name)` reads the adapter's metadata, and
 * `pm.test` / `pm.expect` record results. The outcome is written back onto
 * the message so the log can show pass/fail. Messages that arrived before the
 * script was enabled are not re-evaluated.
 *
 * Each protocol plugs in with a {@link MessageAssertionAdapter}: how to read
 * its config and message list, which messages count as received, what the
 * script sees, and how to store the result. The sandbox limits below are the
 * same for every protocol:
 *
 * - one long-lived executor per connection, in a worker of its own (the sandbox
 *   bundle is initialised once), evaluations serialised per connection;
 * - at most {@link MAX_PENDING_MESSAGE_ASSERTIONS} queued evaluations per
 *   connection — later messages are marked skipped rather than piling up;
 * - messages larger than {@link MAX_MESSAGE_ASSERTION_BYTES} are skipped;
 * - the sandbox is recreated after a runtime failure (e.g. out of memory).
 *
 * No variable scope is passed to the sandbox (`pm.environment.get` returns
 * undefined): watchers run for background tabs too, and the only scope
 * resolver available is the *active* tab's, which could expose another
 * collection's (secret) variables.
 */

import type { ScriptResult } from '@shared/scripts/script-executor';
import type { EvalContext } from '@/features/scripts/lib/worker/protocol';
import { ScriptWorkerSession } from '@/features/scripts/lib/worker/scriptWorkers';
import type { MessageAssertionConfig, MessageAssertionResult } from './messageAssertionState';

/** Messages waiting for evaluation per connection before new ones are skipped. */
export const MAX_PENDING_MESSAGE_ASSERTIONS = 50;
/** Messages above this size are not evaluated (bounded sandbox work per message). */
export const MAX_MESSAGE_ASSERTION_BYTES = 256 * 1024;
const RUNTIME_FAILURE = /out of memory|stack overflow|interrupted|InternalError/i;

/** What the script sees as `pm.response` for one message. */
export interface AssertionResponse {
  /** `pm.response.text()`; `pm.response.json()` parses it. */
  body: string;
  /** Bytes counted against the size cap; defaults to the UTF-8 size of `body`. */
  size?: number;
  /** Protocol metadata, read with `pm.response.headers.get(name)`. */
  headers?: Record<string, string>;
}

export interface MessageAssertionAdapter<C, M extends { id: string }> {
  /** Singular noun for skip notices: "frame", "event", "message". */
  noun: string;
  /** `pm.info.requestName` inside the script. */
  requestName: string;
  config(connection: C): MessageAssertionConfig | undefined;
  messages(connection: C): readonly M[];
  isReceived(message: M): boolean;
  toResponse(message: M): AssertionResponse;
  setResult(connectionId: string, messageId: string, result: MessageAssertionResult): void;
}

function usableScript(config: MessageAssertionConfig | undefined): string | null {
  if (config?.enabled !== true || typeof config.script !== 'string') return null;
  return config.script.trim() ? config.script : null;
}

export function toMessageAssertionResult(result: ScriptResult): MessageAssertionResult {
  const tests = result.tests ?? [];
  const errors = result.errors ?? [];
  // A failing pm.test also lands in `errors` (and clears `success`), so a
  // failed assertion wins over the generic error classification.
  const status = tests.some((t) => !t.passed)
    ? 'failed'
    : !result.success || errors.length > 0
      ? 'error'
      : 'passed';
  return { status, tests, errors };
}

interface ExecutorLike {
  initialize(): Promise<void>;
  eval(script: string, context: EvalContext): Promise<ScriptResult>;
  /** End a running evaluation at once, where the sandbox has a thread of its own. */
  stop?(): void;
  dispose(): void;
}

export type ExecutorFactory = (envVars: Record<string, string>) => ExecutorLike;

const defaultFactory: ExecutorFactory = (envVars) => new ScriptWorkerSession({ envVars });

interface Session {
  script: string;
  executor: ExecutorLike;
  ready: Promise<void>;
  tail: Promise<void>;
  pending: number;
  seen: Set<string>;
  disposed: boolean;
}

const errorResult = (message: string): MessageAssertionResult => ({
  status: 'error',
  tests: [],
  errors: [message],
});

export class MessageAssertionRunner<C, M extends { id: string }> {
  private readonly sessions = new Map<string, Session>();

  private readonly adapter: MessageAssertionAdapter<C, M>;

  private readonly factory: ExecutorFactory;

  constructor(adapter: MessageAssertionAdapter<C, M>, factory: ExecutorFactory = defaultFactory) {
    this.adapter = adapter;
    this.factory = factory;
  }

  /** Reconcile sessions with the store and enqueue any newly received messages. */
  sync(connections: Record<string, C>): void {
    for (const [id, session] of this.sessions) {
      const conn = connections[id];
      const script = conn ? usableScript(this.adapter.config(conn)) : null;
      if (script === null || script !== session.script) this.dispose(id);
    }

    for (const [id, conn] of Object.entries(connections)) {
      const script = usableScript(this.adapter.config(conn));
      if (script === null) continue;
      const messages = this.adapter.messages(conn);
      let session = this.sessions.get(id);
      if (!session) {
        session = this.createSession(script, messages);
        this.sessions.set(id, session);
        continue; // messages already present when the script was enabled are skipped
      }
      this.enqueueNew(id, session, messages);
    }
  }

  dispose(connectionId: string): void {
    const session = this.sessions.get(connectionId);
    if (!session) return;
    session.disposed = true;
    this.sessions.delete(connectionId);
    session.executor.stop?.();
    // Let in-flight work settle before freeing the QuickJS runtime.
    void session.tail.finally(() => session.executor.dispose());
  }

  disposeAll(): void {
    for (const id of [...this.sessions.keys()]) this.dispose(id);
  }

  /** Resolves once every queued evaluation for `connectionId` has finished. */
  idle(connectionId: string): Promise<void> {
    return this.sessions.get(connectionId)?.tail ?? Promise.resolve();
  }

  private createSession(script: string, messages: readonly M[]): Session {
    const executor = this.factory({});
    const ready = executor.initialize();
    return {
      script,
      executor,
      ready,
      tail: ready.catch(() => undefined),
      pending: 0,
      seen: new Set(messages.map((m) => m.id)),
      disposed: false,
    };
  }

  /** Runs inside the serialized tail, so no evaluation is using the old executor. */
  private recreateExecutor(session: Session): void {
    try {
      session.executor.dispose();
    } catch {
      // A crashed runtime may fail to dispose; it is dropped either way.
    }
    session.executor = this.factory({});
    session.ready = session.executor.initialize();
    session.ready.catch(() => undefined);
  }

  private enqueueNew(connectionId: string, session: Session, messages: readonly M[]): void {
    const fresh: M[] = [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i] as M;
      if (session.seen.has(message.id)) break;
      session.seen.add(message.id);
      if (this.adapter.isReceived(message)) fresh.unshift(message);
    }
    if (session.seen.size > messages.length * 2 + 100) {
      session.seen = new Set(messages.map((m) => m.id));
    }
    for (const message of fresh) this.enqueue(connectionId, session, message);
  }

  private enqueue(connectionId: string, session: Session, message: M): void {
    const { noun } = this.adapter;
    const response = this.adapter.toResponse(message);
    const size = response.size ?? new Blob([response.body]).size;
    if (size > MAX_MESSAGE_ASSERTION_BYTES) {
      this.adapter.setResult(
        connectionId,
        message.id,
        errorResult(`Skipped: ${noun} larger than 256 KB`)
      );
      return;
    }
    if (session.pending >= MAX_PENDING_MESSAGE_ASSERTIONS) {
      this.adapter.setResult(
        connectionId,
        message.id,
        errorResult(`Skipped: ${noun} assertion queue is full`)
      );
      return;
    }
    session.pending++;
    session.tail = session.tail.then(async () => {
      try {
        if (session.disposed) return;
        await session.ready;
        const result = await session.executor.eval(session.script, {
          response: {
            status: 0,
            statusText: noun,
            headers: response.headers ?? {},
            body: response.body,
            time: 0,
            size,
          },
          info: { requestName: this.adapter.requestName, eventName: 'test' },
        });
        if (session.disposed) return;
        if (!result.success && (result.errors ?? []).some((e) => RUNTIME_FAILURE.test(e))) {
          this.recreateExecutor(session);
        }
        this.adapter.setResult(connectionId, message.id, toMessageAssertionResult(result));
      } catch (error) {
        if (session.disposed) return;
        // A throw out of eval means the runtime itself is suspect — start fresh.
        this.recreateExecutor(session);
        this.adapter.setResult(
          connectionId,
          message.id,
          errorResult(error instanceof Error ? error.message : String(error))
        );
      } finally {
        session.pending--;
      }
    });
  }
}

/** The slice of a zustand store a watcher needs. */
export interface WatchableStore<S> {
  getState(): S;
  subscribe(listener: (state: S) => void): () => void;
}

export interface MessageAssertionWatcher<R> {
  /** Start the app-wide watcher (idempotent); returns the runner. */
  start(): R;
  /** Tear the watcher down so the next start is fresh. */
  stop(): void;
}

/**
 * An app-wide watcher that re-syncs `createRunner()` whenever the store's
 * connection map changes. It runs for every connection, background tabs too.
 */
export function createMessageAssertionWatcher<
  S,
  C,
  R extends { sync(c: Record<string, C>): void; disposeAll(): void },
>(
  store: WatchableStore<S>,
  selectConnections: (state: S) => Record<string, C>,
  createRunner: () => R
): MessageAssertionWatcher<R> {
  let active: { runner: R; unsubscribe: () => void } | null = null;
  return {
    start() {
      if (active) return active.runner;
      const runner = createRunner();
      let last = selectConnections(store.getState());
      runner.sync(last);
      const unsubscribe = store.subscribe((state) => {
        const next = selectConnections(state);
        if (next === last) return;
        last = next;
        runner.sync(last);
      });
      active = { runner, unsubscribe };
      return runner;
    },
    stop() {
      if (!active) return;
      active.unsubscribe();
      active.runner.disposeAll();
      active = null;
    },
  };
}
