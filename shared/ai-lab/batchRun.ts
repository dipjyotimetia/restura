// Drives one provider batch from submit to results: poll until the provider
// ends it, then collect every answer. Cancelling the run cancels the batch at
// the provider (best effort) so it stops billing. Runtime-neutral: the desktop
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
/** Status checks that may fail in a row (a network blip) before the run gives up. */
const MAX_STATUS_FAILURES = 5;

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

export async function runBatch(
  transport: BatchTransport,
  items: BatchItem[],
  options: BatchRunOptions
): Promise<Record<string, CompletionResult>> {
  const { signal } = options;
  const sleep = options.sleep ?? abortable;
  const pollMs = options.pollMs ?? BATCH_POLL_MS;
  const batchId = await transport.submit(items, signal);
  options.onStatus?.({ state: 'running', total: items.length, done: 0, failed: 0 });
  let failures = 0;
  try {
    for (;;) {
      await sleep(pollMs, signal);
      let status: BatchStatus;
      try {
        status = await transport.status(batchId, signal);
        failures = 0;
      } catch (e) {
        if (signal.aborted) throw e;
        failures += 1;
        if (failures >= MAX_STATUS_FAILURES) throw e;
        continue;
      }
      options.onStatus?.(status);
      if (status.state === 'running') continue;
      if (status.state === 'failed') {
        throw new Error(
          `The provider rejected the batch${status.detail ? `: ${status.detail}` : '.'}`
        );
      }
      // Ended, cancelled or expired: whatever was answered is still collected.
      return await transport.results(batchId, signal);
    }
  } catch (e) {
    if (signal.aborted) {
      // Stop the provider from answering (and billing) the rest.
      await transport.cancel(batchId).catch(() => undefined);
    }
    throw e;
  }
}
