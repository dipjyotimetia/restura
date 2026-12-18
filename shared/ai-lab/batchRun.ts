// Drives one provider batch from submit to results: poll until the provider
// ends it, then collect every answer. Cancelling the run, or giving up on a
// batch that is still running, cancels it at the provider (best effort) so it
// stops billing; errors name the provider batch id so it can be found by hand. Runtime-neutral: the desktop
// transport crosses IPC to Electron main; the CLI's calls the provider directly.
import type { BatchItem, BatchStatus } from '../protocol/ai/batch';
import type { CompletionResult } from '../protocol/ai/types';

export interface BatchTransport {
  submit(items: BatchItem[], signal: AbortSignal): Promise<string>;
  status(batchId: string, signal: AbortSignal): Promise<BatchStatus>;
  results(batchId: string, signal: AbortSignal): Promise<Record<string, CompletionResult>>;
  cancel(batchId: string): Promise<void>;
}

export interface BatchRunOptions {
  signal: AbortSignal;
  onStatus?: (status: BatchStatus) => void;
  /** Delay between status checks. */
  pollMs?: number;
  /** Injected for tests. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export const BATCH_POLL_MS = 30_000;
/** Status or results calls that may fail in a row (a network blip) before the run gives up. */
const MAX_CALL_FAILURES = 5;

function abortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error('aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function withBatchId(e: unknown, batchId: string): Error {
  const message = e instanceof Error ? e.message : String(e);
  return new Error(`${message} (provider batch ${batchId})`);
}

/** Retry a call through a run of transient failures, waiting between tries. */
async function retrying<T>(
  call: () => Promise<T>,
  wait: () => Promise<void>,
  signal: AbortSignal
): Promise<T> {
  let failures = 0;
  for (;;) {
    try {
      return await call();
    } catch (e) {
      if (signal.aborted) throw e;
      failures += 1;
      if (failures >= MAX_CALL_FAILURES) throw e;
      await wait();
    }
  }
}

export async function runBatch(
  transport: BatchTransport,
  items: BatchItem[],
  options: BatchRunOptions
): Promise<Record<string, CompletionResult>> {
  const { signal } = options;
  const sleep = options.sleep ?? abortable;
  const pollMs = options.pollMs ?? BATCH_POLL_MS;
  const wait = () => sleep(pollMs, signal);
  const batchId = await transport.submit(items, signal);
  let ended = false;
  try {
    options.onStatus?.({ state: 'running', total: items.length, done: 0, failed: 0 });
    // Submit can resolve after a cancel: the batch exists, so stop it below.
    signal.throwIfAborted();
    for (;;) {
      await wait();
      const status = await retrying(() => transport.status(batchId, signal), wait, signal);
      options.onStatus?.(status);
      if (status.state === 'running') continue;
      ended = true;
      if (status.state === 'failed') {
        throw new Error(
          `The provider rejected the batch${status.detail ? `: ${status.detail}` : '.'}`
        );
      }
      // Ended, cancelled or expired: whatever was answered is still collected.
      // These answers are already paid for, so a blip must not discard them.
      return await retrying(() => transport.results(batchId, signal), wait, signal);
    }
  } catch (e) {
    // Giving up on a batch that is still running: stop it answering (and billing) the rest.
    if (!ended) await transport.cancel(batchId).catch(() => undefined);
    if (signal.aborted) throw e;
    throw withBatchId(e, batchId);
  }
}
